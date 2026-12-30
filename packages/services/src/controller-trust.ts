// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Chargers behind a Local Controller in EVtivity mode sign in to the controller, so the controller
// has to know which certificates count (accepted-certificates.ts). This file makes that list, sends
// it, and says what such a charger connects to. The list is made from the rows of now, so a later one
// is never older than the one before.

import { createHash } from 'node:crypto';
import type postgres from 'postgres';
import { MAX_TRUSTED_AUTHORITIES } from '@evtivity/lib/charger-authority-limit';
import {
  LC_CERTIFICATE_TYPE,
  LOCAL_CONTROLLER_VENDOR_ID,
  STATION_TRUST_MESSAGE_ID,
} from '@evtivity/lib/local-controller';
import { authoritiesForControllers, certificatesOfStations } from './accepted-certificates.js';
import type { KnownCertificate } from './accepted-certificates.js';
import { authorityRoot } from './charger-roots.js';
import type { SendCommand } from './station-security-switch.js';

type Sql = postgres.Sql | postgres.TransactionSql;

export interface StationTrustList {
  schemaVersion: 1;
  /** PEM, every authority whose certificates the CSMS accepts, but for ended ones. */
  authorities: string[];
  /** PEM, the certificates above them: for the path of the TLS check, never as authorities. */
  chain: string[];
  /** The chargers with a certificate that has another name than their identity: all names that count. */
  names: { stationId: string; names: string[] }[];
  /** SHA-256 fingerprints, also of certificates of an authority the CSMS does not know. */
  revoked: string[];
  /** Chargers nothing signs in, also not at a controller that decides by itself. */
  blocked: string[];
}

export const trustListHash = (list: StationTrustList): string =>
  createHash('sha256').update(JSON.stringify(list)).digest('hex');

/**
 * A controller refuses a longer list as a whole and is not asked again before its next start, so
 * such a list is not sent: it goes out by itself once enough authorities are no longer trusted.
 */
const fits = (list: StationTrustList): boolean =>
  list.authorities.length <= MAX_TRUSTED_AUTHORITIES;

/** The list each controller should have now. */
export async function stationTrustLists(
  sql: Sql,
  controllerIds: readonly string[],
): Promise<Map<string, StationTrustList>> {
  if (controllerIds.length === 0) return new Map();
  const [trusted, members] = await Promise.all([
    authoritiesForControllers(sql),
    sql<{ id: string; station_id: string; controller: string; blocked: boolean }[]>`
      SELECT id, station_id, local_controller_id AS controller,
             onboarding_status = 'blocked' AS blocked
      FROM charging_stations WHERE local_controller_id = ANY(${[...controllerIds]})
      ORDER BY station_id
    `,
  ]);
  const certificates = grouped(
    await certificatesOfStations(
      sql,
      members.map(({ id }) => id),
    ),
    ({ stationId }) => stationId,
  );
  const authorities = trusted.map(({ certificate }) => certificate);
  const chain = [...new Set(trusted.flatMap(({ above }) => above))];
  const byController = grouped(members, ({ controller }) => controller);
  return new Map(
    controllerIds.map((controllerId) => {
      const own = byController.get(controllerId) ?? [];
      return [
        controllerId,
        {
          schemaVersion: 1,
          authorities,
          chain,
          names: own.flatMap(({ id, station_id: stationId }) => {
            const names = namesOf(certificates.get(id) ?? []);
            return names.some((name) => name !== stationId) ? [{ stationId, names }] : [];
          }),
          revoked: own.flatMap(({ id }) => revokedOf(certificates.get(id) ?? [])),
          blocked: own.filter(({ blocked }) => blocked).map(({ station_id }) => station_id),
        },
      ];
    }),
  );
}

function grouped<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
  return groups;
}

/** Every one that counts: a renewal may carry the other allowed name (A00.FR.511). */
const namesOf = (certificates: KnownCertificate[]): string[] =>
  [...new Set(certificates.flatMap((c) => (c.counts && c.name != null ? [c.name] : [])))].sort();

/** Those that do not count. A certificate stored twice counts as long as one of its rows does. */
function revokedOf(certificates: KnownCertificate[]): string[] {
  const counting = new Set(certificates.filter((c) => c.counts).map((c) => c.fingerprint));
  const others = certificates.flatMap(({ fingerprint }) =>
    fingerprint == null || counting.has(fingerprint) ? [] : [fingerprint],
  );
  return [...new Set(others)];
}

/** What a charger behind a controller connects to. */
export interface MemberServer {
  /**
   * The controller signs in with a certificate, which carries its chargers on security profile 3
   * (LC.082), and it takes the list.
   */
  ready: boolean;
  /** It has the list of now, so it accepts every certificate the CSMS does. */
  hasList: boolean;
  /** The root of the certificate it shows its chargers. */
  rootPem: string | null;
  /** Its web address for chargers. */
  url: string | null;
}

/** The controllers of an EVtivity mode site, by id. */
export async function readMemberServers(
  sql: Sql,
  controllerIds: readonly string[],
): Promise<Map<string, MemberServer>> {
  if (controllerIds.length === 0) return new Map();
  const rows = await sql<
    { id: string; ready: boolean; url: string | null; hash: string | null; chain: string | null }[]
  >`
    SELECT cs.id, lc.lc_url AS url, lc.station_trust_hash AS hash,
           cs.security_profile = 3 AND lc.extension IS NOT DISTINCT FROM 'evtivity'
             AND NOT lc.station_trust_refused AS ready,
           -- The certificate row has the certificate alone, its request the ones above it.
           (SELECT r.signed_certificate_chain FROM station_certificates sc
            JOIN pki_csr_requests r ON r.station_id = sc.station_id
              AND r.certificate_type = sc.certificate_type
              AND position(sc.certificate IN r.signed_certificate_chain) > 0
            WHERE sc.station_id = cs.id AND sc.certificate_type = ${LC_CERTIFICATE_TYPE}
              AND sc.status = 'active' ORDER BY sc.id DESC LIMIT 1) AS chain
    FROM charging_stations cs JOIN local_controllers lc ON lc.station_id = cs.id
    WHERE cs.id = ANY(${[...controllerIds]})
  `;
  const lists = await stationTrustLists(
    sql,
    rows.map(({ id }) => id),
  );
  const servers = new Map<string, MemberServer>();
  for (const { id, ready, url, hash, chain } of rows) {
    const list = lists.get(id);
    servers.set(id, {
      ready,
      hasList: hash != null && list != null && hash === trustListHash(list),
      rootPem: chain == null ? null : authorityRoot(chain, chain),
      url,
    });
  }
  return servers;
}

/** Longer than the worker needs to send the list after a connection. */
const LIST_IS_LATE = '5 minutes';

/**
 * Why chargers that sign in with a certificate may be out behind this controller: it refused the list
 * of authorities, it still has none, or the CSMS trusts more authorities than a list may have. Null
 * while every one of them is connected.
 */
export async function controllerTrustProblem(
  sql: Sql,
  controllerId: string,
): Promise<{ reason: 'refused' | 'missing' | 'too_many'; chargers: number } | null> {
  const tooMany = (await authoritiesForControllers(sql)).length > MAX_TRUSTED_AUTHORITIES;
  const [row] = await sql<{ refused: boolean; chargers: number }[]>`
    SELECT lc.station_trust_refused AS refused, count(m.id)::int AS chargers
    FROM charging_stations cs
    JOIN local_controllers lc ON lc.station_id = cs.id
    JOIN charging_stations m ON m.local_controller_id = cs.id AND m.security_profile = 3
      AND NOT m.is_online AND m.onboarding_status <> 'blocked'
    WHERE cs.id = ${controllerId} AND cs.is_online AND lc.extension = 'evtivity'
      AND (${tooMany} OR lc.station_trust_refused OR (lc.station_trust_hash IS NULL
        AND cs.connected_at < now() - ${LIST_IS_LATE}::interval))
    GROUP BY lc.station_trust_refused
  `;
  if (row == null) return null;
  const reason = tooMany ? 'too_many' : row.refused ? 'refused' : 'missing';
  return { reason, chargers: row.chargers };
}

/**
 * Lets the controllers that refused a list get the next one without a restart: it may have been too
 * long before. One that does not know the message at all refuses once more.
 */
export async function askRefusingControllersAgain(sql: Sql): Promise<void> {
  await sql`
    UPDATE local_controllers SET station_trust_refused = false, updated_at = now()
    WHERE station_trust_refused
  `;
}

interface TrustLogger {
  warn: (obj: unknown, msg?: string) => void;
}

/** Asked at once, over all workers: each may take the whole wait for an answer. */
export const MAX_CONTROLLERS_AT_ONCE = 10;
/** Longer than a command waits for its answer. */
const LEASE = '1 minute';
/** No further controller is asked after this in one look; the next one goes on. */
const LOOK_MS = 20_000;

interface Claimed {
  id: string;
  station_id: string;
  /** As text: a `Date` has no microseconds. */
  lease: string;
}

/**
 * Brings the list to every connected controller that does not have the one of now. A controller that
 * does not know the message is not asked again before its next start. Nothing holds a connection to
 * the database while a controller is asked: a lease on its row keeps the other workers away, and what
 * it accepted is written only while that lease still stands. Returns how many took it.
 */
export async function syncControllerTrust(
  sql: postgres.Sql,
  send: SendCommand,
  log: TrustLogger,
): Promise<number> {
  const until = Date.now() + LOOK_MS;
  const asked = new Set<string>();
  let accepted = 0;
  while (Date.now() < until) {
    const claimed = await claimControllers(sql, await controllersToTell(sql, asked));
    if (claimed.length === 0) break;
    for (const { id } of claimed) asked.add(id);
    // Read again under the lease: the list of before may be older than the one another worker sent.
    const lists = await stationTrustLists(
      sql,
      claimed.map(({ id }) => id),
    );
    const sent = await Promise.all(
      claimed.map(async (controller) => {
        const list = lists.get(controller.id);
        if (list == null || !fits(list)) return false;
        try {
          return await sendList(sql, controller, list, send);
        } catch (err) {
          // fail-open: it goes on with the list before, and gets this one at a later look
          log.warn(
            { err, localControllerId: controller.id },
            'The station trust list was not sent',
          );
          return false;
        }
      }),
    );
    accepted += sent.filter(Boolean).length;
  }
  return accepted;
}

/** The connected controllers without the list of now, but for those this look has asked. */
async function controllersToTell(sql: postgres.Sql, asked: Set<string>): Promise<string[]> {
  const rows = await sql<{ id: string; hash: string | null }[]>`
    SELECT cs.id, lc.station_trust_hash AS hash
    FROM charging_stations cs JOIN local_controllers lc ON lc.station_id = cs.id
    WHERE cs.is_online AND cs.onboarding_status = 'accepted' AND NOT lc.station_trust_refused
      AND lc.extension = 'evtivity' AND cs.id <> ALL(${[...asked]})
      AND (lc.station_trust_lease_until IS NULL OR lc.station_trust_lease_until <= now())
  `;
  const lists = await stationTrustLists(
    sql,
    rows.map(({ id }) => id),
  );
  return rows.flatMap(({ id, hash }) => {
    const list = lists.get(id);
    return list == null || !fits(list) || hash === trustListHash(list) ? [] : [id];
  });
}

/** Takes the free places. One that did not answer has the newest lease, so it comes last. */
async function claimControllers(sql: postgres.Sql, ids: string[]): Promise<Claimed[]> {
  if (ids.length === 0) return [];
  return sql.begin(async (tx) => {
    // On its own, before the statement that counts: that one must see what the others claimed.
    await tx`SELECT pg_advisory_xact_lock(hashtext('controller-trust'))`;
    return tx<Claimed[]>`
      UPDATE local_controllers lc
      SET station_trust_lease_until = clock_timestamp() + ${LEASE}::interval
      FROM charging_stations cs
      WHERE cs.id = lc.station_id AND lc.station_id IN (
        SELECT station_id FROM local_controllers
        WHERE station_id = ANY(${ids})
          AND (station_trust_lease_until IS NULL OR station_trust_lease_until <= now())
        ORDER BY station_trust_lease_until NULLS FIRST, station_id
        LIMIT GREATEST(0, ${MAX_CONTROLLERS_AT_ONCE}::int - (
          SELECT count(*)::int FROM local_controllers WHERE station_trust_lease_until > now()
        ))
      )
      RETURNING lc.station_id AS id, cs.station_id, lc.station_trust_lease_until::text AS lease
    `;
  });
}

async function sendList(
  sql: postgres.Sql,
  { id, station_id: stationOcppId, lease }: Claimed,
  list: StationTrustList,
  send: SendCommand,
): Promise<boolean> {
  /** Ends the lease with what came of it, unless a start of the controller or a later claim did. */
  const finish = async (hash: string | null, refused: boolean): Promise<boolean> => {
    const rows = await sql`
      UPDATE local_controllers
      SET station_trust_hash = CASE WHEN ${refused} THEN NULL
                                    ELSE COALESCE(${hash}, station_trust_hash) END,
          station_trust_refused = ${refused},
          station_trust_lease_until = CASE WHEN ${hash == null && !refused} THEN now() END,
          updated_at = now()
      WHERE station_id = ${id} AND station_trust_lease_until::text = ${lease}
      RETURNING station_id
    `;
    return rows.length > 0;
  };
  let status: unknown = null;
  try {
    const result = await send(stationOcppId, 'DataTransfer', {
      vendorId: LOCAL_CONTROLLER_VENDOR_ID,
      messageId: STATION_TRUST_MESSAGE_ID,
      data: list,
    });
    if (result.error == null) status = result.response?.['status'] ?? null;
  } catch (err) {
    await finish(null, false);
    throw err;
  }
  if (status === 'Accepted') return finish(trustListHash(list), false);
  await finish(null, status != null);
  return false;
}
