// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Automatic signing of charger certificate requests with the CSMS's own authority. The
// SignCertificate handler asks `decideChargerCsr` for its answer; `autoSignChargerCertificate`
// signs after the answer went out and decides again from the current rows. Without a signing
// authority neither does anything.

import type postgres from 'postgres';
import {
  certificateAuditLog,
  everyOcppProcessTrusts,
  fleetServedHosts,
  getOcppFleetHealth,
  writeAudit,
} from '@evtivity/database';
import type { OcppFleetHealth } from '@evtivity/database';
import { createLogger, decryptString } from '@evtivity/lib';
import type { PubSubClient } from '@evtivity/lib';
import { config, ocppServedHosts } from '../../lib/config.js';
import { chargerCsrDecision, issueChargerCertificate, readChargerCsr } from './charger-ca.js';
import type { ChargerCa, ChargerCsrFacts, CsrDecision } from './charger-ca.js';
import { publishSignedCertificate, storeSignedCertificate } from './station-certificate-signing.js';
import type { StoredCertificate } from './station-certificate-signing.js';

const logger = createLogger('charger-auto-sign');

/** Audit label of a certificate the authority signed on its own. */
export const CHARGER_AUTO_SIGN_ACTOR_LABEL = 'charger-certificate-authority';

export const CHARGER_CERTIFICATE_TYPE = 'ChargingStationCertificate';

/** How the connection that carried the request signed in. */
export interface RequestConnection {
  securityProfile: number;
  /** The `station_certificates` row it signed in with; null for a password. */
  clientCertificateId: number | null;
}

interface AuthorityRow {
  id: string;
  organization_name: string;
  certificate: string;
  chain: string | null;
  /** Null: the operator signs by hand (charger-hand-sign.ts). */
  private_key_enc: string | null;
  fingerprint: string;
}

/**
 * The authority that signs for a station: the one its open run gave it the root of, else the one of
 * the kind (`rsa_only`) that signed the certificate of its connection, else the one for all.
 */
async function readSigningAuthority(
  sql: postgres.Sql,
  stationDbId: string | null,
  certificateId: number | null,
): Promise<AuthorityRow | null> {
  const [row] = await sql<AuthorityRow[]>`
    SELECT a.id, a.organization_name, a.certificate, a.chain, a.private_key_enc, a.fingerprint
    FROM charger_certificate_authorities a
    LEFT JOIN certificate_installs i ON i.station_id = ${stationDbId}
      AND i.state NOT IN ('done', 'failed', 'cancelled') AND i.requested_at IS NOT NULL
    LEFT JOIN station_certificates sc ON sc.id = ${certificateId}
    LEFT JOIN charger_certificate_authorities used ON used.id = sc.authority_id
    WHERE a.status = 'signing'
    ORDER BY (a.id = i.authority_id) IS TRUE DESC,
             a.rsa_only = COALESCE(used.rsa_only, false) DESC, a.rsa_only
    LIMIT 1
  `;
  return row ?? null;
}

/**
 * The addresses this process knows, and what every running process reports, certificates
 * included: neither the authority of the chargers nor the one of the Local Controllers signs for them.
 */
export function allServedHosts(
  fleet: OcppFleetHealth,
  own: readonly string[] = ocppServedHosts(),
): string[] {
  return [...new Set([...own, ...fleetServedHosts(fleet.instances)])];
}

/** What the CSMS knows about a station that a name in a request or certificate is compared with. */
export async function readCsrFacts(
  sql: postgres.Sql | postgres.TransactionSql,
  stationDbId: string,
  name: string | undefined,
  certificateId: number | null,
): Promise<Omit<ChargerCsrFacts, 'securityProfile' | 'csr' | 'servedHosts'> | null> {
  const [facts] = await sql<
    Array<{
      identity: string;
      serial_number: string | null;
      blocked: boolean;
      run_open: boolean;
      own_certificate: boolean;
      name_used: boolean;
      signed_last_24h: number;
    }>
  >`
    SELECT cs.station_id AS identity, cs.serial_number,
           cs.onboarding_status = 'blocked' AS blocked,
           EXISTS (
             SELECT 1 FROM certificate_installs i
             WHERE i.station_id = cs.id AND i.state NOT IN ('done', 'failed', 'cancelled')
               AND i.kind <> 'server_root'
           ) AS run_open,
           -- Its own certificate from an authority of the CSMS, not the one of its Local
           -- Controller, not one of another company (its charger may not trust ours without a
           -- run, which installs the root first), and neither revoked nor of a removed authority.
           EXISTS (
             SELECT 1 FROM station_certificates sc
             JOIN charger_certificate_authorities a ON a.id = sc.authority_id
             WHERE sc.id = ${certificateId} AND sc.station_id = cs.id
               AND a.status <> 'removed' AND sc.status <> 'revoked'
           ) AS own_certificate,
           EXISTS (
             SELECT 1 FROM charging_stations o
             WHERE o.id <> cs.id AND (o.station_id = ${name ?? null} OR o.serial_number = ${name ?? null})
           ) AS name_used,
           (
             SELECT count(*)::int FROM station_certificates sc
             WHERE sc.station_id = cs.id AND sc.authority_id IS NOT NULL
               AND sc.created_at > now() - interval '24 hours'
           ) AS signed_last_24h
    FROM charging_stations cs WHERE cs.id = ${stationDbId}
  `;
  if (facts == null) return null;
  return {
    blocked: facts.blocked,
    runOpen: facts.run_open,
    signedInWithCertificate: facts.own_certificate,
    ownNames: { identity: facts.identity, serialNumber: facts.serial_number },
    nameUsedByAnother: facts.name_used,
    signedLast24h: facts.signed_last_24h,
  };
}

/** Decides one request of a station from the rows of now; null for an unknown station. */
async function decide(
  sql: postgres.Sql | postgres.TransactionSql,
  stationDbId: string,
  csrPem: string,
  connection: RequestConnection,
  servedHosts: readonly string[],
): Promise<CsrDecision | null> {
  const csr = readChargerCsr(csrPem);
  const { securityProfile, clientCertificateId } = connection;
  const facts = await readCsrFacts(sql, stationDbId, csr.commonNames[0], clientCertificateId);
  return facts == null ? null : chargerCsrDecision({ ...facts, securityProfile, csr, servedHosts });
}

/**
 * What the CSMS does with a charger's certificate request, for the answer of SignCertificate.
 * Null without a signing authority: the request then goes the way it always went.
 */
export async function decideChargerCsr(
  sql: postgres.Sql,
  stationDbId: string,
  csrPem: string,
  connection: RequestConnection,
): Promise<CsrDecision | null> {
  const { clientCertificateId } = connection;
  if ((await readSigningAuthority(sql, stationDbId, clientCertificateId)) == null) return null;
  const fleet = await getOcppFleetHealth(sql);
  return decide(sql, stationDbId, csrPem, connection, allServedHosts(fleet));
}

export type ChargerAutoSignOutcome =
  | 'signed'
  /** The operator signs, or the station has no place at the gate now; the request stays pending. */
  | 'signs-by-hand'
  | 'not-its-turn'
  | 'no-authority'
  | 'waiting-for-servers'
  | 'not-pending'
  | 'refused'
  | 'failed';

/** The authority with its private key; null when the key does not decrypt (nothing is signed). */
function openAuthority(
  row: AuthorityRow & { private_key_enc: string },
  encryptionKey: string,
): ChargerCa | null {
  try {
    return {
      id: row.id,
      organizationName: row.organization_name,
      certificate: row.certificate,
      chain: row.chain,
      privateKey: decryptString(row.private_key_enc, encryptionKey),
    };
  } catch {
    // fail-open: nothing is signed; the cause is not logged, to keep ciphertext out of the log
    logger.error(
      { authorityId: row.id },
      'The private key of the charger certificate authority does not decrypt: SETTINGS_ENCRYPTION_KEY changed. Requests wait for the operator; chargers still sign in',
    );
    return null;
  }
}

/**
 * Signs a pending charger certificate request and sends CertificateSigned. The certificate is
 * stored as active in the transaction that marks the request signed, before it is sent: a charger
 * that switches to it and loses its answer signs in (safety rule S3). Held back while any running
 * OCPP server process does not trust the authority yet (S1). Whatever is not signed stays pending
 * for the operator.
 */
export async function autoSignChargerCertificate(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  csrId: number,
  connection: RequestConnection,
  encryptionKey: string = config.SETTINGS_ENCRYPTION_KEY,
): Promise<ChargerAutoSignOutcome> {
  const [request] = await sql<{ station_id: string | null }[]>`
    SELECT station_id FROM pki_csr_requests WHERE id = ${csrId}
  `;
  const authority = await readSigningAuthority(
    sql,
    request?.station_id ?? null,
    connection.clientCertificateId,
  );
  if (authority == null) return 'no-authority';
  const { private_key_enc: privateKeyEnc } = authority;
  if (privateKeyEnc == null) return 'signs-by-hand';
  const fleet = await getOcppFleetHealth(sql);
  if (!everyOcppProcessTrusts(fleet.instances, authority.fingerprint)) {
    logger.warn(
      { csrId, authorityId: authority.id },
      'Charger certificate not signed: an OCPP server process does not trust the authority yet',
    );
    return 'waiting-for-servers';
  }
  const ca = openAuthority({ ...authority, private_key_enc: privateKeyEnc }, encryptionKey);
  if (ca == null) return 'failed';

  let result: StoredCertificate | ChargerAutoSignOutcome;
  try {
    const servedHosts = allServedHosts(fleet);
    result = await sql.begin((tx) => signPending(tx, ca, csrId, connection, servedHosts));
  } catch (err) {
    logger.error(
      { csrId, reason: err instanceof Error ? err.message : 'unknown' },
      'Charger certificate not signed; the request stays pending for the operator',
    );
    return 'failed';
  }
  if (typeof result === 'string') return result;

  await writeAudit(
    { table: certificateAuditLog, idColumn: 'certificate_id' },
    {
      entityId: String(csrId),
      entityIdSnapshot: String(csrId),
      action: 'csr_signed',
      actor: 'system',
      actorLabel: CHARGER_AUTO_SIGN_ACTOR_LABEL,
      after: {
        status: 'signed',
        stationId: result.stationDbId,
        certificateType: CHARGER_CERTIFICATE_TYPE,
        certificateId: result.certificateId,
        authorityId: ca.id,
      },
    },
    undefined,
    logger,
  );
  await publishSignedCertificate(pubsub, result);
  logger.info(
    { csrId, stationId: result.stationId, certificateId: result.certificateId },
    'Charger certificate signed and sent',
  );
  return 'signed';
}

/** One transaction: the request is decided again, signed, and its certificate stored. */
async function signPending(
  tx: postgres.TransactionSql,
  ca: ChargerCa,
  csrId: number,
  connection: RequestConnection,
  servedHosts: readonly string[],
): Promise<StoredCertificate | 'not-pending' | 'not-its-turn' | 'refused'> {
  const [request] = await tx<
    Array<{
      csr: string;
      station_id: string;
      /** What the station said it takes (MaxCertificateChainSize), asked by its open run. */
      max_chain: number | null;
    }>
  >`
    SELECT r.csr, r.station_id,
           (
             SELECT (i.progress #>> '{support,maxChainLength}')::int FROM certificate_installs i
             WHERE i.station_id = cs.id AND i.state NOT IN ('done', 'failed', 'cancelled')
           ) AS max_chain
    FROM pki_csr_requests r JOIN charging_stations cs ON cs.id = r.station_id
    WHERE r.id = ${csrId} AND r.status = 'pending'
      AND r.certificate_type = ${CHARGER_CERTIFICATE_TYPE}
    FOR UPDATE OF r
  `;
  if (request == null) return 'not-pending';
  // One signature at a time per charger, so the daily limit counts the one before.
  await tx`SELECT pg_advisory_xact_lock(hashtext(${`charger-certificate:${request.station_id}`}))`;
  // The run stays open until this is stored: the end of a run takes back the certificates signed
  // for it, and one signed after that would stay accepted.
  const [run] = await tx<{ asked: boolean; changing: boolean }[]>`
    SELECT requested_at IS NOT NULL AS asked,
           progress ? 'changing' AND NOT progress ? 'released' AS changing
    FROM certificate_installs
    WHERE station_id = ${request.station_id} AND state NOT IN ('done', 'failed', 'cancelled')
      AND kind <> 'server_root'
    FOR SHARE
  `;
  // It asked under an authority that signs by hand, without a place at the gate (S8), and repeats
  // its request now that another one signs: its run asks again once it has the place.
  if (connection.clientCertificateId != null && run?.asked === true && !run.changing) {
    return 'not-its-turn';
  }
  const decision = await decide(tx, request.station_id, request.csr, connection, servedHosts);
  if (decision?.sign !== true) return 'refused';
  const issued = await issueChargerCertificate(
    ca,
    request.csr,
    decision.commonName,
    new Date(),
    servedHosts,
  );
  if (request.max_chain != null && issued.chainPem.length > request.max_chain) {
    await tx`UPDATE pki_csr_requests SET refusal = 'chain_too_long' WHERE id = ${csrId}`;
    return 'refused';
  }
  const stored = await storeSignedCertificate(tx, {
    csrId,
    certificateChain: issued.chainPem,
    repeat: false,
    authorityId: ca.id,
  });
  if (typeof stored === 'string') throw new Error(`The certificate was not stored: ${stored}`);
  return stored;
}
