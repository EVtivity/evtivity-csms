// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { STARTED_RESERVATION_STATUSES } from '@evtivity/lib/record-status';
import { eq, and, gt, inArray, sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import {
  CABLE_ONLY_STATUSES,
  SUSPENDED_STATUSES,
  isStatusIn,
  statusOfChargingState,
} from '@evtivity/lib/charger-status';
import {
  latestSessionPowerW,
  db,
  client,
  chargingStations,
  sites,
  evses,
  connectors,
  reservations,
  drivers,
  chargingSessions,
  stationMessagePushes,
  getStationMessagePricingFormat,
  getStationMessageLanguage,
  getStationMessageBrandLine,
  isStationMessageEnabled,
  getCompanyCurrency,
  getSystemTimezone,
  getCompanyPriceDisplay,
  getCompanyTaxBasis,
  resolveStationDisplayPricing,
  resolveStationsDisplayPricing,
  type StationDisplayPricing,
  isOperatorStation,
} from '@evtivity/database';
import {
  buildStationPriceContext,
  formatStationElapsed,
  formatStationIdleFeeRate,
  formatStationQuantity,
  isStationMessageLanguage,
  formatStationTime,
  renderStationMessage,
  stationTaxNoteContext,
  taxRateFraction,
  type StationMessageLanguage,
  type StationMessageState,
  type StationMessageContext,
  formatCurrencyAmount,
  publishOcppCommand,
  isOcpp2x,
  isOcpp21,
  stationMessageContentFor,
  resolveTaxBasis,
  STATION_MESSAGE_NOT_IMPLEMENTED_SLOT,
} from '@evtivity/lib';
import type { ServiceLogger } from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { jobQueue, type JobsOptions } from '@evtivity/lib/job-queues';
import { STATION_MESSAGE_JOB_OPTIONS, STATION_MESSAGE_QUEUE } from '@evtivity/lib/worker-queues';
import { sessionCurrencySql } from './company-currency.js';
import { sendOcppCommandAndWait, type CommandResult } from './ocpp-command.js';

/**
 * The job names of the worker's station-messages queue. The OCPP server, the
 * API and the worker cron add the jobs themselves, so a render waits in Redis
 * while no worker runs.
 */
export const STATION_MESSAGE_JOBS = {
  /** API and worker: re-render the station screens after a config change. */
  REPUSH: 'station-message-repush',
  /** OCPP: re-render the Idle, Faulted and Unavailable screens of a station. */
  REFRESH: 'station-message-refresh',
  /** OCPP and worker cron: re-render the transaction screen of a session. */
  TRANSACTION: 'station-message-transaction',
} as const;

/**
 * Repush requests within this window collapse into one job: saving a settings
 * tab writes several keys at once.
 */
export const STATION_MESSAGE_REPUSH_DEBOUNCE_MS = 3000;

/**
 * Station events within this window collapse into one render. The job renders
 * the state stored at run time, so the last event wins.
 */
export const STATION_MESSAGE_EVENT_DEBOUNCE_MS = 500;

/** Scope of a repush. At most one field; none means every online station. */
export interface StationMessageRepushJob {
  /** The stations of this site. */
  siteId?: string;
  /** One station (internal id). */
  stationId?: string;
  /** The stations whose tariff can come from this pricing group: assigned directly or through their site, or every station when it is the default group. */
  pricingGroupId?: string;
}

/** Runs one station's render; the worker wraps it in a cross-replica lock. */
export type StationRenderRunner = (
  internalStationId: string,
  render: () => Promise<void>,
) => Promise<void>;

export const STATION_MESSAGE_SLOT_IDLE = 9000;
export const STATION_MESSAGE_SLOT_CHARGING = 9001;
export const STATION_MESSAGE_SLOT_SUSPENDED = 9002;
export const STATION_MESSAGE_SLOT_DISCHARGING = 9003;
export const STATION_MESSAGE_SLOT_FAULTED = 9004;
export const STATION_MESSAGE_SLOT_UNAVAILABLE = 9005;

type DispatchState = 'Idle' | 'Charging' | 'Suspended' | 'Discharging' | 'Faulted' | 'Unavailable';

/**
 * OCPP 2.0.1 has no Suspended or Discharging message state (MessageStateEnumType:
 * Charging, Faulted, Idle, Unavailable); both happen during a transaction, which
 * 2.0.1 shows as Charging.
 */
export function ocpp201DisplayState(state: DispatchState): DispatchState {
  return state === 'Suspended' || state === 'Discharging' ? 'Charging' : state;
}

/**
 * How a station answered a station message command. The state pipeline records
 * a slot in `station_message_pushes` only for `accepted` and `unsupported`.
 *
 * - `accepted`: SetDisplayMessage or DataTransfer `Accepted`; ClearDisplayMessage
 *   `Accepted` or `Unknown` (the station holds no message with that id).
 * - `unsupported`: an OCPP 1.6 station without the vendor extension answered
 *   `UnknownVendorId` or `UnknownMessageId`, a lasting answer; or nothing to send
 *   (a 1.6 station and a slot other than Idle).
 * - `offline`: the station is not connected; nothing was sent or queued. The
 *   boot of its next connection sends every slot again.
 * - `not_implemented`: an OCPP 2.x station answered SetDisplayMessage or
 *   ClearDisplayMessage with CALLERROR NotImplemented. It has no display
 *   messages: the station gets no station message until its next boot
 *   (`recordDisplayNotImplemented`), and no retry.
 * - `failed`: any other status (Rejected, NotSupportedState, ...), another
 *   CallError, no answer in time, or the connection closed while the CALL was out.
 */
export type SlotDelivery = 'accepted' | 'unsupported' | 'offline' | 'not_implemented' | 'failed';

// STATION_MESSAGE_NOT_IMPLEMENTED_SLOT (0, @evtivity/lib) marks a 2.x station without
// display messages until its next boot: the boot render's forgetStationPushes removes
// it with the slots, so the station is tried again after every boot.
const NOT_IMPLEMENTED_STATE = 'not_implemented';

/**
 * Delays of the retries after a failed delivery while the station stays
 * connected: 30 s, 2 min, 10 min. Then the slot waits for the next trigger (a
 * status change, a boot, a configuration change, the charging cron tick).
 */
export const STATION_MESSAGE_RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000, 600_000];

/** What a render tells its job: whether a failed delivery should be retried. */
export interface StationRenderOutcome {
  retry: boolean;
}

/**
 * A render retries when a delivery failed and no slot found the station
 * offline (an offline station gets every slot again at its next boot).
 */
function renderOutcome(deliveries: readonly SlotDelivery[]): StationRenderOutcome {
  return { retry: deliveries.includes('failed') && !deliveries.includes('offline') };
}

const NO_RETRY: StationRenderOutcome = { retry: false };

interface SlotCommand {
  action: 'SetDisplayMessage' | 'DataTransfer';
  payload: Record<string, unknown>;
  version: string;
}

/** The command that puts `content` in `slot`, null when the protocol has none. */
function slotCommand(
  ocppProtocol: string | null,
  slot: number,
  state: DispatchState,
  content: string,
): SlotCommand | null {
  if (isOcpp2x(ocppProtocol)) {
    return {
      action: 'SetDisplayMessage',
      payload: {
        message: {
          id: slot,
          priority: 'NormalCycle',
          state: isOcpp21(ocppProtocol) ? state : ocpp201DisplayState(state),
          message: { format: 'UTF8', content: stationMessageContentFor(ocppProtocol, content) },
        },
      },
      version: ocppProtocol,
    };
  }
  if (slot === STATION_MESSAGE_SLOT_IDLE) {
    return {
      action: 'DataTransfer',
      payload: {
        vendorId: 'com.evtivity',
        messageId: 'PricingDisplay',
        data: JSON.stringify({ pricing: content }),
      },
      version: 'ocpp1.6',
    };
  }
  return null;
}

/**
 * Publishes a slot without waiting for the station (maintenance screens). The
 * state pipeline uses deliverStationMessageSlot, which waits for the answer.
 */
export async function pushStationMessageSlot(
  stationOcppId: string,
  ocppProtocol: string | null,
  slot: number,
  state: DispatchState,
  content: string,
): Promise<void> {
  const command = slotCommand(ocppProtocol, slot, state, content);
  if (command == null) return;
  await publishOcppCommand(getPubSub(), { stationId: stationOcppId, ...command });
}

export async function clearStationMessageSlot(
  stationOcppId: string,
  ocppProtocol: string | null,
  slot: number,
): Promise<void> {
  if (!isOcpp2x(ocppProtocol)) return;

  await publishOcppCommand(getPubSub(), {
    stationId: stationOcppId,
    action: 'ClearDisplayMessage',
    payload: { id: slot },
    version: ocppProtocol,
  });
}

/** The CALLERROR a station answers when it does not implement the action. */
function isNotImplemented(result: CommandResult): boolean {
  return typeof result.error === 'string' && /^CALLERROR NotImplemented\b/.test(result.error);
}

function deliveryOf(
  result: CommandResult,
  accepted: readonly string[],
  lasting: readonly string[] = [],
  displayMessages = false,
): SlotDelivery {
  if (result.offline === true || result.queued === true) return 'offline';
  if (displayMessages && isNotImplemented(result)) return 'not_implemented';
  const status = result.response?.['status'];
  if (result.error == null && typeof status === 'string') {
    if (accepted.includes(status)) return 'accepted';
    if (lasting.includes(status)) return 'unsupported';
  }
  return 'failed';
}

/**
 * How long a display delivery waits for the station's answer:
 * a station that never answers SetDisplayMessage, ClearDisplayMessage
 * or the 1.6 DataTransfer holds its render and a worker slot for this long,
 * not the 35 s command default. A timed-out delivery is `failed` and retries
 * like any other (retryStationRefresh).
 */
export const STATION_MESSAGE_DELIVERY_TIMEOUT_MS = 10_000;

/**
 * How many stations a re-push renders at once (OO-1): a silent station delays
 * only its own render, never the stations after it.
 */
export const STATION_MESSAGE_REPUSH_CONCURRENCY = 5;

/**
 * Sends a slot and waits for the station's answer. Never queued for an
 * offline station: its next boot sends every slot again.
 */
export async function deliverStationMessageSlot(
  stationOcppId: string,
  ocppProtocol: string | null,
  slot: number,
  state: DispatchState,
  content: string,
): Promise<SlotDelivery> {
  const command = slotCommand(ocppProtocol, slot, state, content);
  if (command == null) return 'unsupported';
  const result = await sendOcppCommandAndWait(
    stationOcppId,
    command.action,
    command.payload,
    command.version,
    { noQueue: true, timeoutMs: STATION_MESSAGE_DELIVERY_TIMEOUT_MS },
  );
  return command.action === 'DataTransfer'
    ? deliveryOf(result, ['Accepted'], ['UnknownVendorId', 'UnknownMessageId'])
    : deliveryOf(result, ['Accepted'], [], true);
}

/** Clears a slot and waits for the station's answer (OCPP 2.x only). */
export async function deliverStationMessageClear(
  stationOcppId: string,
  ocppProtocol: string | null,
  slot: number,
): Promise<SlotDelivery> {
  if (!isOcpp2x(ocppProtocol)) return 'unsupported';
  const result = await sendOcppCommandAndWait(
    stationOcppId,
    'ClearDisplayMessage',
    { id: slot },
    ocppProtocol,
    { noQueue: true, timeoutMs: STATION_MESSAGE_DELIVERY_TIMEOUT_MS },
  );
  return deliveryOf(result, ['Accepted', 'Unknown'], [], true);
}

// The only writes of station_message_pushes. A row says the station holds
// that content in that slot: written on an accepted (or lasting unsupported)
// delivery, removed on an accepted clear and at boot. Slot 0 marks a station
// that does not implement display messages (recordDisplayNotImplemented).

async function recordSlotPush(
  internalStationId: string,
  slot: number,
  templateState: StationMessageState,
  contentHash: string,
): Promise<void> {
  await db
    .insert(stationMessagePushes)
    .values({
      stationId: internalStationId,
      state: templateState,
      ocppMessageId: slot,
      contentHash,
    })
    .onConflictDoUpdate({
      target: [stationMessagePushes.stationId, stationMessagePushes.ocppMessageId],
      set: { state: templateState, contentHash, pushedAt: new Date() },
    });
}

async function forgetSlotPush(internalStationId: string, slot: number): Promise<void> {
  await db
    .delete(stationMessagePushes)
    .where(
      and(
        eq(stationMessagePushes.stationId, internalStationId),
        eq(stationMessagePushes.ocppMessageId, slot),
      ),
    );
}

async function forgetStationPushes(internalStationId: string): Promise<void> {
  await db
    .delete(stationMessagePushes)
    .where(eq(stationMessagePushes.stationId, internalStationId));
}

/**
 * Marks a 2.x station that answered NotImplemented: no station message goes to
 * it until its next boot. One info line when the mark is new.
 */
async function recordDisplayNotImplemented(
  internalStationId: string,
  stationOcppId: string,
  log: ServiceLogger,
): Promise<void> {
  const inserted = await db
    .insert(stationMessagePushes)
    .values({
      stationId: internalStationId,
      state: NOT_IMPLEMENTED_STATE,
      ocppMessageId: STATION_MESSAGE_NOT_IMPLEMENTED_SLOT,
      contentHash: '',
    })
    .onConflictDoNothing({
      target: [stationMessagePushes.stationId, stationMessagePushes.ocppMessageId],
    })
    .returning({ id: stationMessagePushes.id });
  if (inserted.length > 0) {
    log.info(
      { stationId: stationOcppId },
      'Station does not implement display messages; no station messages until its next boot',
    );
  }
}

/** True while the station answered NotImplemented since its last boot. */
async function displayNotImplemented(internalStationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: stationMessagePushes.id })
    .from(stationMessagePushes)
    .where(
      and(
        eq(stationMessagePushes.stationId, internalStationId),
        eq(stationMessagePushes.ocppMessageId, STATION_MESSAGE_NOT_IMPLEMENTED_SLOT),
      ),
    );
  return row != null;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function getCompanySettings(): Promise<{
  companyName: string;
  supportPhone: string;
  brandLine: string;
}> {
  const [rows, brandLine] = await Promise.all([
    client`
      SELECT key, value FROM settings
      WHERE key IN ('company.name', 'company.supportPhone')
    `,
    getStationMessageBrandLine(),
  ]);
  let companyName = 'EVtivity';
  let supportPhone = '';
  for (const row of rows) {
    const key = row['key'] as string;
    const value: unknown = row['value'];
    if (key === 'company.name' && typeof value === 'string') companyName = value;
    if (key === 'company.supportPhone' && typeof value === 'string') supportPhone = value;
  }
  return { companyName, supportPhone, brandLine };
}

/**
 * Display language of a station: its site's `station_message_language`, else
 * the `stationMessage.language` setting.
 */
async function resolveDisplayLanguage(
  siteLanguage: string | null | undefined,
): Promise<StationMessageLanguage> {
  if (isStationMessageLanguage(siteLanguage)) return siteLanguage;
  return getStationMessageLanguage();
}

/** The site display language of a station, null when the site has none. */
async function getStationSiteLanguage(internalStationId: string): Promise<string | null> {
  const [row] = await db
    .select({ language: sites.stationMessageLanguage })
    .from(chargingStations)
    .leftJoin(sites, eq(chargingStations.siteId, sites.id))
    .where(eq(chargingStations.id, internalStationId))
    .limit(1);
  return row?.language ?? null;
}

/**
 * Sends a slot unless the station already holds this content, and records it
 * once the station accepts it. Null when nothing was sent (empty or unchanged).
 */
async function dispatchAndUpsert(
  internalStationId: string,
  stationOcppId: string,
  ocppProtocol: string,
  slot: number,
  state: DispatchState,
  templateState: StationMessageState,
  rendered: string,
  log: ServiceLogger,
): Promise<SlotDelivery | null> {
  if (rendered.length === 0) return null;

  // The hash is of what the station gets (2.0.1 content is cut to its limit).
  const content = stationMessageContentFor(ocppProtocol, rendered);
  const contentHash = sha256Hex(content);

  const [existing] = await db
    .select({ contentHash: stationMessagePushes.contentHash })
    .from(stationMessagePushes)
    .where(
      and(
        eq(stationMessagePushes.stationId, internalStationId),
        eq(stationMessagePushes.ocppMessageId, slot),
      ),
    );

  if (existing != null && existing.contentHash === contentHash) {
    return null;
  }
  if (await displayNotImplemented(internalStationId)) return null;

  const delivery = await deliverStationMessageSlot(
    stationOcppId,
    ocppProtocol,
    slot,
    state,
    content,
  );
  if (delivery === 'accepted' || delivery === 'unsupported') {
    await recordSlotPush(internalStationId, slot, templateState, contentHash);
    log.debug(
      { stationId: stationOcppId, slot, templateState, delivery },
      'Station message dispatched',
    );
  } else if (delivery === 'not_implemented') {
    await recordDisplayNotImplemented(internalStationId, stationOcppId, log);
  } else {
    log.info(
      { stationId: stationOcppId, slot, templateState, delivery },
      'Station message not delivered',
    );
  }
  return delivery;
}

interface IdleResolution {
  state: 'available' | 'occupied' | 'reserved';
  /** A session runs and no connector is free. */
  charging?: boolean;
  driverFirstName?: string;
  reservationExpiresAt?: string;
}

/**
 * The idle state of a station without a reservation, from the statuses of its connectors and,
 * where they need it, whether a session is active.
 */
function idleStateOf(statuses: readonly string[], hasActiveSession: boolean): IdleResolution {
  const isOccupied = statuses.some((s) => isStatusIn(CABLE_ONLY_STATUSES, s));
  if (!hasActiveSession) return { state: isOccupied ? 'occupied' : 'available' };
  return noConnectorFree(statuses)
    ? { state: 'available', charging: true }
    : { state: 'available' };
}

function noConnectorFree(statuses: readonly string[]): boolean {
  return statuses.length > 0 && !statuses.includes('available');
}

async function resolveIdleState(
  internalStationId: string,
  language: StationMessageLanguage,
): Promise<IdleResolution> {
  const connectorRows = await db
    .select({ status: connectors.status })
    .from(connectors)
    .innerJoin(evses, eq(connectors.evseId, evses.id))
    .where(eq(evses.stationId, internalStationId));

  const statuses = connectorRows.map((r) => r.status);

  if (statuses.includes('reserved')) {
    const now = new Date();
    const [reservation] = await db
      .select({
        expiresAt: reservations.expiresAt,
        driverFirstName: drivers.firstName,
        siteTimezone: sites.timezone,
      })
      .from(reservations)
      .leftJoin(drivers, eq(reservations.driverId, drivers.id))
      .leftJoin(chargingStations, eq(reservations.stationId, chargingStations.id))
      .leftJoin(sites, eq(chargingStations.siteId, sites.id))
      .where(
        and(
          eq(reservations.stationId, internalStationId),
          inArray(reservations.status, [...STARTED_RESERVATION_STATUSES]),
          gt(reservations.expiresAt, now),
        ),
      )
      .limit(1);

    const result: IdleResolution = { state: 'reserved' };
    if (reservation?.driverFirstName != null) {
      result.driverFirstName = reservation.driverFirstName;
    }
    if (reservation?.expiresAt != null) {
      // Shown on the station display, so in the time zone of the station's site.
      const timezone = reservation.siteTimezone ?? (await getSystemTimezone());
      result.reservationExpiresAt = formatStationTime(reservation.expiresAt, language, timezone);
    }
    return result;
  }

  if (noConnectorFree(statuses) || statuses.some((s) => isStatusIn(CABLE_ONLY_STATUSES, s))) {
    const [activeSession] = await db
      .select({ id: chargingSessions.id })
      .from(chargingSessions)
      .where(
        and(
          eq(chargingSessions.stationId, internalStationId),
          eq(chargingSessions.status, 'active'),
        ),
      )
      .limit(1);

    return idleStateOf(statuses, activeSession != null);
  }

  return { state: 'available' };
}

/** The company settings every idle, faulted and unavailable screen shows. */
async function readScreenSettings() {
  const [company, pricingFormat, currency, priceDisplay, taxBasis] = await Promise.all([
    getCompanySettings(),
    getStationMessagePricingFormat(),
    getCompanyCurrency(),
    getCompanyPriceDisplay(),
    getCompanyTaxBasis(),
  ]);
  return { ...company, pricingFormat, currency, priceDisplay, taxBasis };
}

interface IdleScreen {
  slot: number;
  state: 'Idle' | 'Faulted' | 'Unavailable';
  templateState: StationMessageState;
  ctx: StationMessageContext;
}

/** The Idle, Faulted and Unavailable screens a station gets now, in the order they are sent. */
function idleScreens(
  station: { stationOcppId: string; ocppProtocol: string | null },
  idle: IdleResolution,
  displayPricing: StationDisplayPricing,
  settings: Awaited<ReturnType<typeof readScreenSettings>>,
  language: StationMessageLanguage,
): IdleScreen[] {
  // An OCPP 1.6 display shows what it gets at once, whatever the station does (2.x keeps the text
  // for its Idle state): no "Plug in to start" to a driver who charges.
  if (!isOcpp2x(station.ocppProtocol) && idle.charging === true) return [];

  // Prices at the point of sale follow company.priceDisplay: gross adds the
  // tariff tax (EU Price Indication Directive 98/6/EC, PAngV).
  const baseCtx: StationMessageContext = {
    companyName: settings.companyName,
    brandLine: settings.brandLine,
    stationOcppId: station.stationOcppId,
    supportPhone: settings.supportPhone,
    ...buildStationPriceContext({
      tariff: displayPricing.tariff,
      byKind: displayPricing.byKind,
      priceDisplay: settings.priceDisplay,
      taxBasis: settings.taxBasis,
      pricingFormat: settings.pricingFormat,
      currency: settings.currency,
      language,
    }),
  };
  const idleCtx: StationMessageContext = { ...baseCtx };
  if (idle.driverFirstName != null) idleCtx.driverFirstName = idle.driverFirstName;
  if (idle.reservationExpiresAt != null) idleCtx.reservationExpiresAt = idle.reservationExpiresAt;

  const idleScreen: IdleScreen = {
    slot: STATION_MESSAGE_SLOT_IDLE,
    state: 'Idle',
    templateState: idle.state,
    ctx: idleCtx,
  };
  if (!isOcpp2x(station.ocppProtocol)) return [idleScreen];
  return [
    idleScreen,
    {
      slot: STATION_MESSAGE_SLOT_FAULTED,
      state: 'Faulted',
      templateState: 'faulted',
      ctx: baseCtx,
    },
    {
      slot: STATION_MESSAGE_SLOT_UNAVAILABLE,
      state: 'Unavailable',
      templateState: 'unavailable',
      ctx: baseCtx,
    },
  ];
}

/**
 * Renders and sends the Idle, Faulted and Unavailable screens of a station.
 * `afterBoot` first forgets every slot the station held (it may have lost its
 * display messages when it restarted), so all of them are sent again.
 */
export async function pushAllStationMessages(
  stationOcppId: string,
  internalStationId: string,
  ocppProtocol: string | null,
  log: ServiceLogger,
  options: { afterBoot?: boolean } = {},
): Promise<StationRenderOutcome> {
  // OCPP 1.6 has no SetDisplayMessage: it gets the Idle screen only, through
  // the vendor DataTransfer in deliverStationMessageSlot.
  if (!isOcpp2x(ocppProtocol) && ocppProtocol !== 'ocpp1.6') return NO_RETRY;

  const enabled = await isStationMessageEnabled();
  if (!enabled) return NO_RETRY;

  const [station] = await db
    .select({
      id: chargingStations.id,
      kind: chargingStations.kind,
      siteLanguage: sites.stationMessageLanguage,
    })
    .from(chargingStations)
    .leftJoin(sites, eq(chargingStations.siteId, sites.id))
    .where(eq(chargingStations.id, internalStationId))
    .limit(1);

  // A Local Controller has no display: it refuses SetDisplayMessage as NotSupported.
  if (station == null || station.kind === 'local_controller') return NO_RETRY;

  if (options.afterBoot === true) await forgetStationPushes(internalStationId);

  const language = await resolveDisplayLanguage(station.siteLanguage);
  const [settings, idle, displayPricing] = await Promise.all([
    readScreenSettings(),
    resolveIdleState(internalStationId, language),
    // An idle screen does not know the EVSE yet: the station's only kind, the
    // price AC and DC agree on, else both (AC and DC tariffs).
    resolveStationDisplayPricing(client, internalStationId),
  ]);

  const deliveries: SlotDelivery[] = [];
  try {
    const screens = idleScreens(
      { stationOcppId, ocppProtocol },
      idle,
      displayPricing,
      settings,
      language,
    );
    for (const screen of screens) {
      const delivery = await dispatchAndUpsert(
        internalStationId,
        stationOcppId,
        ocppProtocol,
        screen.slot,
        screen.state,
        screen.templateState,
        await renderStationMessage(screen.templateState, screen.ctx, language),
        log,
      );
      if (delivery != null) deliveries.push(delivery);
    }
  } catch (err: unknown) {
    log.warn({ stationId: stationOcppId, error: err }, 'Failed to push station messages');
    // A slot whose record could not be written is sent again.
    deliveries.push('failed');
  }
  return renderOutcome(deliveries);
}

// Renders for one station run one at a time. Two events close together (a
// TransactionEvent and its meter values) would otherwise both read the old
// content hash and send the same message twice.
const stationRenderQueues = new Map<string, Promise<void>>();

export function runStationRender(
  internalStationId: string,
  render: () => Promise<void>,
): Promise<void> {
  const previous = stationRenderQueues.get(internalStationId) ?? Promise.resolve();
  // A failed render is logged by its caller and must not block the next one.
  const next = previous.catch(() => undefined).then(render);
  stationRenderQueues.set(internalStationId, next);
  void next.then(
    () => {
      if (stationRenderQueues.get(internalStationId) === next) {
        stationRenderQueues.delete(internalStationId);
      }
    },
    () => {
      if (stationRenderQueues.get(internalStationId) === next) {
        stationRenderQueues.delete(internalStationId);
      }
    },
  );
  return next;
}

export interface TransactionSessionRow {
  id: string;
  stationId: string;
  evseId: string | null;
  driverId: string | null;
  transactionId: string;
  startedAt: Date | string | null;
  energyDeliveredWh: string | number | null;
  currentCostCents: number | null;
  currency: string;
  chargingState: string | null;
  tariffIdleFeePricePerMinute: string | number | null;
  taxBasis: string | null;
  tariffTaxRate: string | number | null;
  /** Session status; absent in callers that build the row by hand. */
  status?: string;
}

interface TransactionMapping {
  templateState: 'charging' | 'suspended' | 'discharging';
  slot: number;
  dispatchState: DispatchState;
}

function mapChargingState(chargingState: string | null): TransactionMapping | null {
  const status = statusOfChargingState(chargingState ?? '');
  if (status === 'charging') {
    return {
      templateState: 'charging',
      slot: STATION_MESSAGE_SLOT_CHARGING,
      dispatchState: 'Charging',
    };
  }
  if (isStatusIn(SUSPENDED_STATUSES, status)) {
    return {
      templateState: 'suspended',
      slot: STATION_MESSAGE_SLOT_SUSPENDED,
      dispatchState: 'Suspended',
    };
  }
  if (status === 'discharging') {
    return {
      templateState: 'discharging',
      slot: STATION_MESSAGE_SLOT_DISCHARGING,
      dispatchState: 'Discharging',
    };
  }
  return null;
}

async function getLatestPowerKw(sessionId: string): Promise<number | null> {
  const powerW = await latestSessionPowerW(sessionId);
  return powerW == null || !Number.isFinite(powerW) ? null : powerW / 1000;
}

async function getDriverFirstName(driverId: string | null): Promise<string | undefined> {
  if (driverId == null) return undefined;
  const [row] = await db
    .select({ firstName: drivers.firstName })
    .from(drivers)
    .where(eq(drivers.id, driverId))
    .limit(1);
  return row?.firstName ?? undefined;
}

export async function pushTransactionMessage(
  internalStationId: string,
  stationOcppId: string,
  ocppProtocol: string | null,
  sessionRow: TransactionSessionRow,
  log: ServiceLogger,
): Promise<StationRenderOutcome> {
  if (!isOcpp2x(ocppProtocol)) return NO_RETRY;

  const enabled = await isStationMessageEnabled();
  if (!enabled) return NO_RETRY;

  const mapping = mapChargingState(sessionRow.chargingState);

  // Always inspect the existing slot rows so we can clear stale ones when the
  // charging state transitions out of Suspended/Discharging back to Charging
  // (or to a non-transaction state like Idle / EVConnected).
  const transactionSlots = [
    STATION_MESSAGE_SLOT_CHARGING,
    STATION_MESSAGE_SLOT_SUSPENDED,
    STATION_MESSAGE_SLOT_DISCHARGING,
  ];
  const existingPushes = await db
    .select({
      ocppMessageId: stationMessagePushes.ocppMessageId,
      contentHash: stationMessagePushes.contentHash,
    })
    .from(stationMessagePushes)
    .where(
      and(
        eq(stationMessagePushes.stationId, internalStationId),
        inArray(stationMessagePushes.ocppMessageId, transactionSlots),
      ),
    );

  const existingBySlot = new Map<number, string>();
  for (const row of existingPushes) {
    existingBySlot.set(row.ocppMessageId, row.contentHash);
  }

  const deliveries: SlotDelivery[] = [];

  if (mapping == null) {
    // Idle / EVConnected / null -- no active transaction message; clear any
    // tracked transaction slots so the station falls back to slot 9000.
    for (const slot of transactionSlots) {
      if (existingBySlot.has(slot)) {
        deliveries.push(
          await clearTrackedSlot(internalStationId, stationOcppId, ocppProtocol, slot, log),
        );
      }
    }
    return renderOutcome(deliveries);
  }

  const energyWh = sessionRow.energyDeliveredWh != null ? Number(sessionRow.energyDeliveredWh) : 0;

  const [
    { companyName, supportPhone, brandLine },
    powerKw,
    driverFirstName,
    siteLanguage,
    priceDisplay,
  ] = await Promise.all([
    getCompanySettings(),
    getLatestPowerKw(sessionRow.id),
    getDriverFirstName(sessionRow.driverId),
    getStationSiteLanguage(internalStationId),
    getCompanyPriceDisplay(),
  ]);
  const language = await resolveDisplayLanguage(siteLanguage);

  // The session cost always includes tax. The idle fee rate is a unit price,
  // shown net or gross per company.priceDisplay at the session's tax rate.
  const costFormatted = formatCurrencyAmount(
    sessionRow.currentCostCents ?? 0,
    sessionRow.currency,
    language,
  );
  const elapsedFormatted = formatStationElapsed(sessionRow.startedAt, language);
  const idleFeeRate = formatStationIdleFeeRate({
    pricePerMinute: sessionRow.tariffIdleFeePricePerMinute,
    taxRate: sessionRow.tariffTaxRate,
    priceDisplay,
    // The session's prices are in the basis it was priced in.
    taxBasis: resolveTaxBasis(sessionRow.taxBasis),
    currency: sessionRow.currency,
    language,
  });

  const ctx: StationMessageContext = {
    companyName,
    brandLine,
    stationOcppId,
    supportPhone,
    energyKwh: formatStationQuantity(energyWh / 1000, language),
    powerKw: powerKw == null ? '' : formatStationQuantity(powerKw, language),
    costFormatted,
    elapsedFormatted,
    ...stationTaxNoteContext(taxRateFraction(sessionRow.tariffTaxRate), priceDisplay, language),
  };
  if (idleFeeRate.length > 0) {
    ctx.idleFeeRate = idleFeeRate;
  }
  if (driverFirstName != null) {
    ctx.driverFirstName = driverFirstName;
  }

  let rendered: string;
  try {
    rendered = await renderStationMessage(mapping.templateState, ctx, language);
  } catch (err: unknown) {
    log.warn(
      { stationId: stationOcppId, templateState: mapping.templateState, error: err },
      'Failed to render transaction station message',
    );
    return NO_RETRY;
  }

  if (rendered.length === 0) return NO_RETRY;
  // The hash is of what the station gets (2.0.1 content is cut to its limit).
  const content = stationMessageContentFor(ocppProtocol, rendered);
  const contentHash = sha256Hex(content);

  if (await displayNotImplemented(internalStationId)) return NO_RETRY;
  if (existingBySlot.get(mapping.slot) !== contentHash) {
    try {
      const delivery = await deliverStationMessageSlot(
        stationOcppId,
        ocppProtocol,
        mapping.slot,
        mapping.dispatchState,
        content,
      );
      deliveries.push(delivery);
      if (delivery === 'accepted') {
        await recordSlotPush(internalStationId, mapping.slot, mapping.templateState, contentHash);
        log.debug(
          {
            stationId: stationOcppId,
            slot: mapping.slot,
            templateState: mapping.templateState,
            transactionId: sessionRow.transactionId,
          },
          'Transaction station message dispatched',
        );
      } else if (delivery === 'not_implemented') {
        await recordDisplayNotImplemented(internalStationId, stationOcppId, log);
        return NO_RETRY;
      } else {
        log.info(
          { stationId: stationOcppId, slot: mapping.slot, delivery },
          'Transaction station message not delivered',
        );
      }
    } catch (err: unknown) {
      deliveries.push('failed');
      log.warn(
        { stationId: stationOcppId, slot: mapping.slot, error: err },
        'Failed to dispatch transaction station message',
      );
    }
  }

  // Clear any sibling transaction slots that aren't this one. When transitioning
  // Charging -> Suspended, slot 9001 must be cleared so the station's MessageState
  // can match Suspended's slot. Same logic applies for the reverse direction.
  for (const slot of transactionSlots) {
    if (slot === mapping.slot) continue;
    if (!existingBySlot.has(slot)) continue;
    deliveries.push(
      await clearTrackedSlot(internalStationId, stationOcppId, ocppProtocol, slot, log),
    );
  }
  return renderOutcome(deliveries);
}

/**
 * Clears a recorded slot on the station and forgets the record once the
 * station confirms. A failed clear keeps the record, so the next trigger
 * clears it again.
 */
async function clearTrackedSlot(
  internalStationId: string,
  stationOcppId: string,
  ocppProtocol: string,
  slot: number,
  log: ServiceLogger,
): Promise<SlotDelivery> {
  try {
    if (await displayNotImplemented(internalStationId)) return 'not_implemented';
    const delivery = await deliverStationMessageClear(stationOcppId, ocppProtocol, slot);
    if (delivery === 'accepted') {
      await forgetSlotPush(internalStationId, slot);
    } else if (delivery === 'not_implemented') {
      await recordDisplayNotImplemented(internalStationId, stationOcppId, log);
    } else {
      log.info({ stationId: stationOcppId, slot, delivery }, 'Station message slot not cleared');
    }
    return delivery;
  } catch (err: unknown) {
    log.warn(
      { stationId: stationOcppId, slot, error: err },
      'Failed to clear transaction message slot',
    );
    return 'failed';
  }
}

export async function clearAllTransactionMessages(
  internalStationId: string,
  stationOcppId: string,
  ocppProtocol: string | null,
  log: ServiceLogger,
): Promise<StationRenderOutcome> {
  if (!isOcpp2x(ocppProtocol)) return NO_RETRY;

  const transactionSlots = [
    STATION_MESSAGE_SLOT_CHARGING,
    STATION_MESSAGE_SLOT_SUSPENDED,
    STATION_MESSAGE_SLOT_DISCHARGING,
  ];

  const existingPushes = await db
    .select({ ocppMessageId: stationMessagePushes.ocppMessageId })
    .from(stationMessagePushes)
    .where(
      and(
        eq(stationMessagePushes.stationId, internalStationId),
        inArray(stationMessagePushes.ocppMessageId, transactionSlots),
      ),
    );

  const deliveries: SlotDelivery[] = [];
  for (const row of existingPushes) {
    deliveries.push(
      await clearTrackedSlot(
        internalStationId,
        stationOcppId,
        ocppProtocol,
        row.ocppMessageId,
        log,
      ),
    );
  }
  return renderOutcome(deliveries);
}

export async function loadTransactionSessionById(
  sessionId: string,
): Promise<TransactionSessionRow | null> {
  const [row] = await db
    .select({
      id: chargingSessions.id,
      stationId: chargingSessions.stationId,
      evseId: chargingSessions.evseId,
      driverId: chargingSessions.driverId,
      transactionId: chargingSessions.transactionId,
      startedAt: chargingSessions.startedAt,
      energyDeliveredWh: chargingSessions.energyDeliveredWh,
      currentCostCents: chargingSessions.currentCostCents,
      currency: sessionCurrencySql(),
      tariffIdleFeePricePerMinute: chargingSessions.tariffIdleFeePricePerMinute,
      taxBasis: chargingSessions.taxBasis,
      tariffTaxRate: chargingSessions.tariffTaxRate,
      status: chargingSessions.status,
      // A station sends chargingState only when it changes, so the state is the
      // one in the latest stored TransactionEvent that carried it.
      chargingState: sql<string | null>`(
        SELECT te.payload->>'chargingState' FROM transaction_events te
        WHERE te.session_id = charging_sessions.id
          AND te.payload->>'chargingState' IS NOT NULL
        ORDER BY te.seq_no DESC, te.id DESC
        LIMIT 1
      )`,
    })
    .from(chargingSessions)
    .where(eq(chargingSessions.id, sessionId))
    .limit(1);

  if (row == null) return null;

  return {
    id: row.id,
    stationId: row.stationId,
    evseId: row.evseId,
    driverId: row.driverId,
    transactionId: row.transactionId,
    startedAt: row.startedAt,
    energyDeliveredWh: row.energyDeliveredWh,
    currentCostCents: row.currentCostCents,
    currency: row.currency,
    chargingState: row.chargingState,
    tariffIdleFeePricePerMinute: row.tariffIdleFeePricePerMinute,
    taxBasis: row.taxBasis,
    tariffTaxRate: row.tariffTaxRate,
    status: row.status,
  };
}

export interface StationRefreshJob {
  stationOcppId: string;
  internalStationId: string;
  ocppProtocol: string;
  /** The station booted: forget its recorded slots and send every one again. */
  afterBoot?: boolean;
  /** Retry number after a failed delivery (1 to STATION_MESSAGE_RETRY_DELAYS_MS.length). */
  retry?: number;
}

export interface StationTransactionJob {
  sessionId: string;
  internalStationId: string;
  stationOcppId: string;
  ocppProtocol: string;
  eventType: 'started' | 'updated' | 'ended';
  chargingState?: string | null;
  /** Retry number after a failed delivery (1 to STATION_MESSAGE_RETRY_DELAYS_MS.length). */
  retry?: number;
}

/** Deduplication id of a repush scope ('.' separated: BullMQ ids reject ':'). */
export function stationMessageRepushDedupId(job: StationMessageRepushJob): string {
  if (job.siteId != null) return `smr.site.${job.siteId}`;
  if (job.stationId != null) return `smr.station.${job.stationId}`;
  if (job.pricingGroupId != null) return `smr.group.${job.pricingGroupId}`;
  return 'smr.all';
}

/** A delayed job that a later add with the same id replaces (debounce, P7). */
function debounced(id: string, ms: number): JobsOptions {
  return { delay: ms, deduplication: { id, ttl: ms, extend: true, replace: true } };
}

async function addStationMessageJob(name: string, data: object, opts: JobsOptions): Promise<void> {
  await jobQueue(STATION_MESSAGE_QUEUE, STATION_MESSAGE_JOB_OPTIONS).add(name, data, opts);
}

/**
 * Queues a re-render of a station's Idle, Faulted and Unavailable screens.
 * Events of one station within the debounce window make one job. Throws when
 * the job cannot be added; callers are fail-open.
 */
export async function enqueueStationRefresh(job: StationRefreshJob): Promise<void> {
  // A boot render has its own id: a status refresh in the same window must
  // not replace it and drop the afterBoot flag.
  const id =
    job.afterBoot === true ? `smf.boot.${job.internalStationId}` : `smf.${job.internalStationId}`;
  await addStationMessageJob(
    STATION_MESSAGE_JOBS.REFRESH,
    job,
    debounced(id, STATION_MESSAGE_EVENT_DEBOUNCE_MS),
  );
}

/**
 * Queues a re-render of a session's transaction screen. One id per session: a
 * later event replaces a pending one, and the job clears the slots when the
 * session has ended by the time it runs. Throws when the job cannot be added;
 * callers are fail-open.
 */
export async function enqueueStationTransaction(job: StationTransactionJob): Promise<void> {
  await addStationMessageJob(
    STATION_MESSAGE_JOBS.TRANSACTION,
    job,
    debounced(`smt.${job.sessionId}`, STATION_MESSAGE_EVENT_DEBOUNCE_MS),
  );
}

/**
 * Queues the retry of a render whose delivery failed, after the delay of the
 * next retry number (STATION_MESSAGE_RETRY_DELAYS_MS). After the last one the
 * slot waits for the next trigger. A retry has its own dedup id, so it never
 * delays an event render; a newer failure replaces a pending retry.
 */
async function retryFailedDelivery(
  name: string,
  dedupId: string,
  data: StationRefreshJob | StationTransactionJob,
  outcome: StationRenderOutcome,
  log: ServiceLogger,
): Promise<void> {
  if (!outcome.retry) return;
  const done = data.retry ?? 0;
  const delay = STATION_MESSAGE_RETRY_DELAYS_MS[done];
  if (delay == null) {
    log.warn(
      { stationId: data.stationOcppId, retries: done },
      'Station message delivery failed after its retries; waiting for the next trigger',
    );
    return;
  }
  try {
    await addStationMessageJob(name, { ...data, retry: done + 1 }, debounced(dedupId, delay));
  } catch (err: unknown) {
    log.warn({ stationId: data.stationOcppId, error: err }, 'Station message retry not queued');
  }
}

/** Queues the retry of a station refresh (never with afterBoot: the slots are forgotten already). */
async function retryStationRefresh(
  job: StationRefreshJob,
  outcome: StationRenderOutcome,
  log: ServiceLogger,
): Promise<void> {
  const data: StationRefreshJob = {
    stationOcppId: job.stationOcppId,
    internalStationId: job.internalStationId,
    ocppProtocol: job.ocppProtocol,
    ...(job.retry != null ? { retry: job.retry } : {}),
  };
  await retryFailedDelivery(
    STATION_MESSAGE_JOBS.REFRESH,
    `smf.retry.${job.internalStationId}`,
    data,
    outcome,
    log,
  );
}

/**
 * Queues the transaction screen render of each active session of a station
 * that just booted. Runs after the boot render forgot the station's slots, so
 * the 9001 to 9003 screen goes out again at once instead of on the next cron
 * tick. Fail-open: a failed read or add leaves the screen to that tick.
 */
async function enqueueBootTransactionScreens(
  job: StationRefreshJob,
  log: ServiceLogger,
): Promise<void> {
  if (!isOcpp2x(job.ocppProtocol)) return;
  try {
    if (!(await isStationMessageEnabled())) return;
    const sessions = await db
      .select({ id: chargingSessions.id })
      .from(chargingSessions)
      .where(
        and(
          eq(chargingSessions.stationId, job.internalStationId),
          eq(chargingSessions.status, 'active'),
        ),
      );
    for (const session of sessions) {
      // No chargingState: the render keeps the state the station last reported.
      await enqueueStationTransaction({
        sessionId: session.id,
        internalStationId: job.internalStationId,
        stationOcppId: job.stationOcppId,
        ocppProtocol: job.ocppProtocol,
        eventType: 'updated',
      });
    }
  } catch (err: unknown) {
    log.warn(
      { stationId: job.stationOcppId, error: err },
      'Transaction screens not queued after the boot; the charging refresh sends them',
    );
  }
}

/**
 * Re-renders the Idle, Faulted and Unavailable screens of one station, all of
 * them after a boot, and after a boot queues the transaction screen of each
 * active session. A failed delivery queues a retry.
 */
export async function runStationRefresh(
  job: StationRefreshJob,
  log: ServiceLogger,
  render: StationRenderRunner = runStationRender,
): Promise<void> {
  let outcome: StationRenderOutcome = NO_RETRY;
  await render(job.internalStationId, async () => {
    outcome = await pushAllStationMessages(
      job.stationOcppId,
      job.internalStationId,
      job.ocppProtocol,
      log,
      { afterBoot: job.afterBoot === true },
    );
  });
  await retryStationRefresh(job, outcome, log);
  if (job.afterBoot === true) await enqueueBootTransactionScreens(job, log);
}

/**
 * Re-renders the transaction screen of a session. An ended event, or a
 * session that is no longer active (a debounced job can run after the
 * session ended), clears the transaction slots instead.
 */
export async function runStationTransaction(
  job: StationTransactionJob,
  log: ServiceLogger,
  render: StationRenderRunner = runStationRender,
): Promise<void> {
  const { sessionId, internalStationId, stationOcppId, ocppProtocol } = job;
  let outcome: StationRenderOutcome = NO_RETRY;
  await render(internalStationId, async () => {
    if (job.eventType === 'ended') {
      outcome = await clearAllTransactionMessages(
        internalStationId,
        stationOcppId,
        ocppProtocol,
        log,
      );
      return;
    }

    const sessionRow = await loadTransactionSessionById(sessionId);
    if (sessionRow == null) return;
    if (sessionRow.status != null && sessionRow.status !== 'active') {
      outcome = await clearAllTransactionMessages(
        internalStationId,
        stationOcppId,
        ocppProtocol,
        log,
      );
      return;
    }

    // Without a chargingState in the event, keep the last state the station reported.
    if (job.chargingState != null) sessionRow.chargingState = job.chargingState;

    outcome = await pushTransactionMessage(
      internalStationId,
      stationOcppId,
      ocppProtocol,
      sessionRow,
      log,
    );
  });
  await retryFailedDelivery(
    STATION_MESSAGE_JOBS.TRANSACTION,
    `smt.retry.${sessionId}`,
    job,
    outcome,
    log,
  );
}

/** How many stations of a re-push are compared at once. */
export const STATION_MESSAGE_REPUSH_CHUNK = 200;

interface RepushStation {
  id: string;
  stationOcppId: string;
  ocppProtocol: string | null;
}

/**
 * The stations of a chunk a re-push has to visit: every one but those that hold their Idle,
 * Faulted and Unavailable screens already. It reads and renders what `pushAllStationMessages`
 * does for one station, with the same few queries however many stations the chunk has. A visited
 * station is read again under its render lock, so nothing is sent from what is read here.
 */
async function stationsToVisit(stations: readonly RepushStation[]): Promise<RepushStation[]> {
  if (!(await isStationMessageEnabled())) return [];
  const ids = stations.map((s) => s.id);
  const [facts, connectorRows, sessionRows, pushRows, settings, pricing] = await Promise.all([
    db
      .select({
        id: chargingStations.id,
        kind: chargingStations.kind,
        siteLanguage: sites.stationMessageLanguage,
      })
      .from(chargingStations)
      .leftJoin(sites, eq(chargingStations.siteId, sites.id))
      .where(inArray(chargingStations.id, ids)),
    db
      .select({ stationId: evses.stationId, status: connectors.status })
      .from(connectors)
      .innerJoin(evses, eq(connectors.evseId, evses.id))
      .where(inArray(evses.stationId, ids)),
    db
      .select({ stationId: chargingSessions.stationId })
      .from(chargingSessions)
      .where(and(inArray(chargingSessions.stationId, ids), eq(chargingSessions.status, 'active'))),
    db
      .select({
        stationId: stationMessagePushes.stationId,
        slot: stationMessagePushes.ocppMessageId,
        contentHash: stationMessagePushes.contentHash,
      })
      .from(stationMessagePushes)
      .where(inArray(stationMessagePushes.stationId, ids)),
    readScreenSettings(),
    resolveStationsDisplayPricing(client, ids),
  ]);
  const factsOf = new Map(facts.map((f) => [f.id, f]));
  const charging = new Set(sessionRows.map((s) => s.stationId));
  const statusesOf = new Map<string, string[]>();
  for (const row of connectorRows) {
    const statuses = statusesOf.get(row.stationId) ?? [];
    statuses.push(row.status);
    statusesOf.set(row.stationId, statuses);
  }
  const heldBy = new Map(pushRows.map((p) => [`${p.stationId}|${String(p.slot)}`, p.contentHash]));

  const toVisit: RepushStation[] = [];
  for (const station of stations) {
    const fact = factsOf.get(station.id);
    const statuses = statusesOf.get(station.id) ?? [];
    const displayPricing = pricing.get(station.id);
    // A reserved screen names the driver and the end of the reservation: the visit reads them.
    if (
      fact == null ||
      displayPricing == null ||
      station.ocppProtocol == null ||
      statuses.includes('reserved')
    ) {
      toVisit.push(station);
      continue;
    }
    if (fact.kind === 'local_controller') continue;
    const language = await resolveDisplayLanguage(fact.siteLanguage);
    const idle = idleStateOf(statuses, charging.has(station.id));
    for (const screen of idleScreens(station, idle, displayPricing, settings, language)) {
      const rendered = await renderStationMessage(screen.templateState, screen.ctx, language);
      if (rendered.length === 0) continue;
      const content = stationMessageContentFor(station.ocppProtocol, rendered);
      if (heldBy.get(`${station.id}|${String(screen.slot)}`) === sha256Hex(content)) continue;
      toVisit.push(station);
      break;
    }
  }
  return toVisit;
}

/**
 * Re-renders the Idle, Faulted and Unavailable screens of every online station
 * (or of one site's stations). The content hash skips stations whose screen
 * did not change: they are found a chunk at a time and not visited. A re-push of many stations leaves conformance test stations
 * out; a re-push of one station by id does not.
 */
export async function pushAllMessagesToAllStations(
  log: ServiceLogger,
  options: StationMessageRepushJob = {},
  render: StationRenderRunner = runStationRender,
): Promise<void> {
  const conditions = [eq(chargingStations.isOnline, true)];
  if (options.siteId != null) conditions.push(eq(chargingStations.siteId, options.siteId));
  if (options.stationId != null) conditions.push(eq(chargingStations.id, options.stationId));
  else conditions.push(isOperatorStation());
  if (options.pricingGroupId != null) {
    conditions.push(sql`(
      EXISTS (
        SELECT 1 FROM pricing_groups pg
        WHERE pg.id = ${options.pricingGroupId} AND pg.is_default
      )
      OR EXISTS (
        SELECT 1 FROM pricing_group_stations pgs
        WHERE pgs.pricing_group_id = ${options.pricingGroupId}
          AND pgs.station_id = ${chargingStations.id}
      )
      OR EXISTS (
        SELECT 1 FROM pricing_group_sites pgsi
        WHERE pgsi.pricing_group_id = ${options.pricingGroupId}
          AND pgsi.site_id = ${chargingStations.siteId}
      )
    )`);
  }
  const onlineStations = await db
    .select({
      id: chargingStations.id,
      stationOcppId: chargingStations.stationId,
      ocppProtocol: chargingStations.ocppProtocol,
    })
    .from(chargingStations)
    .where(and(...conditions));

  let pushed = 0;
  const pushStation = async (station: RepushStation): Promise<void> => {
    try {
      let outcome: StationRenderOutcome = NO_RETRY;
      await render(station.id, async () => {
        outcome = await pushAllStationMessages(
          station.stationOcppId,
          station.id,
          station.ocppProtocol,
          log,
        );
      });
      if (station.ocppProtocol != null) {
        await retryStationRefresh(
          {
            stationOcppId: station.stationOcppId,
            internalStationId: station.id,
            ocppProtocol: station.ocppProtocol,
          },
          outcome,
          log,
        );
      }
      pushed++;
    } catch (err: unknown) {
      log.warn(
        { stationId: station.stationOcppId, error: err },
        'Failed to push station messages to station',
      );
    }
  };
  // A bounded pool: each runner takes the next station when its last one is
  // done, so a silent station holds one runner and the rest move on (OO-1).
  const waiting: RepushStation[] = [];
  let next = 0;
  let comparing: Promise<void> | null = null;
  const compareChunk = async (chunk: RepushStation[]): Promise<void> => {
    let toVisit = chunk;
    // One station is read by its visit alone.
    if (onlineStations.length > 1) {
      try {
        toVisit = await stationsToVisit(chunk);
      } catch (err: unknown) {
        log.warn({ error: err }, 'Station message comparison failed, visiting every station');
      }
    }
    waiting.push(...toVisit);
  };
  const nextStation = async (): Promise<RepushStation | undefined> => {
    while (waiting.length === 0) {
      if (comparing == null) {
        if (next >= onlineStations.length) return undefined;
        const chunk = onlineStations.slice(next, next + STATION_MESSAGE_REPUSH_CHUNK);
        next += chunk.length;
        comparing = compareChunk(chunk).finally(() => {
          comparing = null;
        });
      }
      await comparing;
    }
    return waiting.shift();
  };
  const runner = async (): Promise<void> => {
    for (let station = await nextStation(); station != null; station = await nextStation()) {
      await pushStation(station);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(STATION_MESSAGE_REPUSH_CONCURRENCY, onlineStations.length) },
      runner,
    ),
  );

  if (pushed > 0) {
    log.info({ pushed, ...options }, 'Station messages pushed to stations');
  }
}

/**
 * Asks every process to drop its station message caches and queues the
 * re-render of the station screens (all online stations, or a scope), one
 * job per scope within the debounce window. Called after a change to a
 * setting, a state template, a site display language, a station's site, or
 * pricing. The job waits in Redis while no worker runs. Fail-open: a failed
 * publish or add (Redis down) leaves the screens to the next event or cron
 * tick.
 */
export async function requestStationMessageRepush(
  log: ServiceLogger,
  job: StationMessageRepushJob = {},
): Promise<void> {
  try {
    await getPubSub().publish('cache_invalidate', JSON.stringify({ kind: 'station_message' }));
  } catch (err: unknown) {
    log.warn({ error: err, ...job }, 'Station message cache invalidation failed');
  }
  try {
    await addStationMessageJob(
      STATION_MESSAGE_JOBS.REPUSH,
      job,
      debounced(stationMessageRepushDedupId(job), STATION_MESSAGE_REPUSH_DEBOUNCE_MS),
    );
  } catch (err: unknown) {
    log.warn({ error: err, ...job }, 'Station message repush request failed');
  }
}
