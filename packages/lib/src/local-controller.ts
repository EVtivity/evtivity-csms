// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import type { ZoneCount, ZoneLoad } from '@evtivity/load-rules/load-management-model';
import {
  STACK_LEVEL_UNKNOWN,
  ZONE_SCHEMA_VERSION,
  type ZoneStatus,
} from '@evtivity/load-rules/load-management-zone';

/**
 * OCPP Local Controllers (plan 2026-12-12-evtivity-local-controller). Values
 * the CSMS and the controller agree on, in one place for the API, the OCPP
 * server and the worker.
 */

/**
 * The company switch for Local Controllers, off by
 * default. Off: the nav entry, the routes and every controller-specific OCPP
 * step are off, and a station reporting a LocalController component is an
 * ordinary station.
 */
export const LOCAL_CONTROLLER_SETTING_KEY = 'localController.enabled';

/** A controller set up with a code gets its client certificate by itself. On without a row. */
export const INSTALL_CONTROLLER_CERTIFICATES_SETTING = 'localController.installCertificates';

/** Codes the database layer raises for Local Controller rules (409). */
export const LOCAL_CONTROLLER_ERROR_CODES = {
  circuitInvalid: 'LOCAL_CONTROLLER_CIRCUIT_INVALID',
} as const;

/**
 * The environment variables that name hosts the CSMS serves: the CSMS and
 * portal pages, every OCPP endpoint and the OCPI base URL. A controller DNS
 * name may never be one of them (security case 772).
 */
export const CSMS_SERVED_HOST_ENV = [
  'CSMS_URL',
  'PORTAL_URL',
  'OCPP_STATION_TLS_URL',
  // The web address of the gateway or load balancer in front of the OCPP server, when
  // OCPP_STATION_TLS_URL names another one that passes client certificates on.
  'OCPP_PUBLIC_URL',
  'OCPP_SERVER_URL',
  'OCPP_TLS_SERVER_URL',
  'OCPI_BASE_URL',
] as const;

/**
 * The lower-case host names of the given URLs; unset or invalid URLs are
 * skipped. One trailing dot (a fully qualified `csms.example.com.`) is cut, so
 * the name and suffix checks compare the host as names are registered.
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

/**
 * Whether `name` is a host the CSMS serves. A name of its TLS certificate can be a wildcard
 * (`*.example.com`), which stands for exactly one label.
 */
export function isServedHost(name: string, servedHosts: readonly string[]): boolean {
  const host = name.toLowerCase();
  const wildcard = `*${host.slice(host.indexOf('.'))}`;
  return servedHosts.some((served) => {
    const own = served.toLowerCase();
    return own === host || (host.includes('.') && own === wildcard);
  });
}

/** The served hosts this process's environment names (the OCPP server and worker). */
export function servedHostsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return servedHostsOf(CSMS_SERVED_HOST_ENV.map((name) => env[name]));
}

/** The name an EVtivity Local Controller gives itself in the Via header of its members' connections. */
const VIA_PSEUDONYM = 'evtivity-local-controller';

/**
 * Whether a connection came through an EVtivity Local Controller, by its Via header (RFC 9110
 * 7.6.3). In Universal mode the CSMS does not know the controller, so nothing else tells. Any
 * other intermediary in the header says nothing about the station.
 */
export function throughLocalController(via: string | undefined): boolean {
  if (via == null) return false;
  return via.split(',').some((hop) => hop.trim().split(/\s+/)[1]?.toLowerCase() === VIA_PSEUDONYM);
}

/** DataTransfer vendor of the CSMS to controller channel (plan 7.6, F7). */
export const LOCAL_CONTROLLER_VENDOR_ID = 'com.evtivity.lc';

/** DataTransfer messageId of the member list (controller decision LCD-12). */
export const MEMBER_LIST_MESSAGE_ID = 'MemberList';

/**
 * DataTransfer messageId that makes the controller sign in with the client certificate the CSMS
 * signed. It opens its own connection anew; its chargers stay connected.
 */
export const USE_CERTIFICATE_MESSAGE_ID = 'UseCertificate';

/**
 * DataTransfer messageId of the list of authorities, names and revoked certificates by which the
 * controller checks the certificates of its chargers.
 */
export const STATION_TRUST_MESSAGE_ID = 'StationTrust';

/**
 * The header in which a controller names the certificate its charger signed in with (SHA-256), on the
 * connection it opens for that charger with its own certificate.
 */
export const MEMBER_CERTIFICATE_HEADER = 'x-evtivity-member-certificate';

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
 * The optional `queued` list of a HeldMessages report (controller LCD-69): members whose
 * TransactionEvents the controller stored and has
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
 * The operator CA that signs LCCertificates automatically:
 * an encrypted JSON bundle of its PEM certificate and PKCS#8
 * key. Server managed: no settings route returns or writes it.
 */
export const LC_OPERATOR_CA_SETTING_KEY = 'localController.operatorCaEnc';

/** Days before an LCCertificate expires when the CSMS alerts (F11), largest first. */
export const LC_CERTIFICATE_ALERT_DAYS = [30, 14, 7] as const;

/**
 * Controller versions this CSMS works with (plan 19.2): at least `min`, below
 * `below`. Compared with the firmwareVersion of the controller's own
 * BootNotification. Changes whenever a controller minor version or the zone
 * schema changes (workspace cross-repo order, step 1). A controller
 * of any other version gets no zone and no budget.
 */
export const LOCAL_CONTROLLER_COMPATIBLE_RANGE = { min: '0.1.57', below: '0.2.0' } as const;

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

/** The zone configuration body. */
export interface ZoneConfig {
  schemaVersion: typeof ZONE_SCHEMA_VERSION;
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

/** Reasons kept per member, and characters of each: a report is untrusted input. */
const MAX_ZONE_MEMBER_REASONS = 10;
const MAX_ZONE_MEMBER_REASON_LENGTH = 32;

function zoneMemberReasons(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[])
    .filter((r): r is string => typeof r === 'string' && r.length <= MAX_ZONE_MEMBER_REASON_LENGTH)
    .slice(0, MAX_ZONE_MEMBER_REASONS);
}

/** The OCPP identities the controller names for reporting no highest stack level, sorted. */
export function stationsWithoutStackLevel(status: unknown): string[] {
  return (parseZoneStatus(status)?.members ?? [])
    .filter((m) => m.reasons?.includes(STACK_LEVEL_UNKNOWN) === true)
    .map((m) => m.stationId)
    .sort();
}

const powerKw = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** What the sums of a load may differ by, kW. */
const LOAD_ROUNDING_KW = 0.01;

/** A load whose numbers fit together: no phase above the sum, the sum not above its phases. */
function zoneLoadOf(value: unknown): ZoneLoad | null {
  if (value == null || typeof value !== 'object') return null;
  const { kw, L1, L2, L3 } = value as Record<string, unknown>;
  if (!powerKw(kw) || !powerKw(L1) || !powerKw(L2) || !powerKw(L3)) return null;
  const phases = Math.max(L1, L2, L3) <= kw + LOAD_ROUNDING_KW;
  return phases && kw <= L1 + L2 + L3 + LOAD_ROUNDING_KW ? { kw, L1, L2, L3 } : null;
}

function zoneCountOf(value: unknown): ZoneCount | null {
  if (value == null || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  const most = zoneLoadOf(body['most']);
  const least = zoneLoadOf(body['least']);
  if (most == null || least == null) return null;
  const within = (['kw', 'L1', 'L2', 'L3'] as const).every(
    (key) => least[key] <= most[key] + LOAD_ROUNDING_KW,
  );
  return within ? { most, least } : null;
}

/** A ZoneStatus report, or null when the data is not one. */
export function parseZoneStatus(data: unknown): ZoneStatus | null {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return null;
  const body = data as Record<string, unknown>;
  if (body['schemaVersion'] !== ZONE_SCHEMA_VERSION || !powerKw(body['budgetKw'])) return null;
  const counted = zoneCountOf(body['counted']);
  if (counted === null && body['counted'] !== null) return null;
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
    if (kw !== null && !powerKw(kw)) return null;
    const reasons = zoneMemberReasons(m['reasons']);
    parsed.push({ stationId, state, countedKw: kw, ...(reasons.length > 0 ? { reasons } : {}) });
  }
  return {
    schemaVersion: ZONE_SCHEMA_VERSION,
    configHash: hash,
    budgetKw: body['budgetKw'],
    counted,
    members: parsed,
  };
}

/**
 * What the zone counts at by its last status (safety spec LCD-84 Z4). Null when the status is none
 * to count by: there is none that parses, a station has no limit in force, or it is older than
 * `ZONE_STATUS_MAX_AGE_MS` while the controller is online. The zone then counts at its panel
 * capacity (fail closed).
 */
export function readZoneCount(
  status: ZoneStatus | null,
  statusAt: Date | null,
  online: boolean,
  nowMs: number,
): ZoneCount | null {
  if (statusAt == null) return null;
  if (online && nowMs - statusAt.getTime() > ZONE_STATUS_MAX_AGE_MS) return null;
  return status?.counted ?? null;
}
