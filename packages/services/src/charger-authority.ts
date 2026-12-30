// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The certificate authorities that sign the client certificates of chargers. The only writer of
// charger_certificate_authorities. Nothing here returns a private key.

import type postgres from 'postgres';
import { settingAuditLog, writeAuditIn } from '@evtivity/database';
import type { WriteAuditArgs } from '@evtivity/database';
import { generateId } from '@evtivity/lib';
import { MAX_TRUSTED_AUTHORITIES } from '@evtivity/lib/charger-authority-limit';
import { authoritiesForControllers } from './accepted-certificates.js';
import { askRefusingControllersAgain } from './controller-trust.js';
import { toldOfProfile3Sql } from './station-security-state.js';

const CERTIFICATE_TYPE = 'ChargingStationCertificate';
/** The settings history shows the changes under this name; there is no setting of it. */
export const AUTHORITY_AUDIT_KEY = 'chargerCertificates.authority';

export interface NewAuthority {
  source: 'generated' | 'imported';
  organizationName: string;
  certificate: string;
  chain: string | null;
  /** Encrypted with SETTINGS_ENCRYPTION_KEY by the caller; null for one that signs by hand. */
  privateKeyEnc: string | null;
  /** Only for chargers that know only RSA, beside the one for all others. */
  rsaOnly: boolean;
  fingerprint: string;
  subject: string;
  serialNumber: string;
  validFrom: Date;
  validTo: Date;
}

export interface ChargerAuthority {
  id: string;
  status: 'signing' | 'trusted' | 'removed';
  source: 'generated' | 'imported';
  rsaOnly: boolean;
  /** It signs, but its private key is not in the CSMS. */
  signsByHand: boolean;
  organizationName: string;
  certificate: string;
  chain: string | null;
  fingerprint: string;
  subject: string;
  serialNumber: string;
  validFrom: Date;
  validTo: Date;
  createdAt: Date;
  removedAt: Date | null;
  /** Stations that sign in with a certificate it signed. */
  stations: number;
  /** When the last of these certificates ends. */
  lastCertificateEnds: Date | null;
  /** Stations that can sign in with nothing but a certificate it signed. */
  onlyWayIn: number;
  /** Stations that may still switch to security profile 3 with a certificate it signed. */
  mayStillSwitch: number;
}

/**
 * Every authority with what depends on it, newest first. Counted in one pass over the accepted
 * certificates, whatever the number of stations.
 *
 * A certificate counts as another way in only once the station accepted it or signed in with it:
 * one that was only sent may never have arrived.
 */
export async function listChargerAuthorities(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<ChargerAuthority[]> {
  const rows = await sql<ChargerAuthority[]>`
    WITH accepted AS (
      SELECT sc.id, sc.station_id, sc.authority_id, sc.valid_to, sc.last_used_at,
             cs.security_profile,
             ${sql.unsafe(toldOfProfile3Sql('cs'))} AS may_switch,
             sc.confirmed_at IS NOT NULL OR sc.last_used_at IS NOT NULL AS arrived
      FROM station_certificates sc
      JOIN charging_stations cs ON cs.id = sc.station_id
        AND cs.onboarding_status <> 'blocked' AND NOT cs.is_conformance
      LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
      WHERE sc.certificate_type = ${CERTIFICATE_TYPE} AND sc.status = 'active'
        AND a.status IS DISTINCT FROM 'removed' AND (sc.valid_to IS NULL OR sc.valid_to > now())
    ), current AS (
      SELECT DISTINCT ON (station_id) station_id, authority_id, valid_to
      FROM accepted WHERE security_profile = 3
      ORDER BY station_id, last_used_at DESC NULLS LAST, id DESC
    ), used AS (
      SELECT authority_id, count(*)::int AS stations, max(valid_to) AS last_ends
      FROM current WHERE authority_id IS NOT NULL GROUP BY authority_id
    ), sole AS (
      SELECT a.authority_id,
             count(DISTINCT a.station_id) FILTER (WHERE a.security_profile = 3)::int AS only_way_in,
             count(DISTINCT a.station_id) FILTER (WHERE a.may_switch)::int AS may_still_switch
      FROM accepted a
      WHERE a.authority_id IS NOT NULL AND (a.security_profile = 3 OR a.may_switch)
        AND NOT EXISTS (
          SELECT 1 FROM accepted o
          WHERE o.station_id = a.station_id AND o.arrived
            AND o.authority_id IS DISTINCT FROM a.authority_id
        )
      GROUP BY a.authority_id
    )
    SELECT ca.id, ca.status, ca.source, ca.rsa_only AS "rsaOnly",
           ca.status = 'signing' AND ca.private_key_enc IS NULL AS "signsByHand",
           ca.organization_name AS "organizationName",
           ca.certificate, ca.chain, ca.fingerprint, ca.subject,
           ca.serial_number AS "serialNumber", ca.valid_from AS "validFrom",
           ca.valid_to AS "validTo", ca.created_at AS "createdAt", ca.removed_at AS "removedAt",
           COALESCE(used.stations, 0) AS stations, used.last_ends AS "lastCertificateEnds",
           COALESCE(sole.only_way_in, 0) AS "onlyWayIn",
           COALESCE(sole.may_still_switch, 0) AS "mayStillSwitch"
    FROM charger_certificate_authorities ca
    LEFT JOIN used ON used.authority_id = ca.id
    LEFT JOIN sole ON sole.authority_id = ca.id
    ORDER BY ca.created_at DESC, ca.id DESC
  `;
  // The shared client of a process returns times as text.
  const date = (time: Date | null): Date | null => (time == null ? null : new Date(time));
  return rows.map((row) => ({
    ...row,
    validFrom: new Date(row.validFrom),
    validTo: new Date(row.validTo),
    createdAt: new Date(row.createdAt),
    removedAt: date(row.removedAt),
    lastCertificateEnds: date(row.lastCertificateEnds),
  }));
}

/** The authority that signs for all chargers but the RSA only ones, for the readiness check. */
export async function readSigningAuthority(sql: postgres.Sql): Promise<{
  fingerprint: string;
  subject: string;
  validTo: Date;
  privateKeyEnc: string | null;
} | null> {
  const [row] = await sql<
    { fingerprint: string; subject: string; validTo: Date; privateKeyEnc: string | null }[]
  >`
    SELECT fingerprint, subject, valid_to AS "validTo", private_key_enc AS "privateKeyEnc"
    FROM charger_certificate_authorities WHERE status = 'signing' AND NOT rsa_only
  `;
  return row == null ? null : { ...row, validTo: new Date(row.validTo) };
}

/**
 * Stores an authority that signs from now on; the one before of its kind (`rsaOnly`) stays trusted,
 * so every charger with a certificate of it keeps signing in. Its private key is erased: nothing signs with it any more.
 * `exists` when its certificate is or was stored already. `too_many` when the Local Controllers would
 * refuse the list with it (`MAX_TRUSTED_AUTHORITIES`): the one before keeps signing then. An ended one
 * that signs can always be replaced, or no charger could get a valid certificate any more.
 */
export async function storeChargerAuthority(
  sql: postgres.Sql,
  authority: NewAuthority,
  userId: string,
): Promise<{ id: string; replaced: string | null } | 'exists' | 'too_many'> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('charger-certificate-authority'))`;
    const known = await tx`
      SELECT 1 FROM charger_certificate_authorities WHERE fingerprint = ${authority.fingerprint}
    `;
    if (known.length > 0) return 'exists' as const;
    const [current] = await tx<{ ended: boolean }[]>`
      SELECT valid_to <= now() AS ended FROM charger_certificate_authorities
      WHERE status = 'signing' AND rsa_only = ${authority.rsaOnly}
    `;
    // The one before stays trusted, so each new one takes a place.
    const trusted = await authoritiesForControllers(tx);
    if (current?.ended !== true && trusted.length >= MAX_TRUSTED_AUTHORITIES) {
      return 'too_many' as const;
    }
    const [before] = await tx<{ id: string }[]>`
      UPDATE charger_certificate_authorities
      SET status = 'trusted', private_key_enc = NULL, updated_at = now()
      WHERE status = 'signing' AND rsa_only = ${authority.rsaOnly} RETURNING id
    `;
    const id = generateId('chargerCertificateAuthority');
    await tx`
      INSERT INTO charger_certificate_authorities
        (id, status, source, rsa_only, organization_name, certificate, chain, private_key_enc, fingerprint,
         subject, serial_number, valid_from, valid_to, created_by)
      VALUES (${id}, 'signing', ${authority.source}, ${authority.rsaOnly},
              ${authority.organizationName},
              ${authority.certificate}, ${authority.chain}, ${authority.privateKeyEnc},
              ${authority.fingerprint}, ${authority.subject.slice(0, 500)},
              ${authority.serialNumber}, ${authority.validFrom}, ${authority.validTo}, ${userId})
    `;
    return { id, replaced: before?.id ?? null };
  });
}

/** The stations a Stop Trusting locks out, now or after their next restart. */
export type LockedOut = Pick<ChargerAuthority, 'onlyWayIn' | 'mayStillSwitch'>;

/**
 * Ends the trust in a replaced authority, for good. The one that signs stays: another one has to
 * take its place first. The one for RSA only needs none. Only with the numbers the person saw
 * (`seen`): with others it changes nothing and returns those of now. The count, the change and its
 * audit row are one transaction. Its lock on the authority also holds back a certificate that is
 * being signed, which names it.
 */
export async function stopTrustingChargerAuthority(
  sql: postgres.Sql,
  id: string,
  seen: LockedOut,
  actor: Pick<WriteAuditArgs, 'actor' | 'actorUserId' | 'actorApiKeyId'>,
): Promise<'stopped' | 'not_found' | 'signing' | LockedOut> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('charger-certificate-authority'))`;
    await tx`SELECT 1 FROM charger_certificate_authorities WHERE id = ${id} FOR UPDATE`;
    const authority = (await listChargerAuthorities(tx)).find((ca) => ca.id === id);
    if (authority == null || authority.status === 'removed') return 'not_found';
    if (authority.status === 'signing' && !authority.rsaOnly) return 'signing';
    const { onlyWayIn, mayStillSwitch, stations, subject, status } = authority;
    if (onlyWayIn !== seen.onlyWayIn || mayStillSwitch !== seen.mayStillSwitch) {
      return { onlyWayIn, mayStillSwitch };
    }
    await tx`
      UPDATE charger_certificate_authorities
      SET status = 'removed', private_key_enc = NULL, removed_by = ${actor.actorUserId ?? null},
          removed_at = now(), updated_at = now()
      WHERE id = ${id}
    `;
    await askRefusingControllersAgain(tx);
    await writeAuditIn(
      tx,
      { table: settingAuditLog, idColumn: 'setting_key' },
      {
        entityId: AUTHORITY_AUDIT_KEY,
        entityIdSnapshot: AUTHORITY_AUDIT_KEY,
        action: 'updated',
        ...actor,
        before: { status },
        after: { status: 'removed' },
        facts: { subject, stations, onlyWayIn, mayStillSwitch },
      },
    );
    return 'stopped';
  });
}
