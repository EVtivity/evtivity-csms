// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The roots an operator adds for the chargers: of the next server certificate, or of a gateway. The
// only writer of charger_server_roots, and of what is noted about the roots of a station. Whether a
// charger has a root says `rootState` alone, never a row of `station_certificates`.

import { X509Certificate } from 'node:crypto';
import type postgres from 'postgres';
import { certificateAuditLog, writeAudit } from '@evtivity/database';
import { createLogger, generateId } from '@evtivity/lib';
import { LC_CSMS_ROOT_CA_SETTING_KEY } from '@evtivity/lib/local-controller-setup-code';
import { authorityRoot, listedHash, listsRoot, rootFit } from './charger-roots.js';
import type { CertificateHash } from './charger-roots.js';
import { inTransaction } from './in-transaction.js';
import type { RootFor } from './root-install-step.js';
import { checkedOnSite, rootState } from './root-state.js';
import type { RootState } from './root-state.js';
import { insertStationCertificate } from './station-certificate-row.js';

type Sql = postgres.Sql | postgres.TransactionSql;

const logger = createLogger('charger-server-roots');

const CSMS_ROOT = 'CSMSRootCertificate';
/** InstallCertificateRequest.certificate on OCPP 1.6 and 2.0.1. */
const MAX_LENGTH = 5500;

export const SERVER_ROOT_PROBLEMS = [
  'unreadable',
  'not_a_root',
  'not_valid_yet',
  'ended',
  'key_not_accepted',
  'too_long',
] as const;
export type ServerRootProblem = (typeof SERVER_ROOT_PROBLEMS)[number];

export interface CheckedRoot {
  certificate: string;
  fingerprint: string;
  subject: string;
  validTo: Date;
}

/** The roots of a station change now, or may have: whatever it listed before says nothing any more. */
export async function noteRootsChanged(sql: Sql, stationOcppId: string): Promise<void> {
  await sql`
    UPDATE charging_stations SET roots_changed_at = now() WHERE station_id = ${stationOcppId}
  `;
}

/** The CSMS asks the station for a BootNotification; the one it sends then is no start. */
export async function noteBootTriggered(sql: Sql, stationOcppId: string): Promise<void> {
  await sql`
    UPDATE charging_stations SET boot_triggered_at = now() WHERE station_id = ${stationOcppId}
  `;
}

/**
 * The station started `age` seconds ago. OCPP 1.6 names no reason in a BootNotification, so one within
 * two minutes after the CSMS asked for it counts for none: a start that is missed leaves its roots
 * Not Known, one that never was would call them Proven.
 */
export async function noteStationStart(sql: Sql, stationId: string, age: number): Promise<void> {
  await sql`
    UPDATE charging_stations SET started_at = now() - make_interval(secs => ${age})
    WHERE id = ${stationId} AND (boot_triggered_at IS NULL
      OR now() - make_interval(secs => ${age}) NOT BETWEEN boot_triggered_at AND
           boot_triggered_at + interval '2 minutes')
  `;
}

/** Every root the CSMS knows for this station: the ones it was given, and the ones on the lists. */
async function knownRoots(sql: Sql, stationId: string): Promise<string[]> {
  const rows = await sql<{ pem: string; chain: string | null }[]>`
    SELECT certificate AS pem, NULL AS chain FROM station_certificates
    WHERE station_id = ${stationId} AND certificate_type = ${CSMS_ROOT}
    UNION SELECT certificate, NULL FROM charger_server_roots WHERE removed_at IS NULL
    UNION SELECT certificate, chain FROM charger_certificate_authorities WHERE status <> 'removed'
    UNION SELECT value #>> '{}', NULL FROM settings WHERE key = ${LC_CSMS_ROOT_CA_SETTING_KEY}
    UNION SELECT config #>> '{serverCertificate,root}', NULL FROM ocpp_server_health
    WHERE config #>> '{serverCertificate,root}' IS NOT NULL
  `;
  const byFingerprint = new Map<string, string>();
  for (const { pem, chain } of rows) {
    const root = authorityRoot(pem, chain);
    if (root != null) byFingerprint.set(new X509Certificate(root).fingerprint256, root);
  }
  return [...byFingerprint.values()];
}

/** Rows stored before v0.1.57 for an OCPP 1.6 station have its name of the type. */
async function renameOldRows(sql: Sql, stationId: string): Promise<void> {
  await sql`
    UPDATE station_certificates SET certificate_type = ${CSMS_ROOT}
    WHERE station_id = ${stationId} AND certificate_type = 'CentralSystemRootCertificate'
  `;
}

/**
 * The station listed its CSMS roots (`entries` as OCPP 2.x names them), or said that it lists none
 * (null). The rows of roots it did not list end, and the others say when it listed them. A root the
 * CSMS never had is known by its hash data only. An entry that may be a known root, without a way to
 * tell (`rootFit`), proves nothing, ends nothing and adds nothing.
 */
export async function noteRootsListed(
  sql: postgres.Sql,
  stationOcppId: string,
  entries: readonly unknown[] | null,
  askedAt: Date,
): Promise<void> {
  const ended = await sql.begin(async (tx) => {
    // Locks the station: two lists at once would store the same hash data twice.
    const [station] = await tx<{ id: string }[]>`
      UPDATE charging_stations
      SET lists_roots = ${entries != null},
          roots_listed_at = CASE WHEN ${entries != null} THEN ${askedAt} ELSE roots_listed_at END
      WHERE station_id = ${stationOcppId} RETURNING id
    `;
    return station == null || entries == null ? [] : compareRoots(tx, station.id, entries, askedAt);
  });
  for (const row of ended) {
    await writeAudit(
      { table: certificateAuditLog, idColumn: 'certificate_id' },
      {
        entityId: String(row.id),
        entityIdSnapshot: String(row.id),
        action: 'certificate_deleted',
        actor: 'system',
        actorLabel: 'ocpp:GetInstalledCertificateIds',
        before: { status: 'active' },
        after: { status: 'revoked' },
        facts: {
          reason: 'not_listed',
          stationId: row.station_id,
          certificateType: CSMS_ROOT,
          serialNumber: row.serial_number,
        },
      },
      undefined,
      logger,
    );
  }
}

interface EndedRoot {
  id: number;
  station_id: string;
  serial_number: string | null;
}

/** Writes what the list says about each root; returns the rows it ended. */
async function compareRoots(
  tx: postgres.TransactionSql,
  stationId: string,
  entries: readonly unknown[],
  askedAt: Date,
): Promise<EndedRoot[]> {
  await renameOldRows(tx, stationId);
  const known = await knownRoots(tx, stationId);
  /** The roots whose rows stay: listed, or perhaps listed. */
  const kept: string[] = [];
  for (const pem of known) {
    const fits = entries.map((entry) => rootFit(entry, pem));
    const exact = fits.includes('exact');
    if (exact) await storeStationRoot(tx, stationId, pem, 'certificate_install', askedAt);
    if (exact || fits.includes('unclear')) kept.push(new X509Certificate(pem).fingerprint256);
  }
  const byHash: number[] = [];
  for (const entry of entries) {
    const hash = listedHash(entry);
    const fits = known.map((pem) => rootFit(entry, pem));
    if (hash == null || fits.includes('exact')) continue;
    const row = await noteListedHash(tx, stationId, hash, askedAt, !fits.includes('unclear'));
    if (row != null) byHash.push(row);
  }
  const old = await tx<{ id: number; certificate: string }[]>`
    SELECT id, certificate FROM station_certificates
    WHERE station_id = ${stationId} AND certificate_type = ${CSMS_ROOT} AND status = 'active'
      AND fingerprint IS NULL AND certificate <> ''
  `;
  // Stored before v0.1.57, without a fingerprint.
  const keptOld = old.flatMap(({ id, certificate }) => {
    const root = authorityRoot(certificate, null);
    return root != null && kept.includes(new X509Certificate(root).fingerprint256) ? [id] : [];
  });
  return tx<EndedRoot[]>`
    UPDATE station_certificates
    SET status = 'revoked', revoked_at = now(), revoked_reason = 'not_listed', updated_at = now()
    WHERE station_id = ${stationId} AND certificate_type = ${CSMS_ROOT} AND status = 'active'
      -- Stored or installed again after the question: the answer may be older.
      AND GREATEST(created_at, confirmed_at) <= ${askedAt}
      AND NOT COALESCE(fingerprint = ANY(${kept}), false)
      AND NOT (id = ANY(${[...byHash, ...keptOld]}::int[]))
    RETURNING id, station_id, serial_number
  `;
}

/**
 * A listed root the CSMS has no certificate of, one row for each hash data. Returns its row, or null
 * when there is none and `store` is false.
 */
async function noteListedHash(
  tx: postgres.TransactionSql,
  stationId: string,
  hash: CertificateHash,
  listedAt: Date,
  store: boolean,
): Promise<number | null> {
  const [known] = await tx<{ id: number }[]>`
    UPDATE station_certificates
    SET status = 'active', revoked_at = NULL, revoked_reason = NULL, updated_at = now(),
        listed_at = ${listedAt}
    WHERE id = (
      SELECT id FROM station_certificates
      WHERE station_id = ${stationId} AND certificate_type = ${CSMS_ROOT} AND certificate = ''
        AND serial_number = ${hash.serialNumber} AND hash_algorithm = ${hash.hashAlgorithm}
        AND issuer_name_hash = ${hash.issuerNameHash} AND issuer_key_hash = ${hash.issuerKeyHash}
      ORDER BY status = 'active' DESC, id DESC LIMIT 1
    )
    RETURNING id
  `;
  if (known != null) return known.id;
  if (!store) return null;
  return insertStationCertificate(tx, {
    stationId,
    certificateType: CSMS_ROOT,
    certificate: hash,
    source: 'station',
    listedAt,
    confirmed: true,
  });
}

const date = (time: Date | string | null): Date | null => (time == null ? null : new Date(time));

/** What is known about roots on stations, as `rootState` judges it: station id, then fingerprint. */
export async function readRootStates(
  sql: Sql,
  stationIds: readonly string[],
  fingerprints: readonly string[],
): Promise<Map<string, Map<string, RootState>>> {
  if (stationIds.length === 0 || fingerprints.length === 0) return new Map();
  const rows = await sql<
    {
      id: string;
      fingerprint: string;
      changed_at: Date | string | null;
      started_at: Date | string | null;
      roots_listed_at: Date | string | null;
      listed_at: Date | string | null;
      known_since: Date | string | null;
      connected_at: Date | string | null;
      connected_server_root: string | null;
      reads_at_once: boolean;
    }[]
  >`
    SELECT cs.id, f.fingerprint, cs.roots_changed_at AS changed_at, cs.started_at,
           cs.roots_listed_at, cs.connected_at, cs.connected_server_root,
           cs.kind = 'local_controller' AND lc.extension IS NOT DISTINCT FROM 'evtivity' AS reads_at_once,
           (SELECT max(sc.listed_at) FROM station_certificates sc
            WHERE sc.station_id = cs.id AND sc.certificate_type = ${CSMS_ROOT}
              AND sc.fingerprint = f.fingerprint) AS listed_at,
           (SELECT max(r.created_at) FROM charger_server_roots r
            WHERE r.fingerprint = f.fingerprint AND r.removed_at IS NULL) AS known_since
    FROM charging_stations cs LEFT JOIN local_controllers lc ON lc.station_id = cs.id
    CROSS JOIN unnest(${[...new Set(fingerprints)]}::text[]) f(fingerprint)
    WHERE cs.id = ANY(${[...stationIds]})
  `;
  const states = new Map<string, Map<string, RootState>>();
  for (const row of rows) {
    const connectedAt = date(row.connected_at);
    const own = states.get(row.id) ?? new Map<string, RootState>();
    states.set(
      row.id,
      own.set(
        row.fingerprint,
        rootState({
          changedAt: date(row.changed_at),
          startedAt: date(row.started_at),
          rootsListedAt: date(row.roots_listed_at),
          listedAt: date(row.listed_at),
          knownSince: date(row.known_since),
          readsAtOnce: row.reads_at_once,
          connection:
            connectedAt == null || row.connected_server_root == null
              ? null
              : { at: connectedAt, thisRoot: row.connected_server_root === row.fingerprint },
        }),
      ),
    );
  }
  return states;
}

const oneLine = (name: string): string => name.replace(/\n/g, ', ').slice(0, 500);

function keyAccepted({ publicKey }: X509Certificate): boolean {
  const { modulusLength = 0, namedCurve = '' } = publicKey.asymmetricKeyDetails ?? {};
  return publicKey.asymmetricKeyType === 'rsa'
    ? modulusLength >= 2048
    : ['prime256v1', 'secp384r1', 'secp521r1'].includes(namedCurve);
}

/** Whether a PEM text is one root certificate chargers can trust now. */
export function checkServerRoot(
  pem: string,
  now: Date = new Date(),
): CheckedRoot | { problem: ServerRootProblem } {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ?? [];
  let cert: X509Certificate;
  try {
    if (blocks.length !== 1) return { problem: 'unreadable' };
    cert = new X509Certificate(blocks[0]);
  } catch {
    // fail-open: what does not parse is refused by the caller
    return { problem: 'unreadable' };
  }
  if (!cert.ca || !cert.checkIssued(cert) || !cert.verify(cert.publicKey)) {
    return { problem: 'not_a_root' };
  }
  if (new Date(cert.validFrom) > now) return { problem: 'not_valid_yet' };
  if (new Date(cert.validTo) <= now) return { problem: 'ended' };
  if (!keyAccepted(cert)) return { problem: 'key_not_accepted' };
  const certificate = cert.toString();
  if (certificate.length > MAX_LENGTH) return { problem: 'too_long' };
  return {
    certificate,
    fingerprint: cert.fingerprint256,
    subject: oneLine(cert.subject),
    validTo: new Date(cert.validTo),
  };
}

/**
 * The row of a root on a station. Its fingerprint decides: another root can have the same name and
 * serial number. A row without one was stored before v0.1.57, or by its hash data.
 */
async function rowOfRoot(
  sql: Sql,
  stationId: string,
  pem: string,
  fingerprint: string,
): Promise<number | null> {
  const rows = await sql<
    {
      id: number;
      certificate: string;
      fingerprint: string | null;
      hash: CertificateHash;
    }[]
  >`
    SELECT id, certificate, fingerprint,
           jsonb_build_object('hashAlgorithm', hash_algorithm, 'issuerNameHash', issuer_name_hash,
             'issuerKeyHash', issuer_key_hash, 'serialNumber', serial_number) AS hash
    FROM station_certificates
    WHERE station_id = ${stationId} AND certificate_type = ${CSMS_ROOT}
      AND (fingerprint = ${fingerprint} OR fingerprint IS NULL)
    ORDER BY fingerprint IS NULL, status = 'active' DESC, id DESC
  `;
  const row = rows.find((r) => {
    if (r.fingerprint != null) return true;
    if (r.certificate === '') {
      return listsRoot([{ certificateType: CSMS_ROOT, certificateHashData: r.hash }], pem);
    }
    const stored = authorityRoot(r.certificate, null);
    return stored != null && new X509Certificate(stored).fingerprint256 === fingerprint;
  });
  return row?.id ?? null;
}

/**
 * Records that a station accepted a root, or listed it (`listedAt`), once. It is no proof
 * (`rootState`). Two answers of one station come one after the other: the lock is a statement of its
 * own, because one that also reads would read the rows from before it waited. The unique index
 * `uq_station_certificates_root` holds behind it.
 */
export const storeStationRoot = (
  sql: Sql,
  stationId: string,
  pem: string,
  source: 'certificate_install' | 'manual_install',
  listedAt: Date | null = null,
): Promise<void> => inTransaction(sql, (tx) => storeRoot(tx, stationId, pem, source, listedAt));

async function storeRoot(
  sql: postgres.TransactionSql,
  stationId: string,
  pem: string,
  source: 'certificate_install' | 'manual_install',
  listedAt: Date | null,
): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`station-root:${stationId}`}))`;
  await renameOldRows(sql, stationId);
  const cert = new X509Certificate(pem);
  const id = await rowOfRoot(sql, stationId, pem, cert.fingerprint256);
  if (id == null) {
    await insertStationCertificate(sql, {
      stationId,
      certificateType: CSMS_ROOT,
      certificate: cert.toString(),
      source,
      listedAt,
      confirmed: true,
    });
    return;
  }
  await sql`
    UPDATE station_certificates
    SET status = 'active', revoked_at = NULL, revoked_reason = NULL, updated_at = now(),
        certificate = ${cert.toString()}, serial_number = ${cert.serialNumber},
        issuer = ${oneLine(cert.issuer)}, subject = ${oneLine(cert.subject)},
        valid_from = ${new Date(cert.validFrom)}, valid_to = ${new Date(cert.validTo)},
        fingerprint = ${cert.fingerprint256}, listed_at = COALESCE(${listedAt}, listed_at),
        -- An installation after the question outlives the list that answers it.
        confirmed_at = CASE WHEN ${listedAt == null} THEN now() ELSE COALESCE(confirmed_at, now()) END
    WHERE id = ${id}
  `;
}

/**
 * SQL: the station `cs` needs a root of this kind, or nobody can say that it does not. One of a
 * gateway: it connects through one. One of the server: it connects to it over TLS, or the CSMS ever
 * gave it a root, on every security profile, because it may trust only those from then on. It does
 * not need one only when its last connection shows that: without TLS, through a gateway or through a
 * Local Controller the CSMS knows, which needs the root itself. One of a controller in Universal mode
 * needs it on that controller, which nobody here knows. `connected_tls` null: nobody recorded a
 * connection yet.
 */
const NEEDS_ROOT = `(cs.kind IN ('station', 'local_controller') AND NOT cs.is_conformance
  AND cs.onboarding_status <> 'blocked'
  AND NOT (cs.connected_through_controller AND cs.local_controller_id IS NOT NULL)
  AND CASE WHEN r.root_for = 'gateway'
    THEN cs.security_profile = 2 AND cs.connected_tls IS NOT TRUE
    ELSE cs.security_profile = 3 OR COALESCE(cs.pending_security_profile, 0) >= 2
      OR cs.connected_tls IS TRUE OR (cs.security_profile = 2 AND cs.connected_tls IS NULL) OR EXISTS (
      SELECT 1 FROM station_certificates sc
      WHERE sc.station_id = cs.id AND sc.certificate_type = '${CSMS_ROOT}'
        AND sc.confirmed_at IS NOT NULL
    ) END)`;

/** The chargers that need a root, by what is known about it on them (`rootState`). */
export interface RootCounts {
  proven: number;
  gone: number;
  notKnown: number;
  /** Not Known, and an operator saw the root on them (`checkedOnSite`). */
  checked: number;
}

export interface ServerRoot {
  id: string;
  rootFor: RootFor;
  certificate: string;
  fingerprint: string;
  subject: string;
  validTo: Date;
  createdAt: Date;
  /** The certificate the server gets with this root, and the ones above it (PEM). */
  serverCertificate: string | null;
  chargers: RootCounts;
}

export interface RootCharger {
  stationId: string;
  name: string;
  isOnline: boolean;
  /**
   * `behind_controller`: a charger of a Local Controller in Universal mode. The root belongs on that
   * controller, by its own admin page.
   */
  type: 'charger' | 'controller' | 'behind_controller';
  state: RootState;
  /** An operator saw the root on it, and nothing changed since. */
  checked: boolean;
  /** It lists no roots, so only an operator can say it. */
  checkable: boolean;
}

/** The chargers that need a root, by the id of the root, each with the state of the root on it. */
async function readRootChargers(
  sql: Sql,
  rootId: string | null = null,
): Promise<Map<string, RootCharger[]>> {
  const rows = await sql<
    {
      root_id: string;
      fingerprint: string;
      id: string;
      name: string;
      is_online: boolean;
      silent: boolean;
      type: RootCharger['type'];
      checked_at: Date | string | null;
      changed_at: Date | string | null;
    }[]
  >`
    SELECT r.id AS root_id, r.fingerprint, cs.id, cs.station_id AS name, cs.is_online,
           (cs.lists_roots IS FALSE OR cs.connected_through_controller) AND r.root_for = 'server'
             AS silent,
           CASE WHEN cs.kind = 'local_controller' THEN 'controller'
                WHEN cs.connected_through_controller THEN 'behind_controller'
                ELSE 'charger' END AS type,
           k.checked_at, cs.roots_changed_at AS changed_at
    FROM charger_server_roots r JOIN charging_stations cs ON ${sql.unsafe(NEEDS_ROOT)}
    LEFT JOIN charger_root_checks k ON k.root_id = r.id AND k.station_id = cs.id
    WHERE r.removed_at IS NULL AND (${rootId}::text IS NULL OR r.id = ${rootId})
    ORDER BY cs.station_id, cs.id
  `;
  const states = await readRootStates(
    sql,
    [...new Set(rows.map((row) => row.id))],
    rows.map((row) => row.fingerprint),
  );
  const chargers = new Map<string, RootCharger[]>();
  for (const row of rows) {
    const own = chargers.get(row.root_id) ?? [];
    chargers.set(row.root_id, own);
    // What the charger lists says nothing about the controller before it.
    const known = row.type === 'behind_controller' ? null : states.get(row.id);
    const state = known?.get(row.fingerprint) ?? 'not_known';
    const checkable = row.silent && state === 'not_known';
    own.push({
      stationId: row.id,
      name: row.name,
      isOnline: row.is_online,
      type: row.type,
      state,
      checkable,
      checked: checkable && checkedOnSite(date(row.checked_at), date(row.changed_at)),
    });
  }
  return chargers;
}

/**
 * Takes the chargers to ask for their roots now: online, in need of a root on the list, listing
 * roots as far as anybody knows, and not asked since their last start or change. Each at most once
 * in 10 minutes, and none a run is at work on, which asks itself.
 */
export async function claimRootQuestions(
  sql: Sql,
  limit: number,
): Promise<{ stationId: string }[]> {
  return sql<{ stationId: string }[]>`
    UPDATE charging_stations SET roots_asked_at = now()
    WHERE id IN (
      SELECT cs.id FROM charging_stations cs
      WHERE cs.is_online AND cs.lists_roots IS NOT FALSE AND NOT cs.connected_through_controller
        AND (cs.roots_asked_at IS NULL OR cs.roots_asked_at < now() - interval '10 minutes')
        AND EXISTS (
          SELECT 1 FROM charger_server_roots r
          WHERE r.removed_at IS NULL AND ${sql.unsafe(NEEDS_ROOT)}
            AND (cs.roots_listed_at IS NULL OR
              cs.roots_listed_at <= GREATEST(cs.roots_changed_at, cs.started_at, r.created_at))
        )
        AND NOT EXISTS (
          SELECT 1 FROM certificate_installs i
          WHERE i.station_id = cs.id AND i.state NOT IN ('queued', 'done', 'failed', 'cancelled')
        )
      ORDER BY cs.roots_asked_at NULLS FIRST, cs.id LIMIT ${limit}
      FOR UPDATE OF cs SKIP LOCKED
    )
    RETURNING station_id AS "stationId"
  `;
}

/** The roots in use, newest first, each with the chargers it is for. */
export async function listServerRoots(sql: Sql): Promise<ServerRoot[]> {
  const rows = await sql<Omit<ServerRoot, 'chargers'>[]>`
    SELECT r.id, r.root_for AS "rootFor", r.certificate, r.fingerprint, r.subject,
           r.valid_to AS "validTo", r.created_at AS "createdAt",
           r.server_certificate AS "serverCertificate"
    FROM charger_server_roots r WHERE r.removed_at IS NULL
    ORDER BY r.created_at DESC, r.id DESC
  `;
  const chargers = await readRootChargers(sql);
  return rows.map((row) => {
    const own = chargers.get(row.id) ?? [];
    const count = (state: RootState): number => own.filter((c) => c.state === state).length;
    return {
      ...row,
      validTo: new Date(row.validTo),
      createdAt: new Date(row.createdAt),
      chargers: {
        proven: count('proven'),
        gone: count('gone'),
        notKnown: own.filter((c) => c.state === 'not_known' && !c.checked).length,
        checked: own.filter((c) => c.checked).length,
      },
    };
  });
}

/** The chargers on which a root is not Proven, the ones that lost it first. */
export async function listRootChargers(
  sql: Sql,
  rootId: string,
  { limit, offset }: { limit: number; offset: number },
): Promise<{ data: RootCharger[]; total: number }> {
  const chargers = (await readRootChargers(sql, rootId)).get(rootId) ?? [];
  const open = [
    ...chargers.filter((c) => c.state === 'gone'),
    ...chargers.filter((c) => c.state === 'not_known' && !c.checked),
    ...chargers.filter((c) => c.checked),
  ];
  return { data: open.slice(offset, offset + limit), total: open.length };
}

/**
 * Marks that an operator saw the root on a charger that lists none, or takes the mark back. Null when
 * nobody can say it by hand: the charger lists its roots, lost this one, or does not need it.
 */
export async function setCheckedOnSite(
  sql: postgres.Sql,
  rootId: string,
  stationId: string,
  checked: boolean,
  userId: string,
): Promise<RootCharger | null> {
  return sql.begin(async (tx) => {
    // A command that changes its roots waits for this row, or this waits for the command.
    await tx`SELECT 1 FROM charging_stations WHERE id = ${stationId} FOR UPDATE`;
    const charger = (await readRootChargers(tx, rootId))
      .get(rootId)
      ?.find((c) => c.stationId === stationId);
    if (charger?.checkable !== true) return null;
    if (checked) {
      await tx`
        INSERT INTO charger_root_checks (root_id, station_id, checked_by, checked_at)
        VALUES (${rootId}, ${stationId}, ${userId}, clock_timestamp())
        ON CONFLICT (root_id, station_id) DO UPDATE
          SET checked_by = EXCLUDED.checked_by, checked_at = clock_timestamp()
      `;
    } else {
      await tx`
        DELETE FROM charger_root_checks WHERE root_id = ${rootId} AND station_id = ${stationId}
      `;
    }
    return { ...charger, checked };
  });
}

/** Stores the certificate the server gets with a root; false when the root is not on the list. */
export async function setNextServerCertificate(
  sql: Sql,
  id: string,
  serverCertificate: string,
): Promise<boolean> {
  const stored = await sql`
    UPDATE charger_server_roots SET server_certificate = ${serverCertificate}
    WHERE id = ${id} AND root_for = 'server' AND removed_at IS NULL
  `;
  return stored.count > 0;
}

/** A root a batch may install; null when it was removed. */
export async function readServerRoot(
  sql: Sql,
  id: string,
): Promise<{ certificate: string; fingerprint: string; rootFor: RootFor } | null> {
  const [row] = await sql<{ certificate: string; fingerprint: string; rootFor: RootFor }[]>`
    SELECT certificate, fingerprint, root_for AS "rootFor" FROM charger_server_roots
    WHERE id = ${id} AND removed_at IS NULL
  `;
  return row ?? null;
}

/** Null when the same one is there already. */
export async function addServerRoot(
  sql: Sql,
  root: CheckedRoot & { rootFor: RootFor; serverCertificate?: string | null },
  userId: string | null,
): Promise<string | null> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO charger_server_roots
      (id, root_for, certificate, fingerprint, subject, valid_to, server_certificate, created_by)
    VALUES (${generateId('chargerServerRoot')}, ${root.rootFor}, ${root.certificate},
            ${root.fingerprint}, ${root.subject}, ${root.validTo},
            ${root.serverCertificate ?? null}, ${userId})
    ON CONFLICT (fingerprint, root_for) WHERE removed_at IS NULL DO NOTHING
    RETURNING id
  `;
  return row?.id ?? null;
}

/**
 * Takes a root off the list; the chargers keep it. Not while a batch installs it or a run of one is
 * not finished, whatever became of the batch.
 */
export async function removeServerRoot(
  sql: postgres.Sql,
  id: string,
  userId: string,
): Promise<{ subject: string; fingerprint: string } | 'not_found' | 'in_use'> {
  return sql.begin(async (tx) => {
    const [root] = await tx<{ subject: string; fingerprint: string }[]>`
      SELECT subject, fingerprint FROM charger_server_roots
      WHERE id = ${id} AND removed_at IS NULL FOR UPDATE
    `;
    if (root == null) return 'not_found' as const;
    const open = await tx`
      SELECT 1 FROM certificate_batches b
      WHERE b.server_root_id = ${id} AND (b.status IN ('running', 'paused', 'stopped') OR EXISTS (
        SELECT 1 FROM certificate_installs i
        WHERE i.batch_id = b.id AND i.state NOT IN ('done', 'failed', 'cancelled')
      )) LIMIT 1
    `;
    if (open.length > 0) return 'in_use' as const;
    await tx`
      UPDATE charger_server_roots SET removed_at = now(), removed_by = ${userId} WHERE id = ${id}
    `;
    return root;
  });
}
