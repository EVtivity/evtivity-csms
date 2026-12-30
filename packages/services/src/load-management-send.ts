// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomUUID } from 'node:crypto';
import { eq, and, inArray, isNotNull, like, or } from 'drizzle-orm';
import {
  db,
  chargingStations,
  evses,
  stationConfigurations,
  claimAndLogAllocations,
  client,
  loadManagementFenceHolds,
  loseUnsentCommands,
  markAllocationEntriesNotSent,
  recordAllocationEntryReply,
  writeLoadManagementRecords,
} from '@evtivity/database';
import type {
  LoadAllocationEntryInput,
  LoadAllocationHeader,
  LoadAllocationNotSent,
} from '@evtivity/database';
import { entriesAfterFailures } from '@evtivity/load-rules/load-limit-failures';
import {
  entriesForCuts,
  entriesForRaises,
  defaultReleaseKey,
  RaiseBasisChanged,
  SendClassificationChanged,
  type CountedLimit,
  type LimitSendCommand,
  type LimitSendFailure,
} from '@evtivity/load-rules/load-limit-sends';
import {
  entriesWithCreditClears,
  entriesWithLimitClears,
  entriesWithTxProfileClears,
} from '@evtivity/load-rules/load-limit-clears';
import { expireWaits } from '@evtivity/load-rules/load-limit-reservations';
import {
  parseAppliedAllocations,
  type AppliedAllocation,
} from '@evtivity/load-rules/load-limit-records';
import type { ServiceLogger } from '@evtivity/lib';
import type { PubSubClient } from '@evtivity/lib';
import {
  OCPP_COMMAND_RESULTS_CHANNEL,
  awaitPubSubReply,
  createLogger,
  publishOcppCommand,
} from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import {
  chargingNeedsProfileId,
  loadManagementDefaultProfileId,
} from '@evtivity/load-rules/charging-profile-ids';
import {
  cutsBeforeRaises,
  lowersLimit,
  stationProfileWatts,
} from '@evtivity/load-rules/load-management-rules';
import {
  buildEvseDefaultProfile,
  buildEvseLimitProfile,
} from '@evtivity/load-rules/evse-limit-profiles';
import type {
  EvseDefaultCommand,
  EvseDefaultRelease,
  EvseLimitCommand,
  EvseLimitRelease,
} from '@evtivity/load-rules/evse-limit-profiles';
import {
  type StationRate,
  loadManagementProfileId,
  loadManagementCreditProfileId,
  buildLoadManagementProfile,
} from '@evtivity/load-rules/load-management-profiles';
import { MAX_EXTERNAL_CONSTRAINTS_ID_VARIABLE } from '@evtivity/load-rules/load-management-rate-units';
import { type AllocationResult } from '@evtivity/load-rules/load-management-model';

const logger = createLogger('load-management');

/** One SetChargingProfile of a send, built before it is logged and published. */
export interface PreparedLimitCommand {
  stationId: string;
  stationDbId: string;
  commandId: string;
  payload: Record<string, unknown>;
  /** The limit in kW. */
  kw: number;
  /** What the station enforces once it applies the command, kW (`LimitCommand.enforcedKw`). */
  enforcedKw: number;
  /** A station limit (or its credit profile), the TxProfile of one EVSE, or an EVSE's TxDefaultProfile. */
  source:
    | { scope: 'station'; command: LimitCommand; rate: StationRate | undefined }
    | { scope: 'evse'; command: EvseLimitCommand }
    | { scope: 'evseDefault'; command: EvseDefaultCommand };
}

/** One ClearChargingProfile by the credit profile id, for a credit of no known bound. */
export interface PreparedCreditClear {
  stationId: string;
  stationDbId: string;
  commandId: string;
  chargingProfileId: number;
}

/** The commands of one send, in their groups: cuts go out before raises. */
export interface AllocationSend {
  stationCuts: PreparedLimitCommand[];
  evseCuts: PreparedLimitCommand[];
  evseRaises: PreparedLimitCommand[];
  stationRaises: PreparedLimitCommand[];
  releases: EvseLimitRelease[];
  /** The defaults no longer needed, cleared by id with the raises. */
  defaultReleases: EvseDefaultRelease[];
  /**
   * Credit profiles of no known bound, cleared by id with the cuts. Their
   * stations are reserved, so no raise waits for them.
   */
  creditClears: PreparedCreditClear[];
  /**
   * The station limit and credit profile a station on EVSE defaults may
   * still hold from its earlier method, cleared by id with the cuts.
   */
  limitClears: PreparedCreditClear[];
  /** Clears by exact id of the retired TxProfiles a station may still hold. */
  txProfileClears?: PreparedCreditClear[];
  /**
   * Stations the allocation counts at a reservation (an unconfirmed or refused
   * limit): no raise depends on their cut, so it is not awaited.
   */
  reservedStations: string[];
}

/** What a send did: what it held back and which awaited cuts went unconfirmed. */
interface AllocationSendOutcome {
  /** Every command was published, and every awaited cut accepted. */
  sent: boolean;
  /** The commands the stations never decided on: an awaited cut not accepted, or a command not published. */
  failures: LimitSendFailure[];
  /** Command ids of the limits that were not published (held raises included). */
  heldCommandIds: { stationDbId: string; commandId: string }[];
}

interface AllocationSendHooks {
  /**
   * Records the raises as sends before they are published (the second claim,
   * fenced). False: the raises were not recorded, and none goes out.
   */
  beforeRaises?: () => Promise<boolean>;
  /**
   * A clear of the station limit of an earlier method is a raise: only the clears the raise
   * claim recorded go out (`entriesWithLimitClears`); none without the hook.
   */
  limitClearRecorded?: (commandId: string) => boolean;
}

/** The state model's view of one prepared command (none for a release). */
export function limitSendCommand(command: PreparedLimitCommand): LimitSendCommand {
  if (command.source.scope === 'evse') {
    return {
      stationDbId: command.stationDbId,
      commandId: command.commandId,
      kw: command.kw,
      target: 'evse',
      transactionId: command.source.command.limit.transactionId,
      ...(command.source.command.rateUnit === 'W' ? { watts: true } : {}),
    };
  }
  if (command.source.scope === 'evseDefault') {
    return {
      stationDbId: command.stationDbId,
      commandId: command.commandId,
      kw: command.kw,
      target: 'evseDefault',
      evseNumber: command.source.command.value.evseNumber,
      // The record keeps the profile id, so an unchanged default is known by it.
      profileId: command.source.command.profileId,
      ...(command.source.command.value.rateUnit === 'W' ? { watts: true } : {}),
    };
  }
  const validTo = command.source.command.validTo;
  return {
    stationDbId: command.stationDbId,
    commandId: command.commandId,
    kw: command.enforcedKw,
    target: validTo != null ? 'credit' : 'station',
    ...(validTo != null ? { validTo: validTo.toISOString() } : {}),
    ...profileIdField(command.payload),
    ...((command.source.rate?.rateUnit ?? 'W') === 'W' ? { watts: true } : {}),
  };
}

/** The id of a SetChargingProfile payload's profile (2.x `id`, 1.6 `chargingProfileId`). */
function profileIdField(payload: Record<string, unknown>): { profileId?: number } {
  const profile = (payload['chargingProfile'] ?? payload['csChargingProfiles']) as
    | Record<string, unknown>
    | undefined;
  const id = profile?.['id'] ?? profile?.['chargingProfileId'];
  return typeof id === 'number' ? { profileId: id } : {};
}

function sendFailure(command: PreparedLimitCommand): LimitSendFailure {
  const c = limitSendCommand(command);
  return {
    stationDbId: c.stationDbId,
    commandId: c.commandId,
    target: c.target,
    ...(c.transactionId != null ? { transactionId: c.transactionId } : {}),
    ...(c.evseNumber != null ? { evseNumber: c.evseNumber } : {}),
  };
}

/** The id of every command of a send that a claim may have recorded. */
function recordedCommandIds(send: AllocationSend): Set<string> {
  return new Set(
    [
      ...send.stationCuts,
      ...send.evseCuts,
      ...send.evseRaises,
      ...send.stationRaises,
      ...send.creditClears,
      ...(send.txProfileClears ?? []),
      ...send.releases,
      ...send.defaultReleases,
      ...send.limitClears,
    ]
      .map((c) => c.commandId)
      .filter((id) => id != null),
  );
}

/**
 * The records of a send whose limits did not go out move to lost, so the next
 * cycle sends them again (a record waits only for a limit that went out), also when another worker took
 * the site. Never throws: without it the records wait as after a crash.
 */
async function recordNothingSent(
  siteId: string,
  send: AllocationSend,
  log: ServiceLogger,
): Promise<void> {
  try {
    if (!(await loseUnsentCommands(client, siteId, recordedCommandIds(send)))) {
      log.info({ siteId }, 'Load management was turned off, its unsent limits stay as recorded');
    }
  } catch (err: unknown) {
    // fail-open: a station limit is lost after its wait, an EVSE limit after its reply bound.
    log.warn({ err, siteId }, 'Load management limits not sent, their records not corrected');
  }
}

/** The log entries of a send that did not go out (`not_sent`). Never throws. */
async function recordEntriesNotSent(
  siteId: string,
  entries: readonly LoadAllocationEntryInput[],
  log: ServiceLogger,
): Promise<void> {
  try {
    await markAllocationEntriesNotSent(entries.map((e) => e.commandId));
  } catch (err: unknown) {
    // fail-open: the entries then show no reply.
    log.warn({ err, siteId }, 'Recording unsent limits on the load allocation log failed');
  }
}

/**
 * The replace key of a load management limit (issue 76, Q1): its EVSE (1.6
 * connector), purpose and profile id. A newer limit for the same target
 * replaces one still queued at the OCPP server; the lane is the station's
 * connection, so the key needs no station.
 */
export function limitReplaceKey(payload: Record<string, unknown>): string {
  // A station holds one profile per id and a set of that id replaces it, so a
  // set and a clear of one id share a key: neither passes the other (D7).
  const profile = (payload['chargingProfile'] ?? {}) as Record<string, unknown>;
  return `lm:profile:${String(profile['id'] ?? payload['chargingProfileId'])}`;
}

async function publishPreparedCommand(
  pubsub: PubSubClient,
  command: PreparedLimitCommand,
  log: ServiceLogger,
  notifySent = false,
): Promise<boolean> {
  // Never queued for an offline station: the limit would be stale on
  // reconnect, and the next cycle sends the current one (the station is
  // reserved while offline). Clears stay queued.
  try {
    await publishOcppCommand(pubsub, {
      stationId: command.stationId,
      action: 'SetChargingProfile',
      payload: command.payload,
      commandId: command.commandId,
      noQueue: true,
      replaceKey: limitReplaceKey(command.payload),
      ...(notifySent ? { notifySent: true } : {}),
    });
    return true;
  } catch (err: unknown) {
    log.error(
      {
        err,
        stationId: command.stationId,
        ...(command.source.scope === 'evse'
          ? { evseId: command.source.command.limit.evseNumber }
          : command.source.scope === 'evseDefault'
            ? { evseId: command.source.command.value.evseNumber }
            : {}),
      },
      command.source.scope === 'station'
        ? 'Failed to dispatch SetChargingProfile'
        : command.source.scope === 'evse'
          ? 'Failed to dispatch the EVSE limit'
          : 'Failed to dispatch the EVSE default limit',
    );
    return false;
  }
}

/**
 * Remove the load management limit from stations it no longer manages (load
 * management turned off, the station left its circuit or the site). Returns
 * false when a publish failed.
 */
export async function clearLoadManagementProfiles(
  stationIds: readonly string[],
  log: ServiceLogger,
): Promise<boolean> {
  const pubsub = getPubSub();
  const unique = [...new Set(stationIds)];
  // Each station's profile id follows its MaxExternalConstraintsId.
  const maxExternalIds = new Map<string, string>();
  if (unique.length > 0) {
    try {
      const rows = await db
        .select({ stationId: chargingStations.stationId, value: stationConfigurations.value })
        .from(stationConfigurations)
        .innerJoin(chargingStations, eq(stationConfigurations.stationId, chargingStations.id))
        .where(
          and(
            inArray(chargingStations.stationId, unique),
            eq(stationConfigurations.variable, MAX_EXTERNAL_CONSTRAINTS_ID_VARIABLE),
            eq(stationConfigurations.attributeType, 'Actual'),
          ),
        );
      for (const row of rows) {
        if (row.value != null) maxExternalIds.set(row.stationId, row.value);
      }
    } catch (err: unknown) {
      // fail-open: clear by the default id; a station with a higher
      // MaxExternalConstraintsId answers Unknown and keeps its limit until
      // the next clear.
      log.warn({ err }, 'Reading MaxExternalConstraintsId failed, clearing by the default id');
    }
  }
  // The defaults go too, by the id of each EVSE of a unit or of a station on EVSE defaults.
  const unitEvses = new Map<string, number[]>();
  if (unique.length > 0) {
    try {
      const rows = await db
        .select({ stationId: chargingStations.stationId, evseNumber: evses.evseId })
        .from(evses)
        .innerJoin(chargingStations, eq(evses.stationId, chargingStations.id))
        .where(
          and(
            inArray(chargingStations.stationId, unique),
            or(isNotNull(evses.unitId), like(chargingStations.loadLimitMethod, 'evse_defaults%')),
          ),
        );
      for (const row of rows) {
        unitEvses.set(row.stationId, [...(unitEvses.get(row.stationId) ?? []), row.evseNumber]);
      }
    } catch (err: unknown) {
      // fail-open: a default left at a station only lowers what its EVSE may draw.
      log.warn({ err }, 'Reading the unit EVSEs failed, their default limits are not cleared');
    }
  }
  // Both limits go: the load management profile and the credit profile
  // (security case 334; a station that holds no credit profile answers
  // Unknown for it).
  const results = await Promise.all(
    unique.flatMap((stationId) => {
      const profileId = loadManagementProfileId(maxExternalIds.get(stationId));
      const defaultIds = (unitEvses.get(stationId) ?? [])
        .map((evseNumber) => loadManagementDefaultProfileId(profileId, evseNumber))
        .filter((id): id is number => id != null);
      return [profileId, loadManagementCreditProfileId(profileId), ...defaultIds].map(
        async (chargingProfileId) => {
          try {
            const payload = { chargingProfileId };
            await publishOcppCommand(pubsub, {
              stationId,
              action: 'ClearChargingProfile',
              payload,
              replaceKey: limitReplaceKey(payload),
            });
            return true;
          } catch (err: unknown) {
            log.error(
              { err, stationId, chargingProfileId },
              'Failed to dispatch ClearChargingProfile',
            );
            return false;
          }
        },
      );
    }),
  );
  return results.every(Boolean);
}

async function broadcastLoadUpdate(pubsub: PubSubClient, siteId: string): Promise<void> {
  try {
    const event = JSON.stringify({
      eventType: 'load.updated',
      siteId,
      stationId: null,
      sessionId: null,
    });
    await pubsub.publish('csms_events', event);
  } catch (err) {
    logger.warn(
      { err, siteId },
      'Load update event publish failed, the dashboard refreshes on its next poll',
    );
  }
}

/**
 * The credit profile of one station for a send (security case 334): its limit
 * (`allocatedKw`) goes as the credit profile until `validTo`, and `baseKw` as
 * the load management profile, the limit once the credit profile ends.
 */
export interface CreditLimit {
  /** The limit without readings (stack level 1). */
  baseKw: number;
  /** The stack level 1 limit the station holds; absent: its last limit. */
  previousBaseKw?: number;
  /** End of the credit profile. */
  validTo: Date;
  /** The most the credit profile may be sent at (a retry never raises the one held). */
  maxCreditKw?: number;
}

/** One SetChargingProfile of a send: a station limit, or its credit profile (`validTo`). */
interface LimitCommand {
  allocation: AllocationResult;
  kw: number;
  /**
   * What the station enforces once it applies the profile, kW: `kw`, or for a
   * limit split per phase its busiest phase times three (`stationProfileWatts`).
   * The send orders and records it, so it compares with what the station may hold.
   */
  enforcedKw: number;
  /** The limit this profile replaces at the station; absent: none known. */
  previousKw?: number;
  validTo?: Date;
}

/**
 * The profiles of a send. A station without a credit limit gets its limit as
 * the load management profile. One with a credit limit gets the credit
 * profile (its limit, compared with the limit it holds now) and the load
 * management profile at `baseKw` (compared with the stack level 1 limit it
 * holds, which applies only after the credit profile ends). `creditOnly`
 * sends the credit profiles only (a refresh of their end).
 */
export function limitCommands(
  allocations: readonly AllocationResult[],
  previousKw: ReadonlyMap<string, number>,
  credit: ReadonlyMap<string, CreditLimit> = new Map(),
  creditOnly = false,
): LimitCommand[] {
  const commands: LimitCommand[] = [];
  const enforced = (allocation: AllocationResult, kw: number): number =>
    stationProfileWatts(kw, allocation.phaseWeights) / 1000;
  for (const allocation of allocations) {
    const before = previousKw.get(allocation.stationDbId);
    const limit = credit.get(allocation.stationDbId);
    const held = before != null ? { previousKw: before } : {};
    const kw = allocation.allocatedKw;
    if (limit == null) {
      if (!creditOnly)
        commands.push({ allocation, kw, enforcedKw: enforced(allocation, kw), ...held });
      continue;
    }
    const creditKw = limit.maxCreditKw == null ? kw : Math.min(kw, limit.maxCreditKw);
    commands.push({
      allocation,
      kw: creditKw,
      enforcedKw: enforced(allocation, creditKw),
      validTo: limit.validTo,
      ...held,
    });
    if (creditOnly) continue;
    const baseBefore = limit.previousBaseKw ?? before;
    commands.push({
      allocation,
      kw: limit.baseKw,
      enforcedKw: enforced(allocation, limit.baseKw),
      ...(baseBefore != null ? { previousKw: baseBefore } : {}),
    });
  }
  return commands;
}

/**
 * How long a send waits for the stations to answer its cuts before it sends
 * its raises, from the moment the OCPP server sends each cut to its station
 * (its sent marker). A raise published right after a cut can reach its station
 * first (the cut waits behind another CALL of its station, or a slower
 * link), so for that moment the stations together hold more than the
 * capacity. Past this wait the raises are held for the next cycle.
 */
export const LOAD_MANAGEMENT_CUT_CONFIRM_MS = 5_000;

/**
 * The longest a cut waits for its sent marker from its publish: a backstop for
 * a lost marker or an OCPP server of an earlier release only (issue 76, L2).
 * Queue time behind the station's other CALLs never counts toward the reply
 * wait, which starts at the marker: a limit is never dropped from the queue
 * while its station keeps answering, and a station that stops answering ends
 * every queued limit with its CALL's 30 s response timeout. Past this wait the
 * cut counts as unconfirmed: its record counts at the higher of sent and held
 * (I3), its late answer settles it, and the raises wait for a later cycle.
 */
export const LOAD_MANAGEMENT_CUT_SENT_WAIT_MS = 120_000;

/** The longest a cycle waits for a cut: the marker backstop plus the reply wait (I6). */
export const LOAD_MANAGEMENT_CUT_MAX_WAIT_MS =
  LOAD_MANAGEMENT_CUT_SENT_WAIT_MS + LOAD_MANAGEMENT_CUT_CONFIRM_MS;

class CutNotPublished extends Error {}

/**
 * Publishes one cut and waits for its station's answer. `published` settles
 * once the publish is done; `confirmed` once the station accepted it (true),
 * or refused it, did not answer in time or the publish failed (false). When
 * replies cannot be received (no pub/sub subscription) the cut is still
 * published, and counts as unconfirmed.
 */
/** How an awaited cut ended: accepted, replaced by a newer limit before it was sent (L1), or not. */
type CutOutcome = 'accepted' | 'replaced' | 'unconfirmed';

function publishConfirmedCut(
  pubsub: PubSubClient,
  command: PreparedLimitCommand,
  log: ServiceLogger,
): { published: Promise<boolean>; confirmed: Promise<CutOutcome> } {
  let markPublished: (sent: boolean) => void = () => undefined;
  const published = new Promise<boolean>((resolve) => {
    markPublished = resolve;
  });
  const state = { sendStarted: false };
  const confirmed = (async (): Promise<CutOutcome> => {
    try {
      const reply = await awaitPubSubReply<{
        commandId: string;
        response?: Record<string, unknown>;
        error?: string;
        replaced?: boolean;
      }>(pubsub, {
        replyChannel: OCPP_COMMAND_RESULTS_CHANNEL,
        commandId: command.commandId,
        timeoutMs: LOAD_MANAGEMENT_CUT_MAX_WAIT_MS,
        sentWithinMs: LOAD_MANAGEMENT_CUT_SENT_WAIT_MS,
        replyAfterSentMs: LOAD_MANAGEMENT_CUT_CONFIRM_MS,
        send: async () => {
          state.sendStarted = true;
          const sent = await publishPreparedCommand(pubsub, command, log, true);
          markPublished(sent);
          // A cut that was not published gets no answer: stop waiting at once.
          if (!sent) throw new CutNotPublished();
        },
      });
      if (reply == null) {
        log.warn(
          { stationId: command.stationId, commandId: command.commandId },
          'Load management limit cut not answered in time, raises held back',
        );
        return 'unconfirmed';
      }
      // An answer can arrive before the publish call returns: it proves the publish.
      markPublished(true);
      if (reply.replaced === true) return 'replaced';
      return reply.error == null && reply.response?.['status'] === 'Accepted'
        ? 'accepted'
        : 'unconfirmed';
    } catch (err: unknown) {
      if (err instanceof CutNotPublished) return 'unconfirmed';
      if (!state.sendStarted) {
        log.warn(
          { err, stationId: command.stationId },
          'Load management limit cut replies cannot be received, the cut is sent unconfirmed',
        );
        markPublished(await publishPreparedCommand(pubsub, command, log));
        return 'unconfirmed';
      }
      log.error(
        { err, stationId: command.stationId },
        'Load management limit cut reply not read, raises held back',
      );
      return 'unconfirmed';
    } finally {
      markPublished(false);
    }
  })();
  return { published, confirmed };
}

async function dispatchEvseLimitRelease(
  pubsub: PubSubClient,
  release: EvseLimitRelease,
  log: ServiceLogger,
): Promise<boolean> {
  try {
    // Not queued: a late clear could remove a TxProfile sent after it.
    const payload = {
      chargingProfileId: chargingNeedsProfileId(release.stationId, release.transactionId),
    };
    await publishOcppCommand(pubsub, {
      stationId: release.stationId,
      action: 'ClearChargingProfile',
      payload,
      noQueue: true,
      replaceKey: limitReplaceKey(payload),
      ...(release.commandId != null ? { commandId: release.commandId } : {}),
    });
    return true;
  } catch (err: unknown) {
    log.error({ err, stationId: release.stationId }, 'Failed to clear the EVSE limit');
    return false;
  }
}

async function dispatchEvseDefaultRelease(
  pubsub: PubSubClient,
  release: EvseDefaultRelease,
  log: ServiceLogger,
): Promise<boolean> {
  try {
    // Not queued: a late clear could remove a default sent after it.
    const payload = { chargingProfileId: release.chargingProfileId };
    await publishOcppCommand(pubsub, {
      stationId: release.stationId,
      action: 'ClearChargingProfile',
      payload,
      commandId: release.commandId,
      noQueue: true,
      replaceKey: limitReplaceKey(payload),
    });
    return true;
  } catch (err: unknown) {
    log.error(
      { err, stationId: release.stationId, evseId: release.evseNumber },
      'Failed to clear the EVSE default limit',
    );
    return false;
  }
}

export interface AllocationSendOptions {
  /** Stations counted at a reservation (`AllocationSend.reservedStations`). */
  reserved?: ReadonlySet<string>;
  credit?: ReadonlyMap<string, CreditLimit>;
  /** Each station's credit profile ids to clear (`creditClearProfileIds`). */
  creditClears?: readonly { stationId: string; stationDbId: string; profileIds: number[] }[];
  /** Each EVSE defaults station's retired station limit and credit ids to clear. */
  limitClears?: readonly { stationId: string; stationDbId: string; profileIds: number[] }[];
  /** Each station's retired TxProfile ids to clear. */
  txProfileClears?: readonly { stationId: string; stationDbId: string; profileIds: number[] }[];
  creditOnly?: boolean;
  evse?: readonly EvseLimitCommand[];
  evseReleases?: readonly EvseLimitRelease[];
  evseDefaults?: readonly EvseDefaultCommand[];
  defaultReleases?: readonly EvseDefaultRelease[];
}

/**
 * Builds the SetChargingProfile commands of a send, each with its command id,
 * in the groups `dispatchAllocationSend` publishes them in, so the cycle can
 * log every limit before any goes out.
 */
export function prepareAllocationSend(
  allocations: readonly AllocationResult[],
  now: Date,
  rates: ReadonlyMap<string, StationRate> = new Map(),
  previousKw: ReadonlyMap<string, number> = new Map(),
  options: AllocationSendOptions = {},
): AllocationSend {
  const station = (command: LimitCommand): PreparedLimitCommand => {
    const rate = rates.get(command.allocation.stationDbId);
    return {
      stationId: command.allocation.stationId,
      stationDbId: command.allocation.stationDbId,
      commandId: randomUUID(),
      payload: buildLoadManagementProfile(
        stationProfileWatts(command.kw, command.allocation.phaseWeights),
        now,
        rate,
        command.validTo,
      ),
      kw: command.kw,
      enforcedKw: command.enforcedKw,
      source: { scope: 'station', command, rate },
    };
  };
  const evse = (command: EvseLimitCommand): PreparedLimitCommand => ({
    stationId: command.stationId,
    stationDbId: command.stationDbId,
    commandId: randomUUID(),
    payload: buildEvseLimitProfile(command.stationId, command.limit, command.rateUnit, now),
    kw: command.limit.limitKw,
    enforcedKw: command.limit.limitKw,
    source: { scope: 'evse', command },
  });
  const evseDefault = (command: EvseDefaultCommand): PreparedLimitCommand => ({
    stationId: command.stationId,
    stationDbId: command.stationDbId,
    commandId: randomUUID(),
    payload: buildEvseDefaultProfile(command.profileId, command.value, now),
    kw: command.value.limitKw,
    enforcedKw: command.value.limitKw,
    source: { scope: 'evseDefault', command },
  });
  const ordered = cutsBeforeRaises(
    limitCommands(allocations, previousKw, options.credit, options.creditOnly === true),
    (c) => c.enforcedKw,
  );
  const evseOrder = cutsBeforeRaises(options.evse ?? [], (c) => c.limit.limitKw);
  const defaultOrder = cutsBeforeRaises(options.evseDefaults ?? [], (c) => c.value.limitKw);
  return {
    stationCuts: ordered.cuts.map(station),
    evseCuts: [...evseOrder.cuts.map(evse), ...defaultOrder.cuts.map(evseDefault)],
    evseRaises: [...evseOrder.raises.map(evse), ...defaultOrder.raises.map(evseDefault)],
    stationRaises: ordered.raises.map(station),
    releases: (options.evseReleases ?? []).map((r) => ({
      ...r,
      commandId: r.commandId ?? randomUUID(),
    })),
    defaultReleases: [...(options.defaultReleases ?? [])],
    creditClears: (options.creditClears ?? []).flatMap((c) =>
      c.profileIds.map((chargingProfileId) => ({
        stationId: c.stationId,
        stationDbId: c.stationDbId,
        commandId: randomUUID(),
        chargingProfileId,
      })),
    ),
    limitClears: (options.limitClears ?? []).flatMap((c) =>
      c.profileIds.map((chargingProfileId) => ({
        stationId: c.stationId,
        stationDbId: c.stationDbId,
        commandId: randomUUID(),
        chargingProfileId,
      })),
    ),
    txProfileClears: (options.txProfileClears ?? []).flatMap((c) =>
      c.profileIds.map((chargingProfileId) => ({
        stationId: c.stationId,
        stationDbId: c.stationDbId,
        commandId: randomUUID(),
        chargingProfileId,
      })),
    ),
    reservedStations: [...(options.reserved ?? [])],
  };
}

/** The clears of a send grouped per station: a credit resolves only once all of them answered. */
function creditClearsByStation(
  clears: readonly PreparedCreditClear[],
): { stationDbId: string; commandIds: string[]; profileIds: number[] }[] {
  const byStation = new Map<string, { commandIds: string[]; profileIds: number[] }>();
  for (const c of clears) {
    const group = byStation.get(c.stationDbId) ?? { commandIds: [], profileIds: [] };
    group.commandIds.push(c.commandId);
    group.profileIds.push(c.chargingProfileId);
    byStation.set(c.stationDbId, group);
  }
  return [...byStation].map(([stationDbId, group]) => ({ stationDbId, ...group }));
}

async function dispatchCreditClear(
  pubsub: PubSubClient,
  clear: PreparedCreditClear,
  log: ServiceLogger,
): Promise<boolean> {
  try {
    // Not queued: a late clear could remove a credit profile sent after it.
    const payload = { chargingProfileId: clear.chargingProfileId };
    await publishOcppCommand(pubsub, {
      stationId: clear.stationId,
      action: 'ClearChargingProfile',
      payload,
      commandId: clear.commandId,
      noQueue: true,
      replaceKey: limitReplaceKey(payload),
    });
    return true;
  } catch (err: unknown) {
    log.error({ err, stationId: clear.stationId }, 'Failed to clear the unknown credit profile');
    return false;
  }
}

/**
 * Publishes a prepared send, then tells the dashboards. The order keeps every
 * station within its limit while the limits change: station limit cuts and
 * EVSE limit cuts, then (only after every cut a raise depends on was accepted,
 * and while this cycle still holds the site) EVSE limit raises and clears,
 * then station limit raises. The cuts a raise depends on are every cut of the
 * site that lowers a limit of a station not counted at a reservation (all of
 * them, not only those on the raise's path: a superset is never less safe).
 * Returns what it held back and which awaited cuts went unconfirmed, so the
 * caller moves their records to lost (`entriesAfterFailures`) and sends again on the next cycle.
 */
export async function dispatchAllocationSend(
  siteId: string,
  send: AllocationSend,
  log: ServiceLogger,
  hooks: AllocationSendHooks = {},
): Promise<AllocationSendOutcome> {
  const pubsub = getPubSub();
  const reserved = new Set(send.reservedStations);
  const failures: LimitSendFailure[] = [];
  const addFailure = (command: PreparedLimitCommand): void => {
    failures.push(sendFailure(command));
  };

  // Within each group the publishes run in parallel: each is an independent
  // pub/sub publish, so serializing them adds (N * publish latency) of
  // needless delay at the end of every 10s control cycle.
  const publishAll = async (
    group: readonly PreparedLimitCommand[],
  ): Promise<PreparedLimitCommand[]> => {
    const results = await Promise.all(group.map((c) => publishPreparedCommand(pubsub, c, log)));
    return group.filter((_, i) => !results[i]);
  };
  const raiseCount =
    send.stationRaises.length +
    send.evseRaises.length +
    send.releases.length +
    send.defaultReleases.length +
    send.limitClears.length;
  // With raises to follow, a cut that lowers a limit is confirmed by its
  // station first: a cut can wait behind another CALL of its station, so a
  // raise published after it could reach its own station first. A station
  // counted at a reservation, and a cut that lowers nothing, are not awaited.
  const unconfirmed: PreparedLimitCommand[] = [];
  // Cuts a newer limit replaced in the OCPP server's queue: never a failure
  // (their record belongs to the newer send, L1), but this send's raises wait.
  const replaced: PreparedLimitCommand[] = [];
  const waits: Promise<void>[] = [];
  const cutGroup = async (
    group: readonly PreparedLimitCommand[],
  ): Promise<PreparedLimitCommand[]> => {
    if (raiseCount === 0) return publishAll(group);
    const pending = group.map((c) =>
      lowersLimit(c.enforcedKw, c.source.command.previousKw) && !reserved.has(c.stationDbId)
        ? publishConfirmedCut(pubsub, c, log)
        : null,
    );
    for (const [i, wait] of pending.entries()) {
      const command = group[i];
      if (wait == null || command == null) continue;
      waits.push(
        wait.confirmed.then((outcome) => {
          if (outcome === 'unconfirmed') unconfirmed.push(command);
          if (outcome === 'replaced') replaced.push(command);
        }),
      );
    }
    const published = await Promise.all(
      group.map((c, i) => pending[i]?.published ?? publishPreparedCommand(pubsub, c, log)),
    );
    return group.filter((_, i) => !published[i]);
  };
  const clearsPublished = Promise.all(
    send.creditClears.map((c) => dispatchCreditClear(pubsub, c, log)),
  );
  const txClearsPublished = Promise.all(
    (send.txProfileClears ?? []).map((c) => dispatchCreditClear(pubsub, c, log)),
  );
  const unpublishedCuts = [
    ...(await cutGroup(send.stationCuts)),
    ...(await cutGroup(send.evseCuts)),
  ];
  await Promise.all(waits);
  for (const [i, ok] of (await clearsPublished).entries()) {
    const clear = send.creditClears[i];
    if (ok || clear == null) continue;
    failures.push({
      stationDbId: clear.stationDbId,
      commandId: clear.commandId,
      target: 'credit',
    });
  }
  for (const [i, ok] of (await txClearsPublished).entries()) {
    const clear = send.txProfileClears?.[i];
    if (ok || clear == null) continue;
    failures.push({
      stationDbId: clear.stationDbId,
      commandId: clear.commandId,
      target: 'retiredEvse',
      profileId: clear.chargingProfileId,
    });
  }
  const unpublishedIds = new Set(unpublishedCuts.map((c) => c.commandId));
  for (const c of unpublishedCuts) addFailure(c);
  for (const c of unconfirmed) if (!unpublishedIds.has(c.commandId)) addFailure(c);

  // One hold rule: a raise goes out only on top of confirmed cuts and once the
  // raise claim recorded it (the claim is fenced and checks every station again).
  let raisesGo = unpublishedCuts.length === 0 && unconfirmed.length === 0 && replaced.length === 0;
  if (raiseCount > 0 && raisesGo && hooks.beforeRaises != null) {
    raisesGo = await hooks.beforeRaises();
  }
  if (raiseCount > 0 && !raisesGo) {
    log.warn({ siteId, raiseCount }, 'Load management raises held back, not recorded');
  }

  const held: PreparedLimitCommand[] = [];
  const heldReleases: Array<EvseLimitRelease | EvseDefaultRelease> = [];
  if (raisesGo) {
    const evseUnpublished = await publishAll(send.evseRaises);
    const released = await Promise.all(
      send.releases.map((r) => dispatchEvseLimitRelease(pubsub, r, log)),
    );
    for (const [i, r] of send.releases.entries()) {
      if (released[i] === true) continue;
      heldReleases.push(r);
      // The raise claim recorded its clear on the retired EVSE record: sent again next cycle.
      if (r.stationDbId != null && r.commandId != null) {
        failures.push({
          stationDbId: r.stationDbId,
          commandId: r.commandId,
          target: 'retiredEvse',
          profileId: chargingNeedsProfileId(r.stationId, r.transactionId),
        });
      }
    }
    const defaultsReleased = await Promise.all(
      send.defaultReleases.map((r) => dispatchEvseDefaultRelease(pubsub, r, log)),
    );
    for (const [i, r] of send.defaultReleases.entries()) {
      if (defaultsReleased[i] === true) continue;
      heldReleases.push(r);
      // The raise claim retired it: an unpublished clear is sent again next cycle.
      failures.push({
        stationDbId: r.stationDbId,
        commandId: r.commandId,
        target: 'retiredDefault',
        evseNumber: r.evseNumber,
      });
    }
    // The station limit of an earlier method clears with the raises: its station then draws at its defaults.
    const limitClears = send.limitClears.filter(
      (c) => hooks.limitClearRecorded?.(c.commandId) === true,
    );
    const limitClearsPublished = await Promise.all(
      limitClears.map((c) => dispatchCreditClear(pubsub, c, log)),
    );
    for (const [i, ok] of limitClearsPublished.entries()) {
      const clear = limitClears[i];
      if (ok || clear == null) continue;
      failures.push({
        stationDbId: clear.stationDbId,
        commandId: clear.commandId,
        target: 'station',
      });
    }
    const stationUnpublished = await publishAll(send.stationRaises);
    // A publish error is ambiguous (the message may have reached the station):
    // a raise is counted at the higher of what it sent and what it held.
    for (const c of [...evseUnpublished, ...stationUnpublished]) {
      held.push(c);
      addFailure(c);
    }
  } else {
    held.push(...send.evseRaises, ...send.stationRaises);
    heldReleases.push(...send.releases, ...send.defaultReleases);
  }

  await broadcastLoadUpdate(pubsub, siteId);
  return {
    sent:
      raisesGo &&
      unpublishedCuts.length === 0 &&
      held.length === 0 &&
      heldReleases.length === 0 &&
      failures.length === 0,
    failures,
    heldCommandIds: [...unpublishedCuts, ...held].map((c) => ({
      stationDbId: c.stationDbId,
      commandId: c.commandId,
    })),
  };
}

export function allocationKey(entries: readonly AppliedAllocation[]): string {
  return JSON.stringify(
    [...entries]
      .map((a) => ({
        s: a.stationDbId,
        kw: Math.round(a.allocatedKw * 100),
        r: a.reserved === true,
        u: [...(a.rejectedUnits ?? [])].sort().join(','),
        b: a.allocatedBaseKw != null ? Math.round(a.allocatedBaseKw * 100) : null,
        w:
          a.phaseWeights != null
            ? [a.phaseWeights.L1, a.phaseWeights.L2, a.phaseWeights.L3].map((x) =>
                Math.round(x * 1000),
              )
            : null,
        e: [...(a.evses ?? [])]
          .map((e) => [
            e.transactionId,
            Math.round(e.limitKw * 100),
            e.limitA != null ? Math.round(e.limitA * 10) : null,
            e.phases,
            e.rateUnit,
            e.phaseToUse ?? null,
            e.phaseToUseRefused === true,
            e.preconditioning != null
              ? [e.preconditioning.fromMs, e.preconditioning.toMs].join('-')
              : null,
          ])
          .sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1)),
        d: [...(a.evseDefaults ?? [])]
          .map((d) => [d.evseNumber, Math.round(d.limitKw * 100), d.rateUnit] as const)
          .sort((x, y) => x[0] - y[0]),
      }))
      .sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : 0)),
  );
}

/**
 * Why each raise `runLimitSend` holds beside a lowered limit no reading proves
 * yet was not sent, by command id: it waits for a reading from the stations
 * `raiseWaitsFor` names for its station. Other held commands get no cause.
 */
export function heldRaiseNotSentCauses(
  heldRaises: ReadonlyArray<{ stationDbId: string; commandId: string }>,
  raiseWaitsFor: ReadonlyMap<string, readonly string[]> | undefined,
): Map<string, LoadAllocationNotSent> {
  const causes = new Map<string, LoadAllocationNotSent>();
  for (const raise of heldRaises) {
    const from = raiseWaitsFor?.get(raise.stationDbId) ?? [];
    if (from.length > 0) {
      causes.set(raise.commandId, { cause: 'awaiting_reading', awaitingReadingFrom: from });
    }
  }
  return causes;
}

/**
 * The send pipeline of the safety spec: the log of every limit; the first claim
 * (fenced, row lock), which records the cuts as sends after checking each cut
 * against the locked state; the cuts go out and the ones that lower a limit
 * are awaited; the second claim records the raises right before they go out;
 * the failures move their records to lost, and so does everything claimed when
 * nothing goes out (`recordNothingSent`). Returns whether the first claim
 * wrote and what the send did.
 */
export async function runLimitSend(input: {
  siteId: string;
  applied: readonly AppliedAllocation[];
  send: AllocationSend;
  nowMs: number;
  appliedAt?: Date;
  header: LoadAllocationHeader;
  logEntries: readonly LoadAllocationEntryInput[];
  holdRaises: boolean;
  /** Stations whose raises wait this cycle (`raisesHeldBesideUnfollowed`): held, sent again next cycle. */
  raiseHeld?: ReadonlySet<string>;
  /**
   * For each station of `raiseHeld`, the OCPP ids of the stations whose
   * reading its raises wait for: stored with each held raise's `not_sent`.
   */
  raiseWaitsFor?: ReadonlyMap<string, readonly string[]>;
  /** What the allocation counted each station at; the raise claim checks it again. */
  counted: ReadonlyMap<string, CountedLimit>;
  log: ServiceLogger;
  onLogFailure?: (err: unknown) => void;
  /**
   * The cycle read the records after the last send's confirmation wait, so what
   * still awaits a reply in the locked row is lost, as the cycle decided on it:
   * a station sent nothing this cycle keeps it lost, not in flight.
   */
  waitsExpired?: boolean;
}): Promise<{ claimed: boolean; outcome: AllocationSendOutcome | null }> {
  const { siteId, log, nowMs } = input;
  const raiseHeld = input.raiseHeld ?? new Set<string>();
  const heldRaises = [...input.send.evseRaises, ...input.send.stationRaises].filter((c) =>
    raiseHeld.has(c.stationDbId),
  );
  const send: AllocationSend =
    heldRaises.length === 0
      ? input.send
      : {
          ...input.send,
          evseRaises: input.send.evseRaises.filter((c) => !raiseHeld.has(c.stationDbId)),
          stationRaises: input.send.stationRaises.filter((c) => !raiseHeld.has(c.stationDbId)),
        };
  if (heldRaises.length > 0) {
    log.info(
      { siteId, stationDbIds: [...new Set(heldRaises.map((c) => c.stationDbId))] },
      'Load management raises held: a car may not follow its cut default, sent again next cycle',
    );
  }
  const cuts = [...send.stationCuts, ...send.evseCuts].map(limitSendCommand);
  const raises = [...send.evseRaises, ...send.stationRaises].map(limitSendCommand);
  const evseReleaseClears = new Map(
    send.releases
      .filter((r) => r.stationDbId != null && r.commandId != null)
      .map((r) => [`${r.stationDbId ?? ''}:${r.transactionId}`, r.commandId ?? ''] as const),
  );
  const releaseKeys = new Set([
    ...send.releases
      .filter((r) => r.stationDbId != null)
      .map((r) => `${r.stationDbId ?? ''}:${r.transactionId}`),
    ...send.defaultReleases
      .filter((r) => r.retired !== true)
      .map((r) => defaultReleaseKey(r.stationDbId, r.evseNumber)),
  ]);
  const defaultClears = new Map(
    send.defaultReleases.map((r) => [
      defaultReleaseKey(r.stationDbId, r.evseNumber),
      { commandId: r.commandId, chargingProfileId: r.chargingProfileId },
    ]),
  );
  let recordedClears = new Set<string>();
  let recordedLimitClears = new Set<string>();
  let claimed: boolean;
  try {
    claimed = await claimAndLogAllocations({
      siteId,
      applied: input.applied,
      mergeLocked: (locked) => {
        const withCredit = entriesWithCreditClears(
          entriesForCuts(
            input.applied,
            input.waitsExpired === true
              ? expireWaits(parseAppliedAllocations(locked) ?? [], nowMs)
              : locked,
            cuts,
            releaseKeys,
            nowMs,
          ),
          creditClearsByStation(send.creditClears),
          nowMs,
        );
        const withTx = entriesWithTxProfileClears(
          withCredit.entries,
          send.txProfileClears ?? [],
          nowMs,
        );
        recordedClears = new Set([...withCredit.recorded, ...withTx.recorded]);
        return withTx.entries;
      },
      // A send with raises is complete only once the raise claim records them:
      // until then the next cycle (any worker) sends again.
      ...(input.appliedAt != null ? { appliedAt: raises.length > 0 ? null : input.appliedAt } : {}),
      ...(input.onLogFailure != null ? { onLogFailure: input.onLogFailure } : {}),
      header: input.header,
      entries: input.logEntries,
    });
  } catch (err: unknown) {
    if (!(err instanceof SendClassificationChanged)) {
      // A failed commit may have stored the claim.
      await recordNothingSent(siteId, send, log);
      throw err;
    }
    log.info(
      { siteId, stationDbId: err.stationDbId },
      'Load management send ordered again next cycle: a station reply changed a cut into a raise',
    );
    return { claimed: false, outcome: null };
  }
  if (!claimed) return { claimed: false, outcome: null };
  // A cycle that lost its site lock after the claim, or whose site was turned
  // off, sends nothing.
  let holds = false;
  try {
    holds = await loadManagementFenceHolds(client, siteId);
  } finally {
    if (!holds) {
      await recordNothingSent(siteId, send, log);
      await recordEntriesNotSent(siteId, input.logEntries, log);
    }
  }
  if (!holds) return { claimed: true, outcome: null };
  const dispatched = await dispatchAllocationSend(
    siteId,
    {
      ...send,
      creditClears: send.creditClears.filter((c) => recordedClears.has(c.commandId)),
      txProfileClears: (send.txProfileClears ?? []).filter((c) => recordedClears.has(c.commandId)),
    },
    log,
    {
      limitClearRecorded: (commandId) => recordedLimitClears.has(commandId),
      beforeRaises: async () => {
        // Energy assets were not read and are not known: no raise is recorded.
        if (input.holdRaises) return false;
        try {
          return await writeLoadManagementRecords(
            client,
            siteId,
            (locked) => {
              // A clear of the station limit of an earlier method is recorded in the raise claim, as a raise.
              const withLimits = entriesWithLimitClears(
                entriesForRaises(
                  locked,
                  raises,
                  releaseKeys,
                  nowMs,
                  input.counted,
                  defaultClears,
                  evseReleaseClears,
                ),
                creditClearsByStation(send.limitClears),
                nowMs,
              );
              recordedLimitClears = withLimits.recorded;
              return withLimits.entries;
            },
            input.appliedAt != null ? { appliedAt: input.appliedAt } : {},
          );
        } catch (err: unknown) {
          if (err instanceof RaiseBasisChanged) {
            log.info(
              { siteId, stationDbId: err.stationDbId, reason: err.reason },
              'Load management raises held back: a station changed since the allocation, ordered again next cycle',
            );
            return false;
          }
          log.warn({ err, siteId }, 'Load management raises not recorded, held back');
          return false;
        }
      },
    },
  ).catch(async (err: unknown) => {
    // Some limits may have gone out: lost still takes an answer that comes later.
    await recordNothingSent(siteId, send, log);
    throw err;
  });
  const outcome: AllocationSendOutcome =
    heldRaises.length === 0
      ? dispatched
      : {
          ...dispatched,
          sent: false,
          heldCommandIds: [
            ...dispatched.heldCommandIds,
            ...heldRaises.map((c) => ({ stationDbId: c.stationDbId, commandId: c.commandId })),
          ],
        };
  if (!outcome.sent) {
    try {
      await writeLoadManagementRecords(
        client,
        siteId,
        (locked) =>
          entriesAfterFailures(
            locked,
            outcome.failures,
            new Set(
              input.send.stationRaises
                .filter((c) => outcome.heldCommandIds.some((h) => h.commandId === c.commandId))
                .map((c) => c.stationDbId),
            ),
            nowMs,
          ),
        { nullAppliedAt: true },
      );
    } catch (err: unknown) {
      log.warn(
        { err, siteId },
        'Load management send failures not stored, the next cycle sends again',
      );
    }
    const causes = heldRaiseNotSentCauses(heldRaises, input.raiseWaitsFor);
    for (const held of outcome.heldCommandIds) {
      try {
        await recordAllocationEntryReply(
          client,
          held.stationDbId,
          held.commandId,
          'not_sent',
          causes.get(held.commandId),
        );
      } catch (err: unknown) {
        log.warn(
          { err, siteId, stationDbId: held.stationDbId },
          'Recording a held limit on the load allocation log failed',
        );
      }
    }
  }
  return { claimed: true, outcome };
}
