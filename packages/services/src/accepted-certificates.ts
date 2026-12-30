// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which certificates sign a charger in through a Local Controller. The OCPP server goes by this, and
// the controllers are told the same (controller-trust.ts), because they decide by themselves while the
// CSMS is away. So both say the same about a certificate (safety rule S27).

import { X509Certificate } from 'node:crypto';
import type postgres from 'postgres';
import { certificatesOf } from './charger-roots.js';

type Sql = postgres.Sql | postgres.TransactionSql;

export const SIGN_IN_CERTIFICATE = 'ChargingStationCertificate';

/** An authority whose certificates count: one that signs or is still trusted. */
export interface TrustedAuthority {
  /** PEM. */
  certificate: string;
  /**
   * The certificates above it up to the root, PEM. TLS ends a path only at a self-signed one, so the
   * check needs them. They are no authorities: others below the same root do not count.
   */
  above: string[];
  subject: string;
  /** Its time is over, so nothing it signed is valid any more. */
  ended: boolean;
}

export async function readTrustedAuthorities(sql: Sql): Promise<TrustedAuthority[]> {
  const rows = await sql<
    { certificate: string; chain: string | null; subject: string; ended: boolean }[]
  >`
    SELECT certificate, chain, subject, valid_to <= now() AS ended FROM charger_certificate_authorities
    WHERE status IN ('signing', 'trusted') ORDER BY created_at, id
  `;
  return rows.map(({ certificate, chain, subject, ended }) => ({
    certificate,
    above: certificatesOf(chain ?? '').map((above) => above.toString()),
    subject,
    ended,
  }));
}

/**
 * Those the Local Controllers are told, and the ones `MAX_TRUSTED_AUTHORITIES` counts. A controller
 * refuses every certificate of an ended one anyway, so an ended one takes no place in the list.
 */
export const authoritiesForControllers = async (sql: Sql): Promise<TrustedAuthority[]> =>
  (await readTrustedAuthorities(sql)).filter(({ ended }) => !ended);

/** A certificate the CSMS has a row of. */
export interface KnownCertificate {
  id: number;
  stationId: string;
  /** SHA-256, upper case with colons; null when the certificate does not parse. */
  fingerprint: string | null;
  /** Its one common name. */
  name: string | null;
  /** Null: an authority the CSMS does not know signed it. */
  authorityId: string | null;
  neverUsed: boolean;
  /** Its last use was recorded more than an hour ago; null when never used. */
  useDue: boolean | null;
  /** It signs its station in now (whether the station is blocked is asked apart). */
  counts: boolean;
}

interface Row {
  id: number;
  station_id: string;
  certificate: string;
  fingerprint: string | null;
  authority_id: string | null;
  never_used: boolean;
  use_due: boolean | null;
  counts: boolean;
}

function known(row: Row): KnownCertificate {
  let cert: X509Certificate | null = null;
  try {
    cert = new X509Certificate(row.certificate);
  } catch {
    // fail-open: only this row is skipped, and one that does not read signs nobody in
  }
  const { CN } = (cert?.toLegacyObject().subject ?? {}) as { CN?: string | string[] };
  return {
    id: row.id,
    stationId: row.station_id,
    fingerprint: row.fingerprint ?? cert?.fingerprint256 ?? null,
    name: typeof CN === 'string' ? CN : null,
    authorityId: row.authority_id,
    neverUsed: row.never_used,
    useDue: row.use_due,
    counts: cert != null && row.counts,
  };
}

async function read(
  sql: Sql,
  which: postgres.PendingQuery<postgres.Row[]>,
): Promise<KnownCertificate[]> {
  const rows = await sql<Row[]>`
    SELECT sc.id, sc.station_id, sc.certificate, sc.fingerprint, sc.authority_id,
           sc.last_used_at IS NULL AS never_used,
           sc.last_used_at < now() - interval '1 hour' AS use_due,
           -- The one rule.
           sc.status = 'active' AND a.status IS DISTINCT FROM 'removed'
             AND (sc.valid_to IS NULL OR sc.valid_to > now()) AS counts
    FROM station_certificates sc
    LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
    WHERE sc.certificate_type = ${SIGN_IN_CERTIFICATE} AND sc.certificate <> '' AND ${which}
    ORDER BY sc.id
  `;
  return rows.map(known);
}

/** The certificates of these stations whose time is not over, also the revoked. */
export const certificatesOfStations = (
  sql: Sql,
  stationIds: readonly string[],
): Promise<KnownCertificate[]> =>
  read(
    sql,
    sql`sc.station_id = ANY(${[...stationIds]}) AND (sc.valid_to IS NULL OR sc.valid_to > now())`,
  );

/**
 * What the CSMS knows of a certificate a station showed: the rows of any station, also ended ones. A
 * row of the station without a fingerprint (a version before stored it during an update) is read from
 * its certificate.
 */
export async function certificatesShown(
  sql: Sql,
  fingerprint: string,
  stationId: string,
): Promise<KnownCertificate[]> {
  const rows = await read(
    sql,
    sql`(sc.fingerprint = ${fingerprint}
         OR (sc.station_id = ${stationId} AND sc.fingerprint IS NULL))`,
  );
  return rows.filter((row) => row.fingerprint === fingerprint);
}
