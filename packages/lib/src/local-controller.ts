// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';

/**
 * OCPP Local Controllers (plan 2026-12-12-evtivity-local-controller). Values
 * the CSMS and the controller agree on, in one place for the API, the OCPP
 * server and the worker.
 */

/**
 * The company switch for Local Controllers (owner decision 2026-12-15), off by
 * default. Off: the nav entry, the routes and every controller-specific OCPP
 * step are off, and a station reporting a LocalController component is an
 * ordinary station.
 */
export const LOCAL_CONTROLLER_SETTING_KEY = 'localController.enabled';

/** Codes the database layer raises for Local Controller rules (409). */
export const LOCAL_CONTROLLER_ERROR_CODES = {
  circuitInvalid: 'LOCAL_CONTROLLER_CIRCUIT_INVALID',
} as const;

/**
 * The environment variables that name hosts the CSMS serves: the CSMS and
 * portal pages, every OCPP endpoint and the OCPI base URL. A controller DNS
 * name may never be one of them (security case 772, CSMS review I2).
 */
export const CSMS_SERVED_HOST_ENV = [
  'CSMS_URL',
  'PORTAL_URL',
  'OCPP_STATION_TLS_URL',
  'OCPP_SERVER_URL',
  'OCPP_TLS_SERVER_URL',
  'OCPI_BASE_URL',
] as const;

/**
 * The lower-case host names of the given URLs; unset or invalid URLs are
 * skipped. One trailing dot (a fully qualified `csms.example.com.`) is cut, so
 * the name and suffix checks compare the host as names are registered
 * (security review PL-I2).
 */
export function servedHostsOf(urls: readonly (string | null | undefined)[]): string[] {
  const hosts = new Set<string>();
  for (const url of urls) {
    const host =
      url == null || url === '' ? null : URL.parse(url)?.hostname.toLowerCase().replace(/\.$/, '');
    if (host != null && host !== '') hosts.add(host);
  }
  return [...hosts];
}

/** The served hosts this process's environment names (the OCPP server and worker). */
export function servedHostsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return servedHostsOf(CSMS_SERVED_HOST_ENV.map((name) => env[name]));
}

/** DataTransfer vendor of the CSMS to controller channel (plan 7.6, F7). */
export const LOCAL_CONTROLLER_VENDOR_ID = 'com.evtivity.lc';

/** DataTransfer messageId of the member list (controller decision LCD-12). */
export const MEMBER_LIST_MESSAGE_ID = 'MemberList';

/** DataTransfer messageId of the controller's held TransactionEvents (controller E13). */
export const HELD_MESSAGES_MESSAGE_ID = 'HeldMessages';

/** DataTransfer messageId that asks the controller to send its held messages again. */
export const RETRY_HELD_MESSAGES_MESSAGE_ID = 'RetryHeldMessages';

/**
 * A HeldMessages report: per member, the TransactionEvents the controller
 * holds after repeated CSMS refusals. Null when the data is not a valid
 * report.
 */
export interface HeldMessagesEntry {
  stationId: string;
  count: number;
  oldestAt: string;
}

export function parseHeldMessages(data: unknown): HeldMessagesEntry[] | null {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const body = data as { schemaVersion?: unknown; held?: unknown };
  if (body.schemaVersion !== 1 || !Array.isArray(body.held)) return null;
  if (body.held.length > MAX_LOCAL_CONTROLLER_MEMBERS) return null;
  const entries: HeldMessagesEntry[] = [];
  for (const item of body.held as unknown[]) {
    if (item == null || typeof item !== 'object') return null;
    const { stationId, count, oldestAt } = item as Record<string, unknown>;
    if (typeof stationId !== 'string' || stationId.length === 0 || stationId.length > 128) {
      return null;
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 1_000_000) {
      return null;
    }
    if (typeof oldestAt !== 'string' || Number.isNaN(Date.parse(oldestAt))) return null;
    entries.push({ stationId, count, oldestAt: new Date(oldestAt).toISOString() });
  }
  return entries;
}

/** A member with TransactionEvents its controller stored and has not delivered yet. */
export interface QueuedMessagesEntry {
  stationId: string;
  count: number;
}

/**
 * The optional `queued` list of a HeldMessages report (controller LCD-69, CSMS
 * review L3): members whose TransactionEvents the controller stored and has
 * not delivered, held rows included. An absent list is empty; null when the
 * list is present and not valid.
 */
export function parseQueuedMessages(data: unknown): QueuedMessagesEntry[] | null {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const queued = (data as { queued?: unknown }).queued;
  if (queued === undefined) return [];
  if (!Array.isArray(queued) || queued.length > MAX_LOCAL_CONTROLLER_MEMBERS) return null;
  const entries: QueuedMessagesEntry[] = [];
  for (const item of queued as unknown[]) {
    if (item == null || typeof item !== 'object') return null;
    const { stationId, count } = item as Record<string, unknown>;
    if (typeof stationId !== 'string' || stationId.length === 0 || stationId.length > 128) {
      return null;
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 1_000_000) {
      return null;
    }
    entries.push({ stationId, count });
  }
  return entries;
}

/**
 * A member's disconnect within this time of its controller's own disconnect
 * belongs to the controller (three ping intervals: two sockets on two OCPP
 * instances close at most one cycle apart). Used by the grouped offline
 * alerts and the grouped AI insights.
 */
export const LOCAL_CONTROLLER_OFFLINE_GROUP_WINDOW_MS = 90_000;

/** Most members one controller takes (plan F13; the controller's MAX_MEMBERS). */
export const MAX_LOCAL_CONTROLLER_MEMBERS = 200;

/** SignCertificateRequest customData of an LCCertificate request ([LC-WP] 3.4, F8). */
export const OTHER_CERTIFICATE_VENDOR_ID = 'org.openchargealliance.othercertificate';
export const LC_CERTIFICATE_TYPE = 'LCCertificate';

/** Validity of a signed LCCertificate in days (D12). */
export const LC_CERTIFICATE_VALIDITY_DAYS = 90;

/**
 * The operator CA that signs LCCertificates automatically (owner decision
 * 2026-12-15): an encrypted JSON bundle of its PEM certificate and PKCS#8
 * key. Server managed: no settings route returns or writes it.
 */
export const LC_OPERATOR_CA_SETTING_KEY = 'localController.operatorCaEnc';

/** Days before an LCCertificate expires when the CSMS alerts (F11), largest first. */
export const LC_CERTIFICATE_ALERT_DAYS = [30, 14, 7] as const;

/**
 * Controller versions this CSMS works with (plan 19.2): at least `min`, below
 * `below`. Compared with the firmwareVersion of the controller's own
 * BootNotification. Changes whenever a controller minor version or the zone
 * schema changes (workspace cross-repo order, step 1).
 */
export const LOCAL_CONTROLLER_COMPATIBLE_RANGE = { min: '0.0.0', below: '0.2.0' } as const;

/** The range as text for the controller page warning. */
export function compatibleRangeText(): string {
  return `>=${LOCAL_CONTROLLER_COMPATIBLE_RANGE.min} <${LOCAL_CONTROLLER_COMPATIBLE_RANGE.below}`;
}

function parseVersion(value: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(value.trim());
  if (match == null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Whether a controller firmwareVersion is in the compatible range. Unknown or
 * unparseable versions are not (fail closed, P9). A prerelease counts as its
 * release version.
 */
export function isCompatibleLocalControllerVersion(version: string | null | undefined): boolean {
  if (version == null) return false;
  const parsed = parseVersion(version);
  const min = parseVersion(LOCAL_CONTROLLER_COMPATIBLE_RANGE.min);
  const below = parseVersion(LOCAL_CONTROLLER_COMPATIBLE_RANGE.below);
  if (parsed == null || min == null || below == null) return false;
  return compare(parsed, min) >= 0 && compare(parsed, below) < 0;
}

/** The member list DataTransfer body: sorted, unique station ids (LCD-12). */
export function memberListData(stationIds: readonly string[]): {
  schemaVersion: 1;
  members: string[];
} {
  return { schemaVersion: 1, members: [...new Set(stationIds)].sort() };
}

/** SHA-256 of the sorted member list, to tell whether the controller runs the current one. */
export function memberListHash(stationIds: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify(memberListData(stationIds).members))
    .digest('hex');
}

/** The DNS name rule of a controller (LC.019): a lowercase hostname, no wildcard, no IP literal. */
export const LOCAL_CONTROLLER_DNS_NAME =
  /^(?=.{1,253}$)(?!\d+\.\d+\.\d+\.\d+$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** DataTransfer messageId of the zone configuration, CSMS to controller (plan 7.6). */
export const ZONE_CONFIG_MESSAGE_ID = 'ZoneConfig';

/** DataTransfer messageId of the zone status, controller to CSMS (plan 7.6). */
export const ZONE_STATUS_MESSAGE_ID = 'ZoneStatus';

/** A zone status older than this counts as missing while the controller is online. */
export const ZONE_STATUS_MAX_AGE_MS = 60_000;

/** One station of a zone configuration: its static load management fields. */
export type ZoneConfigStation = { id: string; stationId: string } & Record<string, unknown>;

/** One node of a zone configuration: a panel, circuit or transformer without per-cycle values. */
export interface ZoneConfigNode {
  type: 'panel' | 'circuit' | 'transformer';
  id: string;
  name: string;
  stations: ZoneConfigStation[];
  children: ZoneConfigNode[];
  [key: string]: unknown;
}

/** The zone configuration body (schema version 1). */
export interface ZoneConfig {
  schemaVersion: 1;
  /** SHA-256 of `strategy` and `root`: the configuration's identity. */
  hash: string;
  strategy: 'equal_share' | 'priority_based';
  root: ZoneConfigNode;
}

/** The hash of a zone configuration's content. */
export function zoneConfigHash(zone: Pick<ZoneConfig, 'strategy' | 'root'>): string {
  return createHash('sha256')
    .update(JSON.stringify({ strategy: zone.strategy, root: zone.root }))
    .digest('hex');
}

/** The zone status the controller reports (schema version 1). */
export interface ZoneStatus {
  schemaVersion: 1;
  configHash: string | null;
  /** The zone budget the controller enforces, kW (`zoneBudgetKw`). */
  budgetKw: number;
  /** Every member is held by a limit in force, and the members counted fit the budget. */
  bounded: boolean;
  /** What the members might draw together as the controller counts them, kW; null: unbound. */
  countedKw: number | null;
  members: { stationId: string; state: string; countedKw: number | null }[];
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A ZoneStatus report, or null when the data is not one. */
export function parseZoneStatus(data: unknown): ZoneStatus | null {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const body = data as Record<string, unknown>;
  if (body['schemaVersion'] !== 1 || typeof body['bounded'] !== 'boolean') return null;
  if (!finite(body['budgetKw']) || body['budgetKw'] < 0) return null;
  const counted = body['countedKw'];
  if (counted !== null && (!finite(counted) || counted < 0)) return null;
  const hash = body['configHash'];
  if (hash !== null && (typeof hash !== 'string' || hash.length > 64)) return null;
  const members = body['members'];
  if (!Array.isArray(members) || members.length > MAX_LOCAL_CONTROLLER_MEMBERS) return null;
  const parsed: ZoneStatus['members'] = [];
  for (const item of members as unknown[]) {
    if (item == null || typeof item !== 'object') return null;
    const m = item as Record<string, unknown>;
    const stationId = m['stationId'];
    const state = m['state'];
    const kw = m['countedKw'];
    if (typeof stationId !== 'string' || stationId.length === 0 || stationId.length > 128) {
      return null;
    }
    if (typeof state !== 'string' || state.length > 32) return null;
    if (kw !== null && (!finite(kw) || kw < 0)) return null;
    parsed.push({ stationId, state, countedKw: kw });
  }
  return {
    schemaVersion: 1,
    configHash: hash,
    budgetKw: body['budgetKw'],
    bounded: body['bounded'] && counted !== null,
    countedKw: counted,
    members: parsed,
  };
}

/**
 * Whether the CSMS may count a controller at its budget record (safety spec
 * 10.6): its last zone status parses and says bounded, and, while its own
 * connection is online, is at most `ZONE_STATUS_MAX_AGE_MS` old. Otherwise the
 * zone counts at its panel capacity (fail closed).
 */
export function zoneStatusBounded(
  status: unknown,
  statusAt: Date | null,
  online: boolean,
  nowMs: number,
): boolean {
  const parsed = parseZoneStatus(status);
  if (parsed == null || !parsed.bounded || statusAt == null) return false;
  if (online && nowMs - statusAt.getTime() > ZONE_STATUS_MAX_AGE_MS) return false;
  return true;
}
