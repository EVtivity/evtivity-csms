// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Runs the installation and renewal of charger certificates: reads the facts, asks
// `advanceInstall` what happens next, stores that, then sends the command. The only writer of
// certificate_installs.
//
// Every step may run twice: a worker holds a run by a lease, each stored decision counts the
// version up, and nothing is sent before the decision to send it is stored. So two workers never
// send at the same time (S10), and a worker that stops leaves a run the next one can go on with.

import { X509Certificate } from 'node:crypto';
import type postgres from 'postgres';
import {
  certificateAuditLog,
  everyOcppProcessTrusts,
  fleetServedHosts,
  getOcppFleetHealth,
  isLocalControllerEnabled,
  stationAuditLog,
  writeAudit,
  writeAuditIn,
} from '@evtivity/database';
import type { OcppFleetHealth } from '@evtivity/database';
import { AppError, generateId, publishStationDisconnect } from '@evtivity/lib';
import type { Ocpp201NetworkInterface } from '@evtivity/lib';
import { chargerNameProblem } from '@evtivity/lib/charger-name';
import { IN_SESSION_STATUSES } from '@evtivity/lib/charger-status';
import { statusListSql } from '@evtivity/lib/charger-status/sql';
import {
  LOCAL_CONTROLLER_VENDOR_ID,
  USE_CERTIFICATE_MESSAGE_ID,
} from '@evtivity/lib/local-controller';
import { LC_CSMS_ROOT_CA_SETTING_KEY } from '@evtivity/lib/local-controller-setup-code';
import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import {
  advanceInstall,
  cancellable,
  onRevocation,
  signedInWith,
  startObstacle,
} from './certificate-install-step.js';
import type {
  AddressProblem,
  CommandAnswer,
  FailureReason,
  InstallCommand,
  InstallDecision,
  InstallFacts,
  InstallProgress,
  InstallRun,
  InstallState,
  StartFacts,
} from './certificate-install-step.js';
import { replacedCertificate } from './certificate-replacement.js';
import {
  checkCertificateSupport,
  commandOutcome,
  listInstalledRoots,
} from './certificate-support.js';
import { openBatches } from './certificate-batch-sql.js';
import { LOST_RUNS_SQL, closedGate, passGate } from './certificate-gate-sql.js';
import { readAddressProblem, stationTlsUrl } from './charger-address.js';
import { authorityRoot, listsRoot, rootFingerprint, serverRoot } from './charger-roots.js';
import { readRootStates } from './charger-server-roots.js';
import { readMemberServers } from './controller-trust.js';
import { inTransaction } from './in-transaction.js';
import type { MemberServer } from './controller-trust.js';
import { advanceRootInstall, rootObstacle } from './root-install-step.js';
import type { RootFor, RootInstallFacts } from './root-install-step.js';
import { sendOcppCommandAndWait } from './ocpp-command.js';
import type { CommandResult } from './ocpp-command.js';
import {
  securityChangeRunsSql,
  setInstallationProfile,
  toldOfProfile3Sql,
} from './station-security-state.js';
import {
  StationCommandFailedError,
  StationRefusedError,
  changeOutcome,
  networkProfile201,
  networkProfile21,
  ocpp201NetworkTarget,
  resetStation,
  sendNetworkPriority,
  sendNetworkProfile,
  sendSecurityProfile16,
  setStationVariable,
  stationProtocolOf,
} from './station-security-switch.js';
import type { SendCommand, SwitchStation } from './station-security-switch.js';

/** Runs that work at the same time, over all workers. */
export const MAX_INSTALLS_AT_ONCE = 20;
/** Longer than any single command waits for its answer (35 s); renewed before each command. */
const LEASE = '2 minutes';
/** Longest a run goes on without a pause: more than all its commands. */
const MAX_STEPS = 60;
/** Reason of a done run and event of the Security Event Log: both certificates are in use. */
const ALTERNATING = 'alternating_certificates';
/** Reason of a run that ended without success before its station switched after all. */
const SIGNED_IN_LATER = 'signed_in_later';
const CERTIFICATE_TYPE = 'ChargingStationCertificate';
const CSMS_ROOT = 'CSMSRootCertificate';
/** InstallCertificateRequest.certificate, by version. */
const MAX_ROOT_LENGTH = { 'ocpp1.6': 5500, 'ocpp2.0.1': 5500, 'ocpp2.1': 10_000 } as const;
const AUDIT_LABEL = 'certificate-install';

export interface InstallLogger {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
}

type Sql = postgres.Sql | postgres.TransactionSql;

/** A time of a row: the shared client of a process returns text (drizzle sets it so), any other a Date. */
type Time = Date | string;
const dateOf = (time: Time): Date => new Date(time);
const dateOrNull = (time: Time | null): Date | null => (time == null ? null : new Date(time));

export interface NewInstall {
  stationId: string;
  kind: 'install' | 'renewal';
  startedBy: 'operator' | 'batch' | 'automatic' | 'setup_code';
  userId?: string | null;
  batchId?: string | null;
  groupNumber?: number | null;
  ocppInterface?: Ocpp201NetworkInterface | null;
}

/** The certificate pages read this station again. */
export function announceCertificateChange(stationId: string, siteId: string | null): void {
  announceCsmsEvent(`certificate:${stationId}`, {
    eventType: 'certificate.changed',
    stationId,
    siteId,
    sessionId: null,
  });
}

/**
 * Opens a run; null when the station has an open one already (S10). A root run whose station was not
 * told to reconnect yet makes room: a certificate that is due must not wait for it. A root it
 * brought already stays counted. While a worker still waits for the station's answer to a command of
 * that run, the new one takes over its lease and begins after it: one conversation at a time.
 */
export const startCertificateInstall = (sql: Sql, input: NewInstall): Promise<string | null> =>
  inTransaction(sql, (tx) => openInstall(tx, input));

async function openInstall(
  sql: postgres.TransactionSql,
  input: NewInstall,
): Promise<string | null> {
  const [root] = await sql<{ id: string; station_id: string; lease: string | null }[]>`
    SELECT id, station_id, CASE WHEN lease_until > now() THEN lease_until::text END AS lease
    FROM certificate_installs
    WHERE station_id = ${input.stationId} AND kind = 'server_root'
      AND state NOT IN ('done', 'failed', 'cancelled')
      AND NOT progress ?| ARRAY['changing', 'nextRootSent', 'owesRoot']
    FOR UPDATE
  `;
  if (root != null) {
    await sql`
      UPDATE certificate_installs
      SET state = 'cancelled', state_since = now(), version = version + 1, finished_at = now(),
          next_action_at = NULL, lease_until = NULL, reason = NULL, updated_at = now()
      WHERE id = ${root.id}
    `;
    await writeAuditIn(sql, STATION_AUDIT, endOf(root, 'cancelled', 'certificate_first'));
  }
  const lease = root?.lease ?? null;
  const [row] = await sql<{ id: string; site_id: string | null }[]>`
    INSERT INTO certificate_installs
      (id, station_id, kind, started_by, user_id, batch_id, group_number, ocpp_interface, progress,
       lease_until, next_action_at)
    SELECT ${generateId('certificateInstall')}, cs.id, ${input.kind}, ${input.startedBy},
           ${input.userId ?? null}, ${input.batchId ?? null}, ${input.groupNumber ?? null},
           ${input.ocppInterface ?? null}, jsonb_build_object('fromProfile', cs.security_profile),
           ${lease}::timestamptz, COALESCE(${lease}::timestamptz, now())
    FROM charging_stations cs WHERE cs.id = ${input.stationId}
    ON CONFLICT (station_id) WHERE state NOT IN ('done', 'failed', 'cancelled') DO NOTHING
    RETURNING id, (SELECT site_id FROM charging_stations WHERE id = station_id) AS site_id
  `;
  if (row == null) return null;
  announceCertificateChange(input.stationId, row.site_id);
  return row.id;
}

/** What every start of a batch shares; its rows come from `insertBatchRuns` only. */
export interface NewBatchRuns {
  batchId: string;
  kind: 'install' | 'renewal' | 'server_root';
  userId: string | null;
  ocppInterface: Ocpp201NetworkInterface | null;
  /** Which station starts in which group. */
  runs: { stationId: string; group: number }[];
}

/** Opens the runs of a batch; a station that has an open one already is left out. Returns how many. */
export async function insertBatchRuns(
  tx: postgres.TransactionSql,
  { batchId, kind, userId, ocppInterface, runs }: NewBatchRuns,
): Promise<number> {
  const rows = runs.map((run) => ({ ...run, id: generateId('certificateInstall') }));
  const opened = await tx`
    INSERT INTO certificate_installs
      (id, station_id, kind, started_by, user_id, batch_id, group_number, ocpp_interface, progress)
    SELECT r.id, cs.id, ${kind}, 'batch', ${userId}, ${batchId}, r."group",
           CASE WHEN cs.ocpp_protocol = 'ocpp2.0.1' AND cs.security_profile < 3
             THEN ${ocppInterface} END,
           jsonb_build_object('fromProfile', cs.security_profile)
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
      AS r(id text, "stationId" text, "group" integer)
    JOIN charging_stations cs ON cs.id = r."stationId"
    ON CONFLICT (station_id) WHERE state NOT IN ('done', 'failed', 'cancelled') DO NOTHING
  `;
  return opened.count;
}

/** Whose lost stations an operator excuses: of the sites the operator sees (null: every site). */
export interface LostRuns {
  siteIds: string[] | null;
  /** Only those of this batch. */
  batchId?: string;
}

/**
 * Lets the others go on without the stations that did not come back, as many as the operator saw.
 * With another number it excuses nobody. Returns the number of now, and the stations it excused.
 */
export async function excuseLostRuns(
  tx: postgres.TransactionSql,
  { siteIds, batchId }: LostRuns,
  seen: number,
): Promise<{ lost: number; excused: string[] }> {
  const lost = await tx<{ id: string; station_id: string }[]>`
    SELECT l.id, l.station_id FROM (${tx.unsafe(LOST_RUNS_SQL)}) l
    WHERE ${batchId == null ? tx`true` : tx`l.batch_id = ${batchId}`}
      AND ${siteIds == null ? tx`true` : tx`l.site_id = ANY(${siteIds})`}
  `;
  if (lost.length !== seen) return { lost: lost.length, excused: [] };
  await tx`
    UPDATE certificate_installs SET excused_at = now(), updated_at = now()
    WHERE id = ANY(${lost.map(({ id }) => id)})
  `;
  return { lost: seen, excused: lost.map(({ station_id }) => station_id) };
}

export interface LossAlert {
  id: string;
  name: string;
  site_id: string | null;
  /** It holds other Local Controllers back only, because a click started its run. */
  only_controllers: boolean;
  /** Not in an email yet. */
  news: boolean;
}

/** The lost stations for the next email, once a day at most; none without a new one. */
export async function readLossAlerts(sql: postgres.Sql): Promise<LossAlert[]> {
  const rows = await sql<LossAlert[]>`
    SELECT l.id, cs.station_id AS name, l.site_id, l.only_controllers, i.loss_alerted_at IS NULL AS news
    FROM (${sql.unsafe(LOST_RUNS_SQL)}) l
    JOIN certificate_installs i ON i.id = l.id
    JOIN charging_stations cs ON cs.id = l.station_id
    WHERE NOT EXISTS (
      SELECT 1 FROM certificate_installs WHERE loss_alerted_at > now() - interval '1 day'
    )
    ORDER BY cs.station_id
  `;
  return rows.some((row) => row.news) ? rows : [];
}

/** Their email went out. */
export async function confirmLossAlerts(sql: postgres.Sql, sent: LossAlert[]): Promise<void> {
  await sql`
    UPDATE certificate_installs SET loss_alerted_at = now()
    WHERE id = ANY(${sent.filter((row) => row.news).map(({ id }) => id)})
  `;
}

/**
 * Cancels the runs of a batch whose stations were not told to change yet, and takes back what they
 * opened. The others finish. Returns how many.
 */
export async function cancelBatchRuns(
  tx: postgres.TransactionSql,
  batchId: string,
): Promise<number> {
  const waiting = await cancelQueued(tx, batchId);
  const started = await tx<CancelRow[]>`
    ${cancelRows(tx)} WHERE i.batch_id = ${batchId}
      AND i.state NOT IN ('done', 'failed', 'cancelled')
    FOR UPDATE OF i
  `;
  let ended = 0;
  for (const row of started) {
    if (!cancellable(row)) continue;
    await cancelRun(tx, row);
    ended += 1;
  }
  return waiting + ended;
}

/** Nothing went to these stations: thousands of them in one statement. */
async function cancelQueued(tx: postgres.TransactionSql, batchId: string): Promise<number> {
  const cancelled = await tx`
    UPDATE certificate_installs
    SET state = 'cancelled', state_since = now(), version = version + 1, finished_at = now(),
        next_action_at = NULL, lease_until = NULL, reason = NULL, updated_at = now()
    WHERE batch_id = ${batchId} AND state = 'queued'
  `;
  return cancelled.count;
}

interface RunRow {
  id: string;
  kind: NewInstall['kind'] | 'server_root';
  station_id: string;
  state: InstallState;
  state_since: Time;
  version: number;
  tries: number;
  deadline_at: Time | null;
  progress: InstallProgress;
  reason: string | null;
  batch_id: string | null;
  started_by: NewInstall['startedBy'];
  group_number: number | null;
  ocpp_interface: Ocpp201NetworkInterface | null;
  previous_network_priority: string | null;
  network_slot: number | null;
  restart_sent_at: Time | null;
  requested_at: Time | null;
  created_at: Time;
}

const runOf = (row: RunRow): InstallRun => ({
  state: row.state,
  tries: row.tries,
  createdAt: dateOf(row.created_at),
  stateSince: dateOf(row.state_since),
  deadlineAt: dateOrNull(row.deadline_at),
  requestedAt: dateOrNull(row.requested_at),
  restartSentAt: dateOrNull(row.restart_sent_at),
  progress: row.progress,
});

/** What the commands need beside the facts. */
interface Context {
  now: Date;
  siteId: string | null;
  facts: InstallFacts;
  station: SwitchStation;
  servedHosts: string[];
  serverRootPem: string | null;
  authority: { organizationName: string; rootPem: string } | null;
  /** The root a run `server_root` brings. */
  nextRoot: (RootInstallFacts['root'] & { certificate: string }) | null;
  /** The root of the gateway the station was behind when the run began. */
  gatewayRootPem: string | null;
}

interface FactRow {
  /** The authority for stations that know only RSA signed the certificate it signs in with. */
  rsa_only: boolean;
  now: Time;
  id: string;
  station_id: string;
  site_id: string | null;
  ocpp_protocol: string | null;
  ocpp_endpoint_url: string | null;
  serial_number: string | null;
  security_profile: number;
  pending_security_profile: number | null;
  is_online: boolean;
  connected_at: Time | null;
  connected_security_profile: number | null;
  connected_certificate_id: number | null;
  connected_with_ours: boolean;
  connected_tls: boolean | null;
  started_at: Time | null;
  controller: boolean;
  extension: string | null;
  blocked: boolean;
  local_controller_id: string | null;
  connected_through_controller: boolean;
  charging: boolean;
}

interface CertificateRow {
  id: number;
  status: 'active' | 'expired' | 'revoked';
  certificate: string;
  sent: boolean;
  created_at: Time;
  confirmed: boolean;
  refused: boolean;
  refused_reason: string | null;
  used: boolean;
  discarded: boolean;
  authority_fingerprint: string;
}

/** The certificates the authority signed for a run, whatever became of them. */
const certificatesOfRun = (sql: Sql, row: Pick<RunRow, 'station_id' | 'requested_at'>) => sql`
  sc.station_id = ${row.station_id} AND sc.certificate_type = ${CERTIFICATE_TYPE}
  AND sc.authority_id IS NOT NULL AND sc.created_at >= ${row.requested_at}
`;

/** A session of the station `cs` is open, or one of its connectors charges. */
const charges = (sql: Sql) => sql`(
  EXISTS (SELECT 1 FROM charging_sessions s WHERE s.station_id = cs.id AND s.status = 'active')
  OR EXISTS (
    SELECT 1 FROM connectors c JOIN evses e ON e.id = c.evse_id
    WHERE e.station_id = cs.id AND c.retired_at IS NULL
      AND c.status IN (${sql.unsafe(statusListSql(IN_SESSION_STATUSES))})
  )
)`;

/** The station `cs` signed in last with an accepted certificate of an authority of the CSMS. */
const connectedWithOurs = (sql: Sql) => sql`EXISTS (
  SELECT 1 FROM station_certificates sc
  JOIN charger_certificate_authorities a ON a.id = sc.authority_id
  WHERE sc.id = cs.connected_certificate_id AND sc.station_id = cs.id
    AND sc.status <> 'revoked' AND a.status <> 'removed'
)`;

type ContextOf = Pick<
  RunRow,
  | 'kind'
  | 'progress'
  | 'station_id'
  | 'requested_at'
  | 'batch_id'
  | 'group_number'
  | 'ocpp_interface'
  | 'started_by'
>;

interface AuthorityRow {
  id: string;
  fingerprint: string;
  organization_name: string;
  certificate: string;
  chain: string | null;
  signs_by_hand: boolean;
  rsa_only: boolean;
}

/** What is the same for every station at one moment. */
interface Setup {
  /** The Local Controllers of the stations at hand, by id. */
  controllers: Map<string, MemberServer>;
  fleet: OcppFleetHealth;
  servedHosts: string[];
  root: { agreed: boolean; pem: string | null };
  /** The authorities that sign: one for all stations, and one for those that know only RSA. */
  authorities: AuthorityRow[];
}

/** The authority that signs for a station; without the one for RSA all get the other one. */
const authorityFor = ({ authorities }: Setup, rsaOnly: boolean): AuthorityRow | null =>
  authorities.find((ca) => ca.rsa_only === rsaOnly) ??
  authorities.find((ca) => !ca.rsa_only) ??
  null;

async function readSetup(sql: Sql, stations: readonly FactRow[]): Promise<Setup> {
  const fleet = await getOcppFleetHealth(sql as postgres.Sql);
  const authorities = await sql<AuthorityRow[]>`
    SELECT id, fingerprint, organization_name, certificate, chain, rsa_only,
           private_key_enc IS NULL AS signs_by_hand
    FROM charger_certificate_authorities WHERE status = 'signing'
  `;
  const [uploaded] = await sql<{ value: unknown }[]>`
    SELECT value FROM settings WHERE key = ${LC_CSMS_ROOT_CA_SETTING_KEY}
  `;
  const controllerIds = stations.flatMap((s) => memberOf(s) ?? []);
  return {
    controllers: await readMemberServers(sql, [...new Set(controllerIds)]),
    fleet,
    servedHosts: fleetServedHosts(fleet.instances),
    root: serverRoot(fleet.instances, typeof uploaded?.value === 'string' ? uploaded.value : ''),
    authorities: [...authorities],
  };
}

const trustedBy =
  ({ root, fleet }: Setup) =>
  (fingerprint: string): boolean =>
    root.agreed && everyOcppProcessTrusts(fleet.instances, fingerprint);

const hostsOf = (url: string | null): string[] => {
  const host = url == null ? undefined : URL.parse(url)?.hostname.toLowerCase();
  return host == null ? [] : [host];
};

/** The EVtivity mode controller a station connects through; null for any other station. */
const memberOf = (s: FactRow): string | null =>
  s.connected_through_controller ? s.local_controller_id : null;

/** What a station signs in to: the OCPP servers, or its Local Controller. */
interface ServerOf {
  /** The controller; null for the OCPP servers. */
  controller: MemberServer | null;
  rootPem: string | null;
  tlsUrl: string | null;
  /** Whether it accepts the certificates of an authority. */
  trusts: (fingerprint: string) => boolean;
}

function serverOf(s: FactRow, setup: Setup): ServerOf {
  const controllerId = memberOf(s);
  if (controllerId == null) {
    const { root, fleet } = setup;
    return {
      controller: null,
      rootPem: root.pem,
      tlsUrl: stationTlsUrl(fleet),
      trusts: trustedBy(setup),
    };
  }
  const controller = setup.controllers.get(controllerId) ?? NO_CONTROLLER;
  return {
    controller,
    rootPem: controller.rootPem,
    tlsUrl: controller.url,
    trusts: () => controller.hasList,
  };
}
const NO_CONTROLLER: MemberServer = { ready: false, hasList: false, rootPem: null, url: null };

const readStations = (sql: Sql, stationIds: string[]) => sql<FactRow[]>`
  SELECT now() AS now, cs.id, cs.station_id, cs.site_id, cs.ocpp_protocol, cs.ocpp_endpoint_url,
         cs.serial_number, cs.security_profile, cs.pending_security_profile, cs.is_online,
         cs.connected_at, cs.connected_security_profile, cs.connected_certificate_id,
         ${connectedWithOurs(sql)} AS connected_with_ours,
         cs.connected_tls,
         cs.started_at,
         cs.onboarding_status = 'blocked' AS blocked,
         cs.local_controller_id, cs.connected_through_controller,
         cs.kind = 'local_controller' AS controller, lc.extension,
         ${charges(sql)} AS charging,
         EXISTS (
           SELECT 1 FROM station_certificates sc
           JOIN charger_certificate_authorities a ON a.id = sc.authority_id AND a.rsa_only
           WHERE sc.id = cs.connected_certificate_id
         ) AS rsa_only
  FROM charging_stations cs LEFT JOIN local_controllers lc ON lc.station_id = cs.id
  WHERE cs.id = ANY(${stationIds})
`;

/** What `rootState` says about the roots of the connection of a station. */
interface StationRoots {
  serverProven: boolean;
  /** SHA-256 of the newest gateway root that is Proven on it. */
  gatewayRoot: string | null;
}

async function readStationRoots(
  sql: Sql,
  stations: readonly FactRow[],
  setup: Setup,
): Promise<Map<string, StationRoots>> {
  const gateways = await sql<{ fingerprint: string }[]>`
    SELECT fingerprint FROM charger_server_roots
    WHERE root_for = 'gateway' AND removed_at IS NULL ORDER BY created_at DESC
  `;
  const known = gateways.map(({ fingerprint }) => fingerprint);
  const serverRoots = stations.map((s) => rootFingerprint(serverOf(s, setup).rootPem));
  const states = await readRootStates(
    sql,
    stations.map(({ id }) => id),
    [...serverRoots.filter((fingerprint) => fingerprint != null), ...known],
  );
  return new Map(
    stations.map((s, i) => {
      const { id } = s;
      const server = serverRoots[i];
      const own = states.get(id);
      const proven = (fingerprint: string): boolean => own?.get(fingerprint) === 'proven';
      return [
        id,
        {
          serverProven: server != null && proven(server),
          gatewayRoot: known.find(proven) ?? null,
        },
      ];
    }),
  );
}

/** What counts before a run has done anything: the same facts for its start and for each step. */
function stationFacts(
  s: FactRow,
  setup: Setup,
  addressProblem: AddressProblem | null,
  roots: StationRoots | undefined,
  rsaAuthority = s.rsa_only,
): StartFacts {
  const { servedHosts } = setup;
  const server = serverOf(s, setup);
  const authority = authorityFor(setup, rsaAuthority);
  // The identity always wins; the serial number works when the station puts it into its request.
  const identityProblem = chargerNameProblem(s.station_id, servedHosts);
  const serialAllowed =
    s.serial_number != null && chargerNameProblem(s.serial_number, servedHosts) == null;
  return {
    station: {
      blocked: s.blocked,
      protocol: stationProtocolOf({ ocppProtocol: s.ocpp_protocol }),
      securityProfile: s.security_profile,
      pendingSecurityProfile: s.pending_security_profile,
      online: s.is_online,
      connectedAt: dateOrNull(s.connected_at),
      connectedSecurityProfile: s.connected_security_profile,
      connectedCertificateId: s.connected_certificate_id,
      connectedWithOurs: s.connected_with_ours,
      connectedTls: s.connected_tls,
      gatewayRoot: roots?.gatewayRoot ?? null,
      startedAt: dateOrNull(s.started_at),
      charging: s.charging,
      nameProblem: serialAllowed ? null : identityProblem,
      behindController:
        server.controller == null &&
        (s.local_controller_id != null || s.connected_through_controller),
      member: server.controller != null,
      controllerNotReady: server.controller?.ready === false,
      controller: s.controller,
      otherController: s.controller && s.extension !== 'evtivity',
      ocppInterface: null,
    },
    authority:
      authority == null
        ? null
        : {
            id: authority.id,
            trustedEverywhere: server.trusts(authority.fingerprint),
            signsByHand: authority.signs_by_hand,
            rsaOnly: authority.rsa_only,
          },
    server: {
      rootFingerprint: rootFingerprint(server.rootPem),
      rootProven: roots?.serverProven === true,
      tlsUrl: server.tlsUrl,
      // A controller stays with the web address it was set up with, and its chargers with it.
      addressProblem: s.controller || server.controller != null ? null : addressProblem,
    },
  };
}

/** Only a station that changes its address needs the look at it (a renewal keeps its own). */
const addressProblemFor = (setup: Setup, stations: FactRow[]): Promise<AddressProblem | null> =>
  stations.some((s) => s.security_profile < 3)
    ? readAddressProblem(setup.fleet)
    : Promise.resolve(null);

async function readContext(sql: Sql, row: ContextOf): Promise<Context | null> {
  const [s] = await readStations(sql, [row.station_id]);
  if (s == null) return null;
  const setup = await readSetup(sql, [s]);
  const server = serverOf(s, setup);
  const rsaAuthority = s.rsa_only || row.progress.rsaAuthority === true;
  const authority = authorityFor(setup, rsaAuthority);
  const started =
    row.batch_id == null
      ? null
      : await sql`
          SELECT 1 FROM (${openBatches(sql)}) b
          WHERE b.id = ${row.batch_id} AND b.current_group >= ${row.group_number}
        `;
  const [certificate] =
    row.requested_at == null
      ? []
      : await sql<CertificateRow[]>`
          SELECT sc.id, sc.created_at, sc.certificate, sc.sent_count > 0 AS sent,
                 CASE WHEN a.status = 'removed' THEN 'revoked' ELSE sc.status::text END AS status,
                 sc.confirmed_at IS NOT NULL AS confirmed,
                 sc.refused_by_station AS refused, r.station_status_reason AS refused_reason,
                 sc.last_used_at IS NOT NULL AS used, a.fingerprint AS authority_fingerprint,
                 EXISTS (
                   SELECT 1 FROM security_events e
                   WHERE e.station_id = sc.station_id AND e.created_at > sc.created_at
                     AND e.type = 'DiscardedRenewedClientCertificate'
                 ) AS discarded
          FROM station_certificates sc
          JOIN charger_certificate_authorities a ON a.id = sc.authority_id
          LEFT JOIN pki_csr_requests r ON r.station_id = sc.station_id
            AND position(sc.certificate IN r.signed_certificate_chain) > 0
          WHERE ${certificatesOfRun(sql, row)}
          ORDER BY (sc.last_used_at IS NOT NULL) DESC, sc.id DESC
          LIMIT 1
        `;
  const [request] =
    row.requested_at == null
      ? []
      : await sql<{ refusal: string | null; rejected: boolean; pending: boolean }[]>`
          SELECT refusal, status = 'rejected' AS rejected, status = 'pending' AS pending FROM pki_csr_requests
          WHERE station_id = ${row.station_id} AND certificate_type = ${CERTIFICATE_TYPE}
            -- A station that repeats its request keeps the row.
            AND updated_at >= ${row.requested_at}
          ORDER BY id DESC LIMIT 1
        `;
  const [nextRoot] =
    row.kind !== 'server_root'
      ? []
      : await sql<
          { certificate: string; fingerprint: string; rootFor: RootFor; wanted: boolean }[]
        >`
          SELECT r.certificate, r.fingerprint, r.root_for AS "rootFor", ${ROOT_WANTED(sql)} AS wanted
          FROM charger_server_roots r JOIN certificate_batches b ON b.server_root_id = r.id
          WHERE b.id = ${row.batch_id}
        `;
  if (row.kind === 'server_root' && nextRoot == null) throw new Error('No root of this batch');
  const rootStates =
    nextRoot == null ? null : await readRootStates(sql, [s.id], [nextRoot.fingerprint]);
  // A root run changes no address.
  const problem = nextRoot == null ? await addressProblemFor(setup, [s]) : null;
  const stationRoots = (await readStationRoots(sql, [s], setup)).get(s.id);
  const facts = stationFacts(s, setup, problem, stationRoots, rsaAuthority);
  const gatewayRoot = row.progress.gatewayRoot ?? stationRoots?.gatewayRoot ?? null;
  const [gateway] =
    gatewayRoot == null
      ? []
      : await sql<{ certificate: string }[]>`
          SELECT certificate FROM charger_server_roots
          WHERE fingerprint = ${gatewayRoot} AND root_for = 'gateway' LIMIT 1
        `;
  return {
    now: dateOf(s.now),
    siteId: s.site_id,
    station: {
      id: s.id,
      stationId: s.station_id,
      ocppProtocol: s.ocpp_protocol,
      securityProfile: s.security_profile,
      ocppEndpointUrl: s.ocpp_endpoint_url,
    },
    // Where the station may say that it connects to.
    servedHosts: server.controller == null ? setup.servedHosts : hostsOf(server.tlsUrl),
    serverRootPem: server.rootPem,
    nextRoot:
      nextRoot == null
        ? null
        : {
            ...nextRoot,
            state: rootStates?.get(s.id)?.get(nextRoot.fingerprint) ?? 'not_known',
          },
    gatewayRootPem: gateway?.certificate ?? null,
    authority:
      authority == null
        ? null
        : {
            organizationName: authority.organization_name,
            rootPem: authorityRoot(authority.certificate, authority.chain) ?? authority.certificate,
          },
    facts: {
      ...facts,
      station: { ...facts.station, ocppInterface: row.ocpp_interface },
      mayStart: started == null || started.length > 0,
      gate: await closedGate(sql, row),
      rsaAuthority: setup.authorities.some((ca) => ca.rsa_only),
      request: request ?? null,
      certificate:
        certificate == null
          ? null
          : {
              id: certificate.id,
              status: certificate.status,
              sent: certificate.sent,
              forRsaKey:
                new X509Certificate(certificate.certificate).publicKey.asymmetricKeyType === 'rsa',
              sentAt: dateOf(certificate.created_at),
              confirmed: certificate.confirmed,
              refused: certificate.refused,
              refusedReason: certificate.refused_reason,
              used: certificate.used,
              discarded: certificate.discarded,
              trustedEverywhere: server.trusts(certificate.authority_fingerprint),
            },
      answer: null,
    },
  };
}

/** The run is no longer this worker's: another one took it, or an operator cancelled it. */
class RunLostError extends Error {}

/** Stores a decision, if the run is still at the version it was read with. */
async function saveDecision(
  sql: Sql,
  row: RunRow,
  decision: InstallDecision,
  now: Date,
  certificateId: number | null,
): Promise<RunRow | null> {
  // What goes with a command is stored with it, before it goes out.
  const progress =
    decision.send == null ? decision.progress : { ...decision.progress, ...decision.marks };
  const goesOn =
    decision.send != null || (decision.nextActionAt != null && decision.nextActionAt <= now);
  const [saved] = await sql<RunRow[]>`
    UPDATE certificate_installs SET
      state = ${decision.next},
      state_since = CASE WHEN state = ${decision.next} THEN state_since ELSE now() END,
      version = version + 1,
      errors = CASE WHEN state = ${decision.next} THEN errors ELSE 0 END,
      tries = ${decision.tries},
      deadline_at = ${decision.deadlineAt},
      next_action_at = ${decision.nextActionAt},
      -- Kept while this worker goes on, else free for the next one.
      lease_until = CASE WHEN ${goesOn} THEN now() + ${LEASE}::interval END,
      reason = ${decision.reason},
      reason_detail = ${decision.detail?.slice(0, 1000) ?? null},
      progress = ${sql.json(progress)},
      authority_id = COALESCE(${decision.progress.authorityId ?? null}, authority_id),
      certificate_id = COALESCE(${certificateId}, certificate_id),
      restart_sent_at = ${decision.restartSentAt},
      requested_at = COALESCE(requested_at,
        CASE WHEN ${decision.send === 'request_certificate'} THEN now() END),
      signed_at = COALESCE(signed_at, CASE WHEN ${decision.next === 'signed'} THEN now() END),
      installed_at = COALESCE(installed_at,
        CASE WHEN ${decision.next === 'installed'} THEN now() END),
      finished_at = CASE WHEN ${decision.nextActionAt == null} THEN now() END,
      updated_at = now()
    WHERE id = ${row.id} AND version = ${row.version}
      AND state NOT IN ('done', 'failed', 'cancelled')
    RETURNING *
  `;
  return saved ?? null;
}

/**
 * Takes back what a run opened and the station did not use: the pending profile and the
 * certificates it signed. False when the station signed in with one of them meanwhile, or is
 * doing so: then nothing may be taken back (S2). Runs in the transaction that ends the run; the
 * sign-in checks the same rows (authenticate.ts), so one of the two wins.
 */
async function takeBack(
  tx: postgres.TransactionSql,
  row: RunRow,
  reason: string,
): Promise<boolean> {
  if (row.requested_at != null) {
    await tx`
      UPDATE station_certificates sc
      SET status = 'revoked', refused_by_station = false, revoked_at = now(),
          revoked_reason = ${reason}, updated_at = now()
      WHERE ${certificatesOfRun(tx, row)} AND sc.last_used_at IS NULL AND sc.status <> 'revoked'
    `;
    const [used] = await tx`
      SELECT 1 FROM station_certificates sc JOIN charging_stations cs ON cs.id = sc.station_id
      WHERE ${certificatesOfRun(tx, row)} AND sc.last_used_at IS NOT NULL
        AND (cs.security_profile = 3 OR cs.pending_security_profile = 3)
      LIMIT 1
    `;
    if (used != null) return false;
  }
  if (row.progress.switchSentAt != null) {
    await setInstallationProfile(tx, row.station_id, false);
  }
  return true;
}

/**
 * The run that asked for a certificate has ended: a request that still waits for its signature waits
 * for nobody. One that was refused stays for the operator, as without an authority.
 */
async function endRequests(
  tx: postgres.TransactionSql,
  row: Pick<RunRow, 'station_id' | 'requested_at'>,
): Promise<void> {
  if (row.requested_at == null) return;
  await tx`
    UPDATE pki_csr_requests SET status = 'expired', completed_at = now(), updated_at = now()
    WHERE station_id = ${row.station_id} AND certificate_type = ${CERTIFICATE_TYPE}
      AND status = 'pending' AND refusal IS NULL AND updated_at >= ${row.requested_at}
  `;
}

class StillUsedError extends Error {}

/** Ends a run. False when the station uses its certificate after all, or another worker has it. */
async function finish(
  sql: postgres.Sql,
  row: RunRow,
  decision: InstallDecision,
  now: Date,
  certificateId: number | null,
  log: InstallLogger,
): Promise<boolean> {
  try {
    const saved = await sql.begin(async (tx) => {
      const ended = await saveDecision(tx, row, decision, now, certificateId);
      if (ended != null && decision.next === 'failed') await endRequests(tx, row);
      if (ended != null && decision.takeBack) {
        const taken = await takeBack(tx, row, 'installation_failed');
        if (!taken) throw new StillUsedError();
      }
      return ended;
    });
    if (saved == null) return false;
  } catch (err) {
    if (!(err instanceof StillUsedError)) throw err;
    log.info({ installId: row.id }, 'The station uses the new certificate: the run goes on');
    await release(sql, row, '5 seconds');
    return false;
  }
  await auditEnd(row, decision.next, decision.reason, log);
  log.info(
    { installId: row.id, stationId: row.station_id, state: decision.next, reason: decision.reason },
    'Certificate installation ended',
  );
  return true;
}

const STATION_AUDIT = { table: stationAuditLog, idColumn: 'station_id' };

/** The audit row of a run that ended. */
const endOf = (
  row: Pick<RunRow, 'id' | 'station_id'>,
  state: InstallState,
  reason: string | null,
) =>
  ({
    entityId: row.station_id,
    entityIdSnapshot: row.station_id,
    action: 'updated',
    actor: 'system',
    actorLabel: AUDIT_LABEL,
    after: { certificateInstallation: state, ...(reason != null ? { reason } : {}) },
    notes: `Certificate installation ${row.id} ended: ${state}`,
  }) as const;

async function auditEnd(
  row: Pick<RunRow, 'id' | 'station_id'>,
  state: InstallState,
  reason: string | null,
  log: InstallLogger,
): Promise<void> {
  await writeAudit(STATION_AUDIT, endOf(row, state, reason), undefined, log);
}

/** Frees a run for the next tick. */
async function release(sql: Sql, row: RunRow, wait: string): Promise<void> {
  await sql`
    UPDATE certificate_installs
    SET lease_until = NULL, next_action_at = now() + ${wait}::interval, updated_at = now()
    WHERE id = ${row.id} AND version = ${row.version}
      AND state NOT IN ('done', 'failed', 'cancelled')
  `;
}

/** Stores what a command did so far, before it goes on. */
async function note(
  sql: Sql,
  row: RunRow,
  change: { progress?: InstallProgress; previousPriority?: string; slot?: number },
): Promise<void> {
  const [kept] = await sql`
    UPDATE certificate_installs SET
      progress = COALESCE(${change.progress == null ? null : sql.json(change.progress)}, progress),
      previous_network_priority = COALESCE(${change.previousPriority ?? null}, previous_network_priority),
      network_slot = COALESCE(${change.slot ?? null}, network_slot),
      updated_at = now()
    WHERE id = ${row.id} AND version = ${row.version}
      AND state NOT IN ('done', 'failed', 'cancelled')
    RETURNING id
  `;
  if (kept == null) throw new RunLostError();
}

type Outcome = Omit<CommandAnswer, 'command'>;
const accepted: Outcome = { outcome: 'accepted', detail: null };

/** What the station said to a request that carries a `status`. */
function statusOutcome(result: CommandResult): Outcome {
  const outcome = commandOutcome(result);
  if (outcome !== 'accepted') return { outcome, detail: result.error ?? null };
  const { status, statusInfo } = (result.response ?? {}) as {
    status?: string;
    statusInfo?: { reasonCode?: string; additionalInfo?: string };
  };
  if (status === 'Accepted') return accepted;
  const detail = [status, statusInfo?.reasonCode, statusInfo?.additionalInfo].filter(
    (part) => part != null && part !== '',
  );
  return {
    outcome: status === 'NotImplemented' ? 'not_supported' : 'refused',
    detail: detail.length > 0 ? detail.join(': ') : null,
  };
}

/** What a failed command means. The station may have stored a profile before an InternalError. */
export function failedOutcome(
  command: InstallCommand,
  result: CommandResult,
): CommandAnswer['outcome'] {
  const outcome = commandOutcome(result);
  const unsure = command === 'switch_profile' && changeOutcome(result) === 'unknown';
  return unsure && outcome === 'refused' ? 'no_answer' : outcome;
}

/** The DataTransfer answers that leave no doubt: a controller that does not know it did nothing. */
const SURE_TRANSFERS = new Set(['Accepted', 'Rejected', 'UnknownMessageId', 'UnknownVendorId']);

/** The same for a Local Controller, which gets the switch as a DataTransfer. */
export function controllerSwitchOutcome(result: CommandResult): Outcome {
  if (commandOutcome(result) !== 'accepted') {
    return { outcome: failedOutcome('switch_profile', result), detail: result.error ?? null };
  }
  const { status } = (result.response ?? {}) as { status?: string };
  const answer = statusOutcome(result);
  return SURE_TRANSFERS.has(status ?? '') ? answer : { ...answer, outcome: 'no_answer' };
}

/** Sends one command of a run and says what came of it. */
async function execute(
  sql: postgres.Sql,
  row: RunRow,
  context: Context,
  command: InstallCommand,
  log: InstallLogger,
): Promise<CommandAnswer> {
  // The lease holds longer than one command can take, so no other worker sends meanwhile (S10).
  const send: SendCommand = async (stationOcppId, action, payload, version) => {
    const [mine] = await sql`
      UPDATE certificate_installs SET lease_until = now() + ${LEASE}::interval
      WHERE id = ${row.id} AND version = ${row.version} AND lease_until > now()
        AND state NOT IN ('done', 'failed', 'cancelled')
      RETURNING id
    `;
    if (mine == null) throw new RunLostError();
    return sendOcppCommandAndWait(stationOcppId, action, payload, version, { noQueue: true });
  };
  try {
    return { command, ...(await COMMANDS[command]({ sql, row, context, send, log })) };
  } catch (err) {
    if (err instanceof StationRefusedError) {
      return { command, outcome: 'refused', detail: err.message };
    }
    if (err instanceof StationCommandFailedError) {
      return { command, outcome: failedOutcome(command, err.result), detail: err.message };
    }
    // The station did not report what the switch needs: nothing was changed on it.
    if (err instanceof AppError) return { command, outcome: 'refused', detail: err.message };
    throw err;
  }
}

export interface CommandContext {
  sql: postgres.Sql;
  row: RunRow;
  context: Context;
  send: SendCommand;
  log: InstallLogger;
}

const COMMANDS: Record<InstallCommand, (c: CommandContext) => Promise<Outcome>> = {
  check_support: ({ sql, context, send }) => askSupport(sql, context, send),

  async set_organization({ context, send }) {
    const { station, authority } = context;
    const variable = stationProtocolOf(station) === 'ocpp1.6' ? 'CpoName' : 'OrganizationName';
    await setStationVariable(
      station,
      'SecurityCtrlr',
      variable,
      authority?.organizationName ?? '',
      { send },
    );
    return accepted;
  },

  async check_roots({ row, context, send }) {
    const none = { listed: false, server: false, authority: false };
    if (row.progress.support?.listsRoots === false) return { ...accepted, roots: none };
    const { result, entries } = await listInstalledRoots(context.station, send);
    const outcome = commandOutcome(result);
    if (outcome === 'refused' || outcome === 'not_supported') return { ...accepted, roots: none };
    if (outcome !== 'accepted') return { outcome, detail: result.error ?? null };
    // The OCPP server has noted the list for `rootState` before it passed the answer on.
    const has = (pem: string | null | undefined): boolean =>
      pem != null && listsRoot(entries ?? [], pem);
    return {
      ...accepted,
      roots: {
        listed: true,
        server: has(context.serverRootPem),
        authority: has(context.authority?.rootPem),
        next: has(context.nextRoot?.certificate),
        gateway: has(context.gatewayRootPem),
      },
    };
  },

  install_server_root: ({ context, send }) =>
    installRoot(context.station, context.serverRootPem, send),
  install_authority_root: ({ context, send }) =>
    installRoot(context.station, context.authority?.rootPem ?? null, send),

  install_gateway_root: ({ context, send }) =>
    installRoot(context.station, context.gatewayRootPem, send),

  async install_next_root({ sql, row, context, send }) {
    // The station may lose the root of its connection to this one: from here on it may be gone.
    if (await carIsThere(sql, row)) return NOT_SENT;
    // Removed or cancelled since the decision: a change that began before this one is over by then.
    const wanted = async (tx: Sql): Promise<boolean> => {
      const rows = await tx`
        SELECT 1 FROM charger_server_roots r JOIN certificate_batches b ON b.server_root_id = r.id
        WHERE b.id = ${row.batch_id} AND ${ROOT_WANTED(tx)} FOR SHARE
      `;
      return rows.length > 0;
    };
    if (!(await startChange(sql, row, row.progress, { only: wanted }))) return HELD;
    return installRoot(context.station, context.nextRoot?.certificate ?? null, send);
  },

  async restart_for_root({ sql, row, context, send }) {
    if (await carIsThere(sql, row)) return NOT_SENT;
    if (!(await startChange(sql, row, row.progress))) return HELD;
    await resetStation(context.station, 'OnIdle', send);
    return accepted;
  },

  async request_certificate({ sql, row, context, send }) {
    const { station } = context;
    // A station on profile 3 uses its new certificate at once: from here on it may be gone. One that
    // is signed by hand comes later (`send_certificate`).
    if (station.securityProfile === 3 && context.facts.authority?.signsByHand !== true) {
      if (await carIsThere(sql, row)) return NOT_SENT;
      if (!(await startChange(sql, row, row.progress))) return HELD;
    }
    return statusOutcome(
      stationProtocolOf(station) === 'ocpp1.6'
        ? await send(station.stationId, 'ExtendedTriggerMessage', {
            requestedMessage: 'SignChargePointCertificate',
          })
        : await send(station.stationId, 'TriggerMessage', {
            requestedMessage: 'SignChargingStationCertificate',
          }),
    );
  },

  async send_certificate({ sql, row, context, send }) {
    const { station, facts } = context;
    // Signed by hand and sent for the first time: a station on profile 3 changes to it now.
    if (station.securityProfile === 3 && facts.certificate?.sent === false) {
      if (await carIsThere(sql, row)) return NOT_SENT;
      if (!(await startChange(sql, row, row.progress))) return HELD;
    }
    // The same certificate, as the station's request asked for it (A02.FR.25). A repeat counts:
    // a station may refuse one it has installed already.
    const [request] = await sql<{ chain: string; request_id: number | null }[]>`
      UPDATE station_certificates sc SET sent_count = sc.sent_count + 1, updated_at = now()
      FROM pki_csr_requests r
      WHERE sc.id = ${facts.certificate?.id ?? null} AND r.station_id = sc.station_id
        AND position(sc.certificate IN r.signed_certificate_chain) > 0
      RETURNING r.signed_certificate_chain AS chain, r.request_id
    `;
    if (request == null) return { outcome: 'refused', detail: 'The signed chain is not stored' };
    return statusOutcome(
      await send(station.stationId, 'CertificateSigned', {
        certificateChain: request.chain,
        certificateType: CERTIFICATE_TYPE,
        ...(request.request_id != null ? { requestId: request.request_id } : {}),
      }),
    );
  },

  switch_profile: switchProfile,

  async restart({ sql, row, context, send }) {
    if (!(await mayInterrupt(sql, row, true))) return NOT_SENT;
    if (!(await startChange(sql, row, row.progress))) return HELD;
    await resetStation(context.station, 'OnIdle', send);
    return accepted;
  },

  async restore_profile({ row, context, send }) {
    const slots = row.previous_network_priority?.split(',') ?? [];
    if (slots.length === 0) return accepted;
    await sendNetworkPriority(context.station, slots, context.station.securityProfile, send);
    return accepted;
  },

  async close_connection({ sql, row, context, log }) {
    if (await carIsThere(sql, row)) return NOT_SENT;
    if (!(await startChange(sql, row, row.progress))) return HELD;
    await publishStationDisconnect(getPubSub(), context.station.stationId, log);
    return accepted;
  },
};

/** Asks the station and keeps its answer; one that did not come changes nothing. */
async function askSupport(sql: Sql, context: Context, send: SendCommand): Promise<CommandAnswer> {
  const answer = await checkCertificateSupport(context.station, context.servedHosts, send);
  if (answer.outcome === 'accepted' || answer.outcome === 'not_supported') {
    const supported = answer.outcome === 'accepted';
    await sql`
      UPDATE charging_stations
      SET certificate_support = ${supported ? 'supported' : 'not_supported'},
          certificate_support_reason = ${supported ? null : 'not_supported'},
          certificate_support_checked_at = now()
      WHERE id = ${context.station.id}
    `;
  }
  return answer;
}

const NOT_SENT: Outcome = { outcome: 'not_sent', detail: null };
const HELD: Outcome = { outcome: 'held', detail: null };

/** The root `r` may still go out for its batch `b`. */
const ROOT_WANTED = (sql: Sql) => sql`(r.removed_at IS NULL AND b.status <> 'cancelled')`;

/**
 * The moment a station is told to change: through the gate, and noted, together. One that holds its
 * place passes; one that gave it back takes a new one. False when the gate closed since the
 * decision; then nothing goes to the station.
 */
async function startChange(
  sql: postgres.Sql,
  row: RunRow,
  progress: InstallProgress,
  {
    only,
    also,
  }: {
    only?: (tx: Sql) => Promise<boolean>;
    also?: (tx: postgres.TransactionSql) => Promise<unknown>;
  } = {},
): Promise<boolean> {
  return sql.begin(async (tx) => {
    if (only != null && !(await only(tx))) return false;
    const { released, ...rest } = progress;
    const holds = progress.changing != null && released == null;
    if (!holds && !(await passGate(tx, row))) return false;
    const changing = holds ? progress.changing : new Date().toISOString();
    await note(tx, row, { progress: { ...rest, ...(changing == null ? {} : { changing }) } });
    await also?.(tx);
    return true;
  });
}

/** A car that came since the decision, some milliseconds ago (S7). */
async function carIsThere(sql: Sql, row: RunRow): Promise<boolean> {
  const [station] = await sql`
    SELECT 1 FROM charging_stations cs WHERE cs.id = ${row.station_id} AND ${charges(sql)}
  `;
  return station != null;
}

/**
 * The last look before a command that interrupts the station: no car (S7), the certificate still
 * accepted and, for a restart, profile 3 still pending. The facts of the decision are some
 * milliseconds old. False leaves it to the next decision.
 */
async function mayInterrupt(sql: Sql, row: RunRow, pending: boolean): Promise<boolean> {
  const [station] = await sql`
    SELECT 1 FROM charging_stations cs
    WHERE cs.id = ${row.station_id} AND (${!pending} OR cs.pending_security_profile = 3)
      AND NOT ${charges(sql)}
      AND EXISTS (
        SELECT 1 FROM station_certificates sc
        JOIN charger_certificate_authorities a ON a.id = sc.authority_id
        WHERE ${certificatesOfRun(sql, row)} AND sc.status = 'active' AND a.status <> 'removed'
      )
  `;
  return station != null;
}

async function installRoot(
  station: SwitchStation,
  pem: string | null,
  send: SendCommand,
): Promise<Outcome> {
  if (pem == null) return { outcome: 'refused', detail: 'The root is not known' };
  const limit = MAX_ROOT_LENGTH[stationProtocolOf(station)];
  if (pem.length > limit) {
    return { outcome: 'refused', detail: `The root is longer than ${String(limit)} characters` };
  }
  return statusOutcome(
    await send(station.stationId, 'InstallCertificate', {
      certificateType: CSMS_ROOT,
      certificate: pem,
    }),
  );
}

/**
 * Tells the station to use security profile 3. The CSMS accepts it before the station can hear of
 * it, and the old priority list is stored before it changes, so the old way in stays open and can
 * be written back (S2). A repeat finds what an earlier try did. Exported for its tests.
 */
export async function switchProfile({
  sql,
  row,
  context,
  send,
  log,
}: CommandContext): Promise<Outcome> {
  const { station, facts } = context;
  const open = async (progress: InstallProgress): Promise<boolean> => {
    // Together, or neither: a run an operator cancelled meanwhile leaves nothing open.
    const opened = await startChange(
      sql,
      row,
      { ...progress, prioritySent: true },
      {
        also: (tx) => setInstallationProfile(tx, station.id, true),
      },
    );
    if (opened && progress.prioritySent !== true) await logSwitch(sql, station, log);
    return opened;
  };
  if (facts.station.controller) {
    // The CSMS lets it in with the certificate from here on.
    if (!(await open(row.progress))) return HELD;
    return controllerSwitchOutcome(
      await send(station.stationId, 'DataTransfer', {
        vendorId: LOCAL_CONTROLLER_VENDOR_ID,
        messageId: USE_CERTIFICATE_MESSAGE_ID,
      }),
    );
  }
  if (facts.station.protocol === 'ocpp1.6') {
    // The station disconnects on it, some restart: a car may have come since the decision.
    if (!(await mayInterrupt(sql, row, false))) return NOT_SENT;
    if (!(await open(row.progress))) return HELD;
    await sendSecurityProfile16(station, 3, send);
    return accepted;
  }
  const options = {
    tlsUrl: facts.server.tlsUrl,
    ocppInterface: row.ocpp_interface ?? undefined,
    // Behind something that ends TLS a client certificate never reaches the OCPP server.
    // The connection the CSMS sees of one behind a controller is the controller's.
    otherAddress: facts.station.connectedTls !== true || facts.station.member,
  };
  const read =
    facts.station.protocol === 'ocpp2.0.1'
      ? await networkProfile201(station, 3, ocpp201NetworkTarget(station, 3, options), send)
      : await networkProfile21(station, 3, undefined, options, send);
  // An earlier try got the list through and lost the answer.
  const earlier = row.network_slot == null ? null : String(row.network_slot);
  if (earlier != null && read.slots[0] === earlier) return accepted;
  const plan = { ...read, slot: row.network_slot ?? read.slot };
  await note(sql, row, { previousPriority: plan.slots.join(','), slot: plan.slot });
  await sendNetworkProfile(station, plan, send);
  // The profile took up to two minutes to write: a car may have come since the decision.
  if (!(await mayInterrupt(sql, row, false))) return NOT_SENT;
  if (!(await open(row.progress))) return HELD;
  await sendNetworkPriority(station, [String(plan.slot), ...plan.slots], 3, send);
  return accepted;
}

/** The Security Event Log of the station shows the switch, as one an operator makes. */
async function logSwitch(sql: Sql, station: SwitchStation, log: InstallLogger): Promise<void> {
  try {
    await sql`
      INSERT INTO connection_logs (station_id, event, metadata)
      VALUES (${station.id}, 'security_profile_change_sent',
              ${sql.json({ fromProfile: station.securityProfile, toProfile: 3 })})
    `;
  } catch (err) {
    log.warn({ err, stationId: station.id }, 'Failed to write connection_logs row');
  }
}

/** Runs one claimed run until it waits or ends. */
async function advance(
  sql: postgres.Sql,
  claimed: RunRow,
  log: InstallLogger,
  signal: AbortSignal | undefined,
): Promise<void> {
  let row = claimed;
  let answer: CommandAnswer | null = null;
  for (let steps = 0; steps < MAX_STEPS; steps++) {
    // A command noted what it did: the row is read again, at the version this worker holds.
    const [current] = await sql<RunRow[]>`
      SELECT * FROM certificate_installs WHERE id = ${row.id} AND version = ${row.version}
    `;
    if (current == null) return;
    row = current;
    // This worker stops: between two commands the run goes to another one.
    if (signal?.aborted === true && answer == null) return release(sql, row, '0 seconds');
    const context = await readContext(sql, row);
    if (context == null) return;
    const facts = { ...context.facts, answer };
    let decision =
      context.nextRoot == null
        ? advanceInstall(runOf(row), facts, context.now)
        : advanceRootInstall(runOf(row), { ...facts, root: context.nextRoot }, context.now);
    if (signal?.aborted === true && decision.send != null) {
      // The answer is stored, the next command is left to the worker that goes on: neither its
      // marks nor the time of a restart that never went out.
      decision = {
        ...decision,
        send: null,
        tries: decision.tries - 1,
        restartSentAt: dateOrNull(row.restart_sent_at),
        nextActionAt: context.now,
      };
    }
    const certificateId =
      row.kind === 'server_root'
        ? null
        : (signedInWith(row.progress, context.facts) ?? context.facts.certificate?.id ?? null);
    if (decision.nextActionAt == null) {
      const ended = await finish(sql, row, decision, context.now, certificateId, log);
      if (ended) announceCertificateChange(row.station_id, context.siteId);
      return;
    }
    const saved = await saveDecision(sql, row, decision, context.now, certificateId);
    if (saved == null) return;
    if (saved.state !== row.state || saved.reason !== row.reason) {
      announceCertificateChange(row.station_id, context.siteId);
    }
    row = saved;
    if (decision.send != null) {
      answer = await execute(sql, row, context, decision.send, log);
    } else if (decision.nextActionAt > context.now) {
      return;
    } else {
      answer = null;
    }
  }
  log.warn(
    { installId: row.id, state: row.state },
    'Certificate installation paused: too many steps',
  );
  await release(sql, row, '30 seconds');
}

/** The open run of a station: while there is one, nothing else changes its security profile. */
export async function openCertificateInstall(
  sql: Sql,
  stationDbId: string,
): Promise<string | null> {
  const [run] = await sql<{ id: string }[]>`
    SELECT id FROM certificate_installs
    WHERE station_id = ${stationDbId} AND state NOT IN ('done', 'failed', 'cancelled')
  `;
  return run?.id ?? null;
}

/** What the CSMS sees of a station that has no run: the facts of a run that would start now. */
async function contextWithoutRun(sql: Sql, stationId: string): Promise<Context | null> {
  return readContext(sql, {
    kind: 'install',
    station_id: stationId,
    progress: {},
    requested_at: null,
    batch_id: null,
    group_number: null,
    ocpp_interface: null,
    started_by: 'operator',
  });
}

export interface InstallStart {
  stationId: string;
  siteId: string | null;
  /** What keeps a run from starting; null when it may. */
  problem: FailureReason | null;
  securityProfile: number;
  protocol: InstallFacts['station']['protocol'];
  online: boolean;
  charging: boolean;
  /** OCPP 2.0.1 before the switch: the operator names the network interface. */
  needsInterface: boolean;
  /** Connected now over TLS to the OCPP server: it has checked the server certificate. */
  trustsServer: boolean;
}

/**
 * Whether a run can start on these stations now, by the one function every start asks
 * (`startObstacle`). What the station itself said about certificates is not part of it
 * (`charging_stations.certificate_support`). A station that does not exist is left out.
 */
export async function readInstallStarts(sql: Sql, stationIds: string[]): Promise<InstallStart[]> {
  if (stationIds.length === 0) return [];
  const stations = await readStations(sql, stationIds);
  const setup = await readSetup(sql, stations);
  const address = await addressProblemFor(setup, stations);
  const roots = await readStationRoots(sql, stations, setup);
  return stations.map((row) => {
    const { station, ...facts } = stationFacts(row, setup, address, roots.get(row.id));
    return {
      stationId: row.id,
      siteId: row.site_id,
      problem: startObstacle({ station, ...facts }),
      securityProfile: station.securityProfile,
      protocol: station.protocol,
      online: station.online,
      charging: station.charging,
      needsInterface: station.protocol === 'ocpp2.0.1' && station.securityProfile < 3,
      trustsServer: station.online && station.connectedTls === true,
    };
  });
}

/** The same for a root the operator added (`rootObstacle`). */
export async function readRootStarts(
  sql: Sql,
  stationIds: string[],
  rootFor: RootFor,
): Promise<Omit<InstallStart, 'siteId' | 'protocol' | 'trustsServer'>[]> {
  if (stationIds.length === 0) return [];
  const stations = await readStations(sql, stationIds);
  const setup = await readSetup(sql, stations);
  const roots = await readStationRoots(sql, stations, setup);
  return stations.map((row) => {
    const facts = stationFacts(row, setup, null, roots.get(row.id));
    return {
      stationId: row.id,
      problem: rootObstacle(facts, { rootFor }),
      securityProfile: facts.station.securityProfile,
      needsInterface: false,
      online: facts.station.online,
      charging: facts.station.charging,
    };
  });
}

/** Whether an operator can start a run on the station now; null for an unknown station. */
export async function readInstallStart(sql: Sql, stationId: string): Promise<InstallStart | null> {
  return (await readInstallStarts(sql, [stationId]))[0] ?? null;
}

/** Asks a connected station again whether it can take a certificate (Check Again). */
export async function checkStationCertificateSupport(
  sql: Sql,
  stationId: string,
): Promise<CommandAnswer['outcome'] | null> {
  const context = await contextWithoutRun(sql, stationId);
  if (context == null) return null;
  if (!context.facts.station.online) return 'offline';
  const { outcome } = await askSupport(sql, context, (id, action, payload, version) =>
    sendOcppCommandAndWait(id, action, payload, version, { noQueue: true }),
  );
  announceCertificateChange(stationId, context.siteId);
  return outcome;
}

/** How long Allow Expired Certificate opens the door. */
const EXPIRED_ALLOWED_FOR = '7 days';

/**
 * Lets a charger in with its ended certificate for 7 days, only to renew it, and opens that renewal
 * (an open run goes on). Only the certificate it used last, and only one of an authority of the
 * CSMS. Returns that certificate and the end; null when there is no such certificate.
 */
export async function allowExpiredCertificate(
  sql: postgres.Sql,
  stationId: string,
  userId: string | null,
): Promise<{ certificateId: number; until: Date } | null> {
  const allowed = await sql.begin(async (tx) => {
    // As Revoke Certificate: one of the two comes first.
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`charger-certificate:${stationId}`}))`;
    const [row] = await tx<{ id: number; until: Time }[]>`
      UPDATE station_certificates sc
      SET expired_allowed_until = now() + ${EXPIRED_ALLOWED_FOR}::interval, updated_at = now()
      FROM charging_stations cs, charger_certificate_authorities a
      WHERE cs.id = ${stationId} AND cs.security_profile = 3
        AND a.id = sc.authority_id AND a.status <> 'removed'
        AND sc.valid_to <= now()
        AND sc.id = (
          SELECT last.id FROM station_certificates last
          WHERE last.station_id = cs.id AND last.certificate_type = ${CERTIFICATE_TYPE}
            AND last.status <> 'revoked' AND last.last_used_at IS NOT NULL
          ORDER BY last.last_used_at DESC, last.id DESC LIMIT 1
        )
        AND (sc.expired_allowed_until IS NULL OR sc.expired_allowed_until <= now())
      RETURNING sc.id, sc.expired_allowed_until AS until
    `;
    if (row == null) return null;
    await startCertificateInstall(tx, {
      stationId,
      kind: 'renewal',
      startedBy: 'operator',
      userId,
    });
    return { certificateId: row.id, until: dateOf(row.until) };
  });
  return allowed;
}

export interface RevokedCertificate {
  id: number;
  serialNumber: string | null;
  /** What it was before. */
  status: 'active' | 'expired';
}

/**
 * Takes every certificate of the station back, not the newest only: after a renewal the one before
 * stays accepted for a while, and a connection opened with one that has ended may still be open. An open run ends with them, in the same transaction;
 * one that sent the switch already writes the old way in back first and ends by itself. The caller
 * audits the certificates and closes the connection. Returns the revoked certificates.
 */
export async function revokeStationCertificates(
  sql: postgres.Sql,
  stationId: string,
  log: InstallLogger,
): Promise<RevokedCertificate[]> {
  const revocation = await sql.begin((tx) => revokeWithin(tx, stationId));
  await afterRevocation(stationId, revocation, log);
  return revocation.revoked;
}

/** What `revokeWithin` changed, for `afterRevocation`. */
export interface Revocation {
  revoked: RevokedCertificate[];
  /** The run that ended with them. */
  ended: Pick<RunRow, 'id' | 'station_id'> | null;
  siteId: string | null;
}

/** The audit row and the event of a revocation, once it is committed. */
export async function afterRevocation(
  stationId: string,
  { revoked, ended, siteId }: Revocation,
  log: InstallLogger,
): Promise<void> {
  if (ended != null) await auditEnd(ended, 'failed', 'certificate_revoked', log);
  if (ended != null || revoked.length > 0) announceCertificateChange(stationId, siteId);
}

/** `revokeStationCertificates` in a transaction of the caller. */
export async function revokeWithin(
  tx: postgres.TransactionSql,
  stationId: string,
): Promise<Revocation> {
  // A certificate that is being signed is stored first: the signature holds this lock, then the
  // open run (charger-auto-sign.ts, the same order).
  await tx`SELECT pg_advisory_xact_lock(hashtext(${`charger-certificate:${stationId}`}))`;
  const [run] = await tx<RunRow[]>`
      SELECT * FROM certificate_installs
      WHERE station_id = ${stationId} AND state NOT IN ('done', 'failed', 'cancelled')
      FOR UPDATE
    `;
  const after = run == null ? 'goes_on' : onRevocation(run);
  const ends = run != null && after === 'ends';
  if (ends) {
    await tx`
        UPDATE certificate_installs
        SET state = 'failed', state_since = now(), version = version + 1, finished_at = now(),
            next_action_at = NULL, lease_until = NULL, reason = 'certificate_revoked',
            reason_detail = NULL, updated_at = now()
        WHERE id = ${run.id}
      `;
  }
  if (after === 'ends_after_root') {
    // Its worker loses the run, and the next one waits until the command on its way is over (S10).
    await tx`
        UPDATE certificate_installs
        SET progress = progress || '{"endsWith": "certificate_revoked"}'::jsonb,
            version = version + 1, next_action_at = now(), updated_at = now()
        WHERE id = ${run?.id ?? ''}
      `;
  }
  const rows = await tx<RevokedCertificate[]>`
      UPDATE station_certificates sc
      SET status = 'revoked', refused_by_station = false, revoked_at = now(),
          revoked_reason = 'operator', expired_allowed_until = NULL, updated_at = now()
      FROM (
        SELECT id, status FROM station_certificates
        WHERE station_id = ${stationId} AND certificate_type = ${CERTIFICATE_TYPE}
          AND status <> 'revoked'
        FOR UPDATE
      ) old
      WHERE sc.id = old.id
      RETURNING sc.id, sc.serial_number AS "serialNumber", old.status
    `;
  const [station] = await tx<{ site_id: string | null }[]>`
      SELECT site_id FROM charging_stations WHERE id = ${stationId}
    `;
  return {
    revoked: [...rows],
    ended: ends ? run : null,
    siteId: station?.site_id ?? null,
  };
}

/** SQL: a certificate of the station with this id that the sign-in accepts now (`authenticate.ts`). */
const acceptedCertificate = (stationId: string): string => `EXISTS (
    SELECT 1 FROM station_certificates sc
    LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
    WHERE sc.station_id = ${stationId} AND sc.certificate_type = '${CERTIFICATE_TYPE}'
      AND sc.status = 'active' AND NOT sc.refused_by_station
      AND a.status IS DISTINCT FROM 'removed'
      AND (sc.valid_from IS NULL OR sc.valid_from <= now())
      AND (sc.valid_to IS NULL OR sc.valid_to > now())
  )`;

/** What `certificateSignIn` decides from. */
export interface CertificateFacts {
  /** It connects through a Local Controller. */
  member: boolean;
  /** That controller can sign in for it with its own certificate; true for a direct station. */
  relayed: boolean;
  /** The sign-in accepts a certificate of the station itself. */
  accepted: boolean;
  /** The CSMS knows a certificate of it, whatever became of it. */
  known: boolean;
}

/** Whether a station can sign in with a certificate of its own (security profile 3). */
export type CertificateSignIn = 'yes' | 'no' | 'unknown';

/**
 * The one answer to that question. The certificate of a Local Controller proves nothing about its
 * member: the controller relays the password of a member that sent one, and uses its certificate
 * only for a member that came with a certificate. That one may be known to the controller alone.
 */
export function certificateSignInOf(facts: CertificateFacts): CertificateSignIn {
  if (!facts.relayed) return 'no';
  if (facts.accepted) return 'yes';
  return facts.member && !facts.known ? 'unknown' : 'no';
}

export async function certificateSignIn(sql: Sql, stationId: string): Promise<CertificateSignIn> {
  const [row] = await sql<(CertificateFacts & { controller: boolean })[]>`
    SELECT cs.kind = 'local_controller' AS controller,
      cs.local_controller_id IS NOT NULL AS member,
      cs.local_controller_id IS NULL OR EXISTS (
        SELECT 1 FROM charging_stations lc
        WHERE lc.id = cs.local_controller_id AND lc.kind = 'local_controller'
          AND lc.site_id = cs.site_id AND lc.security_profile = 3
          AND lc.onboarding_status <> 'blocked' AND ${sql.unsafe(acceptedCertificate('lc.id'))}
      ) AS relayed,
      ${sql.unsafe(acceptedCertificate('cs.id'))} AS accepted,
      EXISTS (
        SELECT 1 FROM station_certificates sc
        WHERE sc.station_id = cs.id AND sc.certificate_type = ${CERTIFICATE_TYPE}
      ) AS known
    FROM charging_stations cs WHERE cs.id = ${stationId}
  `;
  if (row == null) return 'no';
  // While Local Controllers are off, no controller signs in, for itself or for a member.
  const relayed =
    row.relayed && (!(row.member || row.controller) || (await isLocalControllerEnabled()));
  return certificateSignInOf({ ...row, relayed });
}

/**
 * Whether the station may still switch to security profile 3 by itself: it was told of it, by an
 * installation that did not work or by hand, and may hold a certificate that counts. Taking the
 * profile back shuts it out then. While an installation is open nobody can take it back.
 */
export async function mayStillSwitch(sql: Sql, stationId: string): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM charging_stations cs
    WHERE cs.id = ${stationId} AND ${sql.unsafe(toldOfProfile3Sql('cs'))}
      AND (
        EXISTS (
          SELECT 1 FROM station_certificates sc
          LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
          WHERE sc.station_id = cs.id AND sc.certificate_type = ${CERTIFICATE_TYPE}
            AND a.status IS DISTINCT FROM 'removed' AND sc.status = 'active'
            AND (sc.valid_to IS NULL OR sc.valid_to > now())
        )
        -- A member may have one that only its Local Controller knows.
        OR (cs.local_controller_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM station_certificates sc
          WHERE sc.station_id = cs.id AND sc.certificate_type = ${CERTIFICATE_TYPE}
        ))
      )
  `;
  return rows.length > 0;
}

/** Takes due runs for this worker: at most 20 work at once, over all workers. */
async function claimDue(sql: postgres.Sql): Promise<RunRow[]> {
  return sql.begin(async (tx) => {
    // The count and the claim belong together.
    await tx`SELECT pg_advisory_xact_lock(hashtext('certificate-installs'))`;
    return tx<RunRow[]>`
      WITH open_batches AS MATERIALIZED (${openBatches(tx)})
      UPDATE certificate_installs SET
        lease_until = now() + ${LEASE}::interval, version = version + 1, updated_at = now()
      WHERE id IN (
        SELECT i.id FROM certificate_installs i
        WHERE i.state NOT IN ('done', 'failed', 'cancelled') AND i.next_action_at <= now()
          AND (i.lease_until IS NULL OR i.lease_until <= now())
          -- An operator changes the password or the security profile right now: one after the other.
          AND NOT ${tx.unsafe(securityChangeRunsSql('i.station_id'))}
          -- A run that waits for its station or its group costs nothing until it can start.
          AND (
            i.state <> 'queued' OR i.created_at < now() - interval '30 days'
            OR (
              EXISTS (SELECT 1 FROM charging_stations s WHERE s.id = i.station_id AND s.is_online)
              AND (
                i.batch_id IS NULL OR EXISTS (
                  SELECT 1 FROM open_batches b
                  WHERE b.id = i.batch_id AND b.current_group >= i.group_number
                )
              )
            )
          )
        ORDER BY i.next_action_at
        LIMIT GREATEST(0, ${MAX_INSTALLS_AT_ONCE} - (
          SELECT count(*) FROM certificate_installs h
          WHERE h.state NOT IN ('done', 'failed', 'cancelled') AND h.lease_until > now()
        ))
        FOR UPDATE OF i SKIP LOCKED
      )
      RETURNING *
    `;
  });
}

/** How long one tick goes on taking due runs; the next tick goes on from there. */
const TICK_BUDGET_MS = 20_000;
/** A slow station holds back the next claim no longer than this. */
const NEXT_CLAIM_MS = 250;

/**
 * Moves due runs forward until each waits or ends; returns how many. It takes the next ones while
 * there are any, for 20 seconds at most, so thousands of open runs are all looked at within
 * minutes. The worker calls it every few seconds.
 */
export async function advanceDueInstalls(
  sql: postgres.Sql,
  log: InstallLogger,
  signal?: AbortSignal,
): Promise<number> {
  const until = Date.now() + TICK_BUDGET_MS;
  const working = new Set<Promise<void>>();
  let taken = 0;
  do {
    const runs = await claimDue(sql);
    taken += runs.length;
    for (const row of runs) {
      const work = advanceOne(sql, row, log, signal).finally(() => working.delete(work));
      working.add(work);
    }
    if (runs.length > 0) await settledWithin([...working], NEXT_CLAIM_MS);
    // None due, or 20 at work: the next free place may take one more.
    else if (working.size > 0) await Promise.race(working);
    else break;
  } while (Date.now() < until && signal?.aborted !== true);
  await Promise.all(working);
  return taken;
}

interface LateRow {
  id: string;
  station_id: string;
  site_id: string | null;
  state: 'failed' | 'cancelled';
  progress: InstallProgress;
  security_profile: number;
  connected_security_profile: number | null;
  connected_certificate_id: number | null;
  connected_with_ours: boolean;
  used_certificate_id: number | null;
}

/**
 * A station may switch by itself after its run failed or was cancelled, because the run left it
 * every way in. The last run of a station then becomes `done` by the same proof as an open one
 * (`signedInWith`): the state of the last run is the truth about the station for everything that
 * reads it, and its old certificate is replaced like any other. So nothing may store a total of runs
 * by their result: every count comes from the rows. The worker calls it once a minute.
 */
export async function completeLateInstalls(sql: postgres.Sql, log: InstallLogger): Promise<number> {
  const rows = await sql<LateRow[]>`
    SELECT i.id, i.station_id, cs.site_id, i.state, i.progress, cs.security_profile,
           cs.connected_security_profile, cs.connected_certificate_id,
           ${connectedWithOurs(sql)} AS connected_with_ours,
           (
             SELECT sc.id FROM station_certificates sc
             WHERE sc.station_id = i.station_id AND sc.certificate_type = ${CERTIFICATE_TYPE}
               AND sc.authority_id IS NOT NULL AND sc.created_at >= i.requested_at
               AND sc.last_used_at IS NOT NULL AND sc.status <> 'revoked'
             ORDER BY sc.id DESC LIMIT 1
           ) AS used_certificate_id
    FROM certificate_installs i
    JOIN charging_stations cs ON cs.id = i.station_id AND cs.security_profile = 3
    WHERE i.state IN ('failed', 'cancelled') AND i.kind <> 'server_root' AND NOT EXISTS (
      SELECT 1 FROM certificate_installs newer
      WHERE newer.station_id = i.station_id AND newer.created_at > i.created_at
        AND newer.kind <> 'server_root'
    )
  `;
  let completed = 0;
  for (const row of rows) {
    const certificateId = signedInWith(row.progress, {
      station: {
        securityProfile: row.security_profile,
        connectedSecurityProfile: row.connected_security_profile,
        connectedCertificateId: row.connected_certificate_id,
        connectedWithOurs: row.connected_with_ours,
      },
      certificate:
        row.used_certificate_id == null ? null : { id: row.used_certificate_id, used: true },
    });
    if (certificateId == null) continue;
    const done = await sql`
      UPDATE certificate_installs
      SET state = 'done', state_since = now(), finished_at = now(), version = version + 1,
          reason = ${SIGNED_IN_LATER}, reason_detail = NULL, certificate_id = ${certificateId},
          updated_at = now()
      WHERE id = ${row.id} AND state = ${row.state}
      RETURNING id
    `;
    if (done.length === 0) continue;
    completed += 1;
    announceCertificateChange(row.station_id, row.site_id);
    await auditEnd(row, 'done', SIGNED_IN_LATER, log);
  }
  return completed;
}

/** Waits until all are done, or for `ms`. */
async function settledWithin(work: Promise<void>[], ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([Promise.all(work), late]);
  clearTimeout(timer);
}

async function advanceOne(
  sql: postgres.Sql,
  row: RunRow,
  log: InstallLogger,
  signal: AbortSignal | undefined,
): Promise<void> {
  try {
    await advance(sql, row, log, signal);
  } catch (err) {
    if (err instanceof RunLostError) {
      log.info({ installId: row.id }, 'Certificate installation taken over or cancelled');
      return;
    }
    log.error({ err, installId: row.id }, 'Certificate installation step failed');
    await stepFailed(sql, row.id, log);
  }
}

/** Errors in a row in one state, after which a run ends. */
const MAX_ERRORS = 10;

/**
 * A step ended with an error. The run gives its lease back, so that it holds no place at work, and
 * is looked at again after 1, 2, 4 minutes and so on, at most an hour. After 10 errors in the same
 * state it ends; nothing is taken back, because nobody knows what the station did (S14). One that
 * owes the station the root of its connection goes on every hour (S11).
 */
async function stepFailed(sql: postgres.Sql, id: string, log: InstallLogger): Promise<void> {
  try {
    const goesOn = sql`(errors + 1 < ${MAX_ERRORS} OR progress ? 'owesRoot')`;
    const [run] = await sql<{ id: string; station_id: string; ended: boolean }[]>`
      UPDATE certificate_installs SET
        errors = errors + 1, version = version + 1, lease_until = NULL, updated_at = now(),
        next_action_at = CASE WHEN ${goesOn}
          THEN now() + LEAST(interval '1 minute' * power(2, LEAST(errors, 6)), interval '1 hour') END,
        state = CASE WHEN ${goesOn} THEN state ELSE 'failed' END,
        state_since = CASE WHEN ${goesOn} THEN state_since ELSE now() END,
        finished_at = CASE WHEN ${goesOn} THEN NULL ELSE now() END,
        reason = CASE WHEN ${goesOn} THEN reason ELSE 'step_failed' END
      WHERE id = ${id} AND state NOT IN ('done', 'failed', 'cancelled')
      RETURNING id, station_id, state = 'failed' AS ended
    `;
    if (run?.ended === true) await auditEnd(run, 'failed', 'step_failed', log);
  } catch (err) {
    // The database is gone: the lease ends by itself.
    log.error({ err, installId: id }, 'The error of a certificate installation was not stored');
  }
}

type CancelRow = RunRow & { may_use: boolean; site_id: string | null };

const cancelRows = (tx: postgres.TransactionSql) => tx`
  SELECT i.*, cs.site_id, cs.security_profile = 3 OR i.progress ? 'mayHoldProfile'
    OR (cs.pending_security_profile IS NOT DISTINCT FROM 3 AND NOT i.progress ? 'switchSentAt')
    AS may_use
  FROM certificate_installs i JOIN charging_stations cs ON cs.id = i.station_id
`;

async function cancelRun(tx: postgres.TransactionSql, row: CancelRow): Promise<void> {
  await tx`
    UPDATE certificate_installs
    SET state = 'cancelled', state_since = now(), version = version + 1, finished_at = now(),
        next_action_at = NULL, lease_until = NULL, reason = NULL, updated_at = now()
    WHERE id = ${row.id}
  `;
  await endRequests(tx, row);
  if (!row.may_use) await takeBack(tx, row, 'installation_cancelled');
}

/**
 * Cancels a run before the switch. A certificate the station may use without another word (a
 * renewal on profile 3 that was sent, or an installation on a station that may hold profile 3 from
 * before) stays accepted (S3); any other one is taken back.
 */
export async function cancelCertificateInstall(
  sql: postgres.Sql,
  id: string,
  log: InstallLogger,
): Promise<'cancelled' | 'too_late' | 'not_found'> {
  const result = await sql.begin(async (tx) => {
    const [row] = await tx<CancelRow[]>`${cancelRows(tx)} WHERE i.id = ${id} FOR UPDATE OF i`;
    if (row == null) return 'not_found' as const;
    if (!cancellable(row)) return 'too_late' as const;
    await cancelRun(tx, row);
    return row;
  });
  if (typeof result === 'string') return result;
  announceCertificateChange(result.station_id, result.site_id);
  await auditEnd(result, 'cancelled', null, log);
  return 'cancelled';
}

interface ReplacedRow {
  install_id: string;
  station_id: string;
  old_id: number;
  serial_number: string | null;
  replaced_at: Time;
  old_last_used_at: Time | null;
  new_last_used_at: Time | null;
  old_connected: boolean;
  sign_ins: { certificate: 'old' | 'new'; at: string }[];
  now: Time;
}

/**
 * Goes through the certificates stations replaced (`replacedCertificate`): revokes those the
 * station threw away, each with an audit row, and marks the run of a station that changes back and
 * forth between its old and its new one, once, with a row in the Security Event Log. The run stays
 * `done`; its reason says it. Returns how many it revoked.
 */
export async function revokeReplacedCertificates(
  sql: postgres.Sql,
  log: InstallLogger,
): Promise<number> {
  const rows = await sql<ReplacedRow[]>`
    SELECT i.id AS install_id, i.station_id, old.id AS old_id, old.serial_number,
           i.finished_at AS replaced_at, old.last_used_at AS old_last_used_at,
           new.last_used_at AS new_last_used_at, now() AS now,
           COALESCE(cs.connected_certificate_id = old.id, false) AS old_connected,
           (
             SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'certificate',
               CASE WHEN l.metadata ->> 'clientCertificateId' = old.id::text THEN 'old' ELSE 'new' END,
               'at', l.created_at)), '[]'::jsonb)
             FROM connection_logs l
             WHERE l.station_id = i.station_id AND l.event = 'connected'
               AND l.created_at > i.finished_at
               AND l.metadata ->> 'clientCertificateId' IN (old.id::text, new.id::text)
           ) AS sign_ins
    FROM (
      SELECT DISTINCT ON (station_id) id, station_id, certificate_id, finished_at
      FROM certificate_installs WHERE state = 'done' AND kind <> 'server_root'
      ORDER BY station_id, finished_at DESC
    ) i
    JOIN station_certificates new ON new.id = i.certificate_id AND new.status = 'active'
    JOIN station_certificates old ON old.station_id = i.station_id AND old.id <> new.id
      AND old.certificate_type = ${CERTIFICATE_TYPE} AND old.status = 'active'
      AND old.created_at < new.created_at
    JOIN charging_stations cs ON cs.id = i.station_id
  `;
  let revoked = 0;
  for (const row of rows) {
    const decision = replacedCertificate({
      replacedAt: dateOf(row.replaced_at),
      signIns: row.sign_ins.map(({ certificate, at }) => ({ certificate, at: new Date(at) })),
      oldLastUsedAt: dateOrNull(row.old_last_used_at),
      newLastUsedAt: dateOrNull(row.new_last_used_at),
      oldConnected: row.old_connected,
      now: dateOf(row.now),
    });
    if (decision === 'revoke' && (await revokeReplaced(sql, row, log))) revoked += 1;
    if (decision === 'alternating') await markAlternating(sql, row, log);
  }
  return revoked;
}

/** Revokes a replaced certificate, unless the station used it since the decision. */
async function revokeReplaced(
  sql: postgres.Sql,
  row: ReplacedRow,
  log: InstallLogger,
): Promise<boolean> {
  const done = await sql`
    UPDATE station_certificates
    SET status = 'revoked', refused_by_station = false, revoked_at = now(),
        revoked_reason = 'replaced', updated_at = now()
    WHERE id = ${row.old_id} AND status = 'active'
      AND (last_used_at IS NULL OR last_used_at <= ${row.now})
      AND NOT EXISTS (
        SELECT 1 FROM charging_stations cs
        WHERE cs.id = ${row.station_id} AND cs.connected_certificate_id = ${row.old_id}
      )
    RETURNING id
  `;
  if (done.length === 0) return false;
  await writeAudit(
    { table: certificateAuditLog, idColumn: 'certificate_id' },
    {
      entityId: String(row.old_id),
      entityIdSnapshot: String(row.old_id),
      action: 'certificate_revoked',
      actor: 'system',
      actorLabel: AUDIT_LABEL,
      before: { status: 'active' },
      after: { status: 'revoked' },
      facts: {
        reason: 'replaced',
        stationId: row.station_id,
        serialNumber: row.serial_number,
        certificateInstallation: row.install_id,
      },
    },
    undefined,
    log,
  );
  return true;
}

async function markAlternating(
  sql: postgres.Sql,
  row: ReplacedRow,
  log: InstallLogger,
): Promise<void> {
  // One statement: the run is marked once, and its log row goes with it.
  const marked = await sql`
    WITH marked AS (
      UPDATE certificate_installs SET reason = ${ALTERNATING}, updated_at = now()
      WHERE id = ${row.install_id} AND reason IS DISTINCT FROM ${ALTERNATING}
      RETURNING station_id
    )
    INSERT INTO connection_logs (station_id, event, metadata)
    SELECT station_id, ${ALTERNATING}, ${sql.json({
      installId: row.install_id,
      oldCertificateId: row.old_id,
    })}
    FROM marked
    RETURNING id
  `;
  if (marked.length === 0) return;
  log.warn(
    { stationId: row.station_id, certificateId: row.old_id, installId: row.install_id },
    'A station changes back and forth between its old and its new certificate: a faulty station, or a copy of the old one is in use',
  );
}

/** How long a finished run stays: longer than a certificate is valid, for a year of history. */
const FINISHED_KEPT_FOR = '400 days';

/**
 * Deletes the runs that finished 400 days ago. What a decision still reads stays: the newest run of a
 * station (of certificates and of roots, each), its newest one that brought something, and a lost one
 * that still holds the others back because nobody excused it.
 */
export async function pruneCertificateInstalls(sql: postgres.Sql): Promise<number> {
  const deleted = await sql`
    DELETE FROM certificate_installs old
    WHERE old.state IN ('done', 'failed', 'cancelled')
      AND old.finished_at < now() - ${FINISHED_KEPT_FOR}::interval
      AND old.id NOT IN (
        SELECT DISTINCT ON (station_id, kind = 'server_root') id FROM certificate_installs
        ORDER BY station_id, kind = 'server_root', created_at DESC, id DESC
      )
      AND old.id NOT IN (
        SELECT DISTINCT ON (station_id, kind = 'server_root') id FROM certificate_installs
        WHERE state = 'done'
        ORDER BY station_id, kind = 'server_root', created_at DESC, id DESC
      )
      AND old.id NOT IN (SELECT l.id FROM (${sql.unsafe(LOST_RUNS_SQL)}) l)
  `;
  return deleted.count;
}
