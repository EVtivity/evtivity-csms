// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { AppError, createLogger } from '@evtivity/lib';
import { isOcpp21 } from '@evtivity/lib/ocpp-version';
import { isLoopbackPortalUrl } from '@evtivity/lib/portal-url';
import {
  chargingStations,
  db,
  getWebPaymentSettings,
  isOperatorStation,
  sites,
  stationWebPaymentConfigs,
} from '@evtivity/database';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import type { ListSortParams } from '../lib/list-sort.js';
import { portalUrl } from '../lib/portal-url.js';
import { siteWebPaymentListSort } from '../lib/sorts/site-web-payment-list-sort.js';
import {
  STORED_SUPPORT_MAX_AGE_MS,
  changeFailureReason,
  disableWebPayments,
  enableWebPayments,
  stationHasDynamicQr,
  storedSupportOf,
  type WebPaymentConfigView,
  type StoredSupport,
} from './web-payment.service.js';
import {
  announceChange,
  finishChange,
  interruptQueued,
  queueBatch,
  readChanges,
  renewQueued,
  startQueued,
  type ChangeClaim,
  type StationChange,
  type WebPaymentChangeAction,
  type WebPaymentChangeReason,
  type WebPaymentChangeView,
} from './web-payment-change.service.js';

// Dynamic QR codes of a site: the status of its stations and batch changes.
// The batch runs in the API process that took the request, like the
// configuration template pushes; every station goes through
// web-payment.service.ts under its own claim.

const logger = createLogger('site-web-payments');

/** Stations changed at the same time in this process, over all batches. */
export const BATCH_CONCURRENCY = 10;
/** How often the claims of waiting stations are renewed, well inside their 90 s lease. */
const RENEW_INTERVAL_MS = 30_000;

export const SITE_WEB_PAYMENT_STATUSES = ['on', 'off', 'not_supported', 'unknown'] as const;
export type SiteWebPaymentStatus = (typeof SITE_WEB_PAYMENT_STATUSES)[number];
export type EnableBlocker = 'already_on' | 'busy' | 'ocpp_version' | 'not_supported' | 'offline';

export interface SiteWebPaymentStation {
  id: string;
  stationId: string;
  isOnline: boolean;
  status: SiteWebPaymentStatus;
  /** Why the status is not_supported or unknown, else null. */
  statusReason: 'ocpp_version' | 'not_available' | 'not_supported' | 'not_checked' | null;
  /** When dynamic QR codes were turned on, ISO 8601; a rotated secret keeps it. */
  enabledAt: string | null;
  /**
   * On in the CSMS, but the station may not show codes that work: an Enable or
   * Rotate ended without a clear answer, or the station itself reported since
   * that it is off. Null when off.
   */
  warning: 'unconfirmed' | 'reported_off' | null;
  /** Why the station cannot be enabled now, null when it can. */
  enableBlocker: EnableBlocker | null;
  canDisable: boolean;
  lastChange: WebPaymentChangeView | null;
}

export interface SiteWebPaymentBatch {
  id: string;
  action: WebPaymentChangeAction;
  running: boolean;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  /** The failed stations that can be tried again. */
  retryStationIds: string[];
}

export interface SiteWebPaymentsView {
  data: SiteWebPaymentStation[];
  /** The stations the filters match. */
  total: number;
  /** The stations of the whole site, whatever the filters, a batch can enable, and those it can disable. */
  enableStationIds: string[];
  disableStationIds: string[];
  latestBatch: SiteWebPaymentBatch | null;
  defaults: WebPaymentConfigView['defaults'];
  portalUrlLoopback: boolean;
}

interface StationRow {
  id: string;
  stationId: string;
  ocppProtocol: string | null;
  isOnline: boolean;
  enabledAt: Date | null;
  /** When the CSMS last stored a configuration the station accepted. */
  configuredAt: Date | null;
}

/** The status of one station from what the CSMS stored; the one place that decides it. */
export function describeStation(
  row: StationRow,
  support: StoredSupport | undefined,
  change: StationChange | undefined,
  nowMs: number,
): SiteWebPaymentStation {
  const { status, statusReason } = statusOf(row, support, change, nowMs);
  const busy = change?.status === 'queued' || change?.status === 'running';
  let enableBlocker: EnableBlocker | null = null;
  if (busy) enableBlocker = 'busy';
  else if (status === 'on') enableBlocker = 'already_on';
  else if (statusReason === 'ocpp_version') enableBlocker = 'ocpp_version';
  else if (status === 'not_supported') enableBlocker = 'not_supported';
  else if (!row.isOnline || !isOcpp21(row.ocppProtocol)) enableBlocker = 'offline';
  return {
    id: row.id,
    stationId: row.stationId,
    isOnline: row.isOnline,
    status,
    statusReason,
    enabledAt: row.enabledAt?.toISOString() ?? null,
    warning: warningOf(row, support, change),
    enableBlocker,
    canDisable: status === 'on' && !busy,
    lastChange:
      change == null
        ? null
        : { action: change.action, status: change.status, reason: change.reason, at: change.at },
  };
}

function warningOf(
  row: StationRow,
  support: StoredSupport | undefined,
  change: StationChange | undefined,
): SiteWebPaymentStation['warning'] {
  if (row.enabledAt == null) return null;
  if (change?.unconfirmed === true) return 'unconfirmed';
  return support?.view.stationEnabled === false &&
    support.enabledReportedAt != null &&
    row.configuredAt != null &&
    support.enabledReportedAt > row.configuredAt
    ? 'reported_off'
    : null;
}

function statusOf(
  row: StationRow,
  support: StoredSupport | undefined,
  change: StationChange | undefined,
  nowMs: number,
): Pick<SiteWebPaymentStation, 'status' | 'statusReason'> {
  if (row.enabledAt != null) return { status: 'on', statusReason: null };
  if (row.ocppProtocol != null && !isOcpp21(row.ocppProtocol)) {
    return { status: 'not_supported', statusReason: 'ocpp_version' };
  }
  if (support?.view.status === 'not_supported') {
    return { status: 'not_supported', statusReason: 'not_available' };
  }
  // The station itself said it has no dynamic QR codes when a change was tried.
  // It counts as long as a stored report would, and until it reports them.
  const refusedAt = change?.notSupportedAt?.getTime();
  const reportedAt = support?.view.checkedAt;
  if (
    refusedAt != null &&
    nowMs - refusedAt < STORED_SUPPORT_MAX_AGE_MS &&
    (reportedAt == null || Date.parse(reportedAt) < refusedAt)
  ) {
    return { status: 'not_supported', statusReason: 'not_supported' };
  }
  return support == null
    ? { status: 'unknown', statusReason: 'not_checked' }
    : { status: 'off', statusReason: null };
}

/** The site's stations (or the named ones of it) with their status, in three queries. */
async function describeSite(
  siteId: string,
  { stationDbIds, ...sort }: ListSortParams & { stationDbIds?: string[] } = {},
): Promise<{ stations: SiteWebPaymentStation[]; changes: Map<string, StationChange> }> {
  const rows = await db
    .select({
      id: chargingStations.id,
      stationId: chargingStations.stationId,
      ocppProtocol: chargingStations.ocppProtocol,
      isOnline: chargingStations.isOnline,
      enabledAt: stationWebPaymentConfigs.createdAt,
      configuredAt: stationWebPaymentConfigs.updatedAt,
    })
    .from(chargingStations)
    .leftJoin(stationWebPaymentConfigs, eq(stationWebPaymentConfigs.stationId, chargingStations.id))
    .where(
      and(
        eq(chargingStations.siteId, siteId),
        isOperatorStation(),
        stationDbIds == null ? undefined : inArray(chargingStations.id, stationDbIds),
      ),
    )
    .orderBy(...siteWebPaymentListSort.orderBy(sort));
  const ids = rows.map((r) => r.id);
  const now = Date.now();
  const [support, changes] = await Promise.all([storedSupportOf(ids, now), readChanges(ids)]);
  return {
    stations: rows.map((r) => describeStation(r, support.get(r.id), changes.get(r.id), now)),
    changes,
  };
}

function latestBatch(
  siteId: string,
  stations: SiteWebPaymentStation[],
  changes: Map<string, StationChange>,
): SiteWebPaymentBatch | null {
  let newest: StationChange | null = null;
  for (const change of changes.values()) {
    // A station that moved here since brings no batch of its old site along.
    if (change.batchId == null || change.batchSiteId !== siteId) continue;
    if (newest == null || change.requestedAt > newest.requestedAt) newest = change;
  }
  if (newest == null) return null;
  const members = stations.filter((s) => changes.get(s.id)?.batchId === newest.batchId);
  const count = (...statuses: string[]): number =>
    members.filter((s) => statuses.includes(s.lastChange?.status ?? '')).length;
  return {
    id: newest.batchId ?? '',
    action: newest.action,
    running: count('queued', 'running') > 0,
    total: members.length,
    done: count('done'),
    failed: count('failed'),
    skipped: count('skipped'),
    retryStationIds: members
      .filter(
        (s) =>
          s.lastChange?.status === 'failed' &&
          (newest.action === 'enable' ? s.enableBlocker == null : s.canDisable),
      )
      .map((s) => s.id),
  };
}

export interface SiteWebPaymentsQuery extends ListSortParams {
  page: number;
  limit: number;
  search?: string | undefined;
  status?: SiteWebPaymentStatus | undefined;
  isOnline?: 'true' | 'false' | undefined;
}

/**
 * The stations the list shows. In memory: the status exists only after
 * `describeStation`, and the batch counts need every station of the site anyway.
 */
export function filterStations(
  stations: SiteWebPaymentStation[],
  { search, status, isOnline }: Pick<SiteWebPaymentsQuery, 'search' | 'status' | 'isOnline'>,
): SiteWebPaymentStation[] {
  const term = search?.trim().toLowerCase() ?? '';
  return stations.filter(
    (s) =>
      (s.stationId.toLowerCase().includes(term) || s.id.toLowerCase().includes(term)) &&
      (status == null || s.status === status) &&
      (isOnline == null || s.isOnline === (isOnline === 'true')),
  );
}

/** The dynamic QR status of a site's stations. Reads the database only, never a station. */
export async function getSiteWebPayments(
  siteId: string,
  query: SiteWebPaymentsQuery,
): Promise<SiteWebPaymentsView> {
  const [{ stations, changes }, settings, resolvedPortalUrl] = await Promise.all([
    describeSite(siteId, {
      sort: query.sort,
      order: query.order,
      valueOrder: query.valueOrder,
    }),
    getWebPaymentSettings(),
    portalUrl(),
  ]);
  if (stations.length === 0) {
    const [site] = await db.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId));
    if (site == null) throw new AppError('Site not found', 404, 'SITE_NOT_FOUND');
  }
  const matching = filterStations(stations, query);
  const offset = (query.page - 1) * query.limit;
  return {
    data: matching.slice(offset, offset + query.limit),
    total: matching.length,
    enableStationIds: stations.filter((s) => s.enableBlocker == null).map((s) => s.id),
    disableStationIds: stations.filter((s) => s.canDisable).map((s) => s.id),
    latestBatch: latestBatch(siteId, stations, changes),
    defaults: {
      validitySeconds: settings.qrValiditySeconds,
      totpLength: settings.qrLength,
      qrCodeQuality: settings.qrCodeQuality,
    },
    portalUrlLoopback: isLoopbackPortalUrl(resolvedPortalUrl),
  };
}

export interface BatchReply {
  batchId: string;
  queued: number;
  /** Stations the batch does not change, each with the reason. */
  skipped: { stationId: string; reason: WebPaymentChangeReason | 'busy' }[];
}

interface Batch {
  id: string;
  siteId: string;
  action: WebPaymentChangeAction;
  actor: AuditActorInfo;
  /** Stations not started yet; the renewal of their claims stops with the last one. */
  waiting: string[];
  renewal: ReturnType<typeof setInterval>;
}

// The batches with waiting stations, taken in turn: one station of the first
// batch, which then goes to the end. A site of silent stations never holds up a
// single click at another site for longer than one station takes.
const batches: Batch[] = [];
const active = new Set<Promise<void>>();
let stopping = false;

/**
 * Starts a batch and returns at once. Every station must be of the site, else
 * nothing starts (404). A station that is already on, offline, not supported or
 * held by another change is skipped.
 */
export async function startSiteBatch(
  siteId: string,
  action: WebPaymentChangeAction,
  stationDbIds: string[],
  actor: AuditActorInfo,
): Promise<BatchReply> {
  const wanted = [...new Set(stationDbIds)];
  const { stations } = await describeSite(siteId, { stationDbIds: wanted });
  if (stations.length !== wanted.length) {
    throw new AppError('Station not found', 404, 'STATION_NOT_FOUND');
  }
  const batchId = randomUUID();
  const entries = stations.map((s) => ({ stationDbId: s.id, skip: skipReason(s, action) }));
  const idle = entries.filter((e) => e.skip !== 'busy') as {
    stationDbId: string;
    skip: WebPaymentChangeReason | null;
  }[];
  const recorded = await queueBatch(batchId, siteId, action, idle);
  const queued = idle.filter((e) => e.skip == null && recorded.has(e.stationDbId));
  const skipped = entries.flatMap(({ stationDbId, skip }) => {
    if (skip == null && recorded.has(stationDbId)) return [];
    // Not recorded: another change claimed the station in between.
    return [{ stationId: stationDbId, reason: skip ?? ('busy' as const) }];
  });

  if (queued.length > 0) {
    const batch: Batch = {
      id: batchId,
      siteId,
      action,
      actor,
      waiting: queued.map((e) => e.stationDbId),
      renewal: setInterval(() => {
        renewQueued(batchId).catch((err: unknown) => {
          logger.warn({ err, batchId }, 'Renewing the waiting stations of a batch failed');
        });
      }, RENEW_INTERVAL_MS),
    };
    batch.renewal.unref();
    batches.push(batch);
    startNext();
  }
  announceChange(siteId, null);
  return { batchId, queued: queued.length, skipped };
}

function skipReason(
  station: SiteWebPaymentStation,
  action: WebPaymentChangeAction,
): WebPaymentChangeReason | 'busy' | null {
  if (action === 'enable') return station.enableBlocker;
  if (station.canDisable) return null;
  return station.enableBlocker === 'busy' ? 'busy' : 'already_off';
}

function startNext(): void {
  while (!stopping && active.size < BATCH_CONCURRENCY) {
    const batch = batches.shift();
    if (batch == null) return;
    const stationDbId = batch.waiting.shift();
    if (batch.waiting.length > 0) batches.push(batch);
    else clearInterval(batch.renewal);
    if (stationDbId == null) continue;
    const change = changeStation(batch, stationDbId).finally(() => {
      active.delete(change);
      startNext();
    });
    active.add(change);
  }
}

/**
 * Shutdown: starts no further station, records the waiting ones as interrupted
 * and waits for the running ones to store their result. The caller bounds the
 * wait and closes pub/sub and the database after it.
 */
export async function stopSiteBatches(): Promise<void> {
  stopping = true;
  const open = batches.splice(0);
  for (const batch of open) clearInterval(batch.renewal);
  await interruptQueued(open.map((b) => b.id)).catch((err: unknown) => {
    logger.warn({ err }, 'Waiting stations not marked, they read as interrupted later');
  });
  await Promise.all(active);
}

/** Changes one station of a batch and stores its result. Never throws. */
async function changeStation(batch: Batch, stationDbId: string): Promise<void> {
  let claim: ChangeClaim | null = null;
  try {
    claim = await startQueued(stationDbId, batch.id);
    if (claim == null) return;
    const skip = await skipAtItsTurn(batch, stationDbId);
    if (skip != null) {
      await finishChange(claim, 'skipped', skip);
      return;
    }
    const ctx = { actor: batch.actor, log: logger };
    if (batch.action === 'enable') await enableWebPayments(stationDbId, {}, ctx, claim);
    else await disableWebPayments(stationDbId, ctx, claim);
    await finishChange(claim, 'done', null);
  } catch (err: unknown) {
    logger.warn(
      { err, batchId: batch.id, stationId: stationDbId, action: batch.action },
      'Dynamic QR code change of a station failed',
    );
    if (claim != null) await finishChange(claim, 'failed', changeFailureReason(err));
  }
}

/** Checked again under the claim: the station may have changed while it waited. */
async function skipAtItsTurn(
  batch: Batch,
  stationDbId: string,
): Promise<WebPaymentChangeReason | null> {
  const [station] = await db
    .select({ siteId: chargingStations.siteId })
    .from(chargingStations)
    .where(eq(chargingStations.id, stationDbId));
  if (station?.siteId !== batch.siteId) return 'moved';
  const isOn = await stationHasDynamicQr(stationDbId);
  // Enabling a station that is on would replace its secret.
  if (batch.action === 'enable') return isOn ? 'already_on' : null;
  return isOn ? null : 'already_off';
}
