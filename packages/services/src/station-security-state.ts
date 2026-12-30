// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The password, the security profile and the pending profile of a station row, and beside them
// `station_security_changes`: the change that runs on the station now, the passwords the station
// may hold beside the one it uses, and whether it may still switch to its certificate after No
// Auth. This is the only writer of an existing row but for the sign-in, which settles the passwords
// (station-passwords.ts) and promotes the profile (authenticate.ts), both in packages/ocpp; guard:
// station-security-writer-guard.test.ts.
// Every writer locks the station row first, then its row here.

import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { AppError } from '@evtivity/lib';
import { client } from '@evtivity/database';

/** One change of a password or a profile ends this long after its start, whatever it waits for. */
export const SECURITY_CHANGE_DEADLINE_MS = 50_000;
/** The claim outlives the deadline: what is stored at the end belongs to the change. */
const CLAIM_SECONDS = 60;
/** Passwords the station may hold beside the one it uses. */
export const MAX_OFFERED_PASSWORDS = 3;
/** So long after a restart with the old password an offered one goes (`dropStalePasswords`). */
const OFFERED_STALE_HOURS = 24;

export interface SecurityChangeClaim {
  stationDbId: string;
  token: string;
}

/** The change does not hold the station any more: a setup code or a later change took it over. */
export class SecurityChangeEndedError extends AppError {
  constructor() {
    super('Another change of this station took over', 409, 'STATION_CHANGE_IN_PROGRESS');
  }
}

/** Takes the station for one change, or null while another one runs. It ends by itself. */
export async function claimSecurityChange(
  stationDbId: string,
): Promise<SecurityChangeClaim | null> {
  const token = randomUUID();
  const claimed = await client`
    INSERT INTO station_security_changes (station_id, claim_token, claimed_until)
    VALUES (${stationDbId}, ${token}, now() + make_interval(secs => ${CLAIM_SECONDS}))
    ON CONFLICT (station_id) DO UPDATE
    SET claim_token = excluded.claim_token, claimed_until = excluded.claimed_until,
        updated_at = now()
    WHERE station_security_changes.claimed_until IS NULL
      OR station_security_changes.claimed_until <= now()
    RETURNING station_id
  `;
  return claimed.length > 0 ? { stationDbId, token } : null;
}

/** Whether the change still holds the station: asked before each command it sends. */
export async function holdsSecurityChange(claim: SecurityChangeClaim): Promise<boolean> {
  const rows = await client`
    SELECT 1 FROM station_security_changes
    WHERE station_id = ${claim.stationDbId} AND claim_token = ${claim.token}
  `;
  return rows.length > 0;
}

export async function releaseSecurityChange(claim: SecurityChangeClaim): Promise<void> {
  await client`
    UPDATE station_security_changes
    SET claim_token = NULL, claimed_until = NULL, updated_at = now()
    WHERE station_id = ${claim.stationDbId} AND claim_token = ${claim.token}
  `;
}

/** What one write changes; everything left out stays. */
interface SecurityWrite {
  /** The hash of the password in use; null for none. */
  passwordHash?: string | null;
  securityProfile?: number;
  pendingSecurityProfile?: number | null;
  /** The pending profile is written only while this one is pending: never over a promotion. */
  whilePending?: number;
  /**
   * The passwords accepted beside the one in use. `insteadOfOldest`: a full list loses its oldest
   * one instead of refusing.
   */
  offered?: 'none' | { add: string; insteadOfOldest: boolean } | { remove: string };
  /** The offered password is stored on the station and waits for its restart. */
  passwordAfterRestart?: true;
  /** The station may still switch to its certificate although no profile is pending. */
  mayUseCertificate?: boolean;
}

/**
 * One write of a running change. It counts only while the change holds the station: what comes after
 * its end writes nothing (`SecurityChangeEndedError`). False when no more password can be offered.
 */
async function writeInChange(claim: SecurityChangeClaim, write: SecurityWrite): Promise<boolean> {
  return client.begin(async (tx) => {
    await tx`SELECT 1 FROM charging_stations WHERE id = ${claim.stationDbId} FOR NO KEY UPDATE`;
    const [held] = await tx<{ offered: string[] }[]>`
      SELECT offered_password_hashes AS offered FROM station_security_changes
      WHERE station_id = ${claim.stationDbId} AND claim_token = ${claim.token} FOR UPDATE
    `;
    if (held == null) throw new SecurityChangeEndedError();
    const { offered, mayUseCertificate, passwordAfterRestart } = write;
    if (offered != null || mayUseCertificate != null || passwordAfterRestart != null) {
      let next = held.offered;
      if (offered === 'none') next = [];
      else if (offered != null && 'remove' in offered) {
        next = next.filter((h) => h !== offered.remove);
      } else if (offered != null) {
        if (next.length >= MAX_OFFERED_PASSWORDS) {
          if (!offered.insteadOfOldest) return false;
          next = next.slice(1);
        }
        next = [...next, offered.add];
      }
      const none = next.length === 0;
      // A sign-in before the last offer says nothing about that password.
      const offers = offered != null && offered !== 'none' && 'add' in offered;
      await tx`
        UPDATE station_security_changes SET offered_password_hashes = ${next}::text[],
          offered_since = CASE WHEN ${none} THEN NULL ELSE COALESCE(offered_since, now()) END,
          last_offered_at = CASE WHEN ${offers} THEN now() ELSE last_offered_at END,
          old_password_used_at =
            CASE WHEN ${none || offers} THEN NULL ELSE old_password_used_at END,
          password_after_restart = NOT ${none}
            AND (password_after_restart OR ${passwordAfterRestart === true}),
          may_use_certificate = COALESCE(${mayUseCertificate ?? null}::boolean, may_use_certificate),
          updated_at = now()
        WHERE station_id = ${claim.stationDbId}
      `;
    }
    await writeStation(tx, claim.stationDbId, write);
    return true;
  });
}

async function writeStation(
  tx: postgres.TransactionSql,
  stationDbId: string,
  write: SecurityWrite,
): Promise<void> {
  const { passwordHash, securityProfile, pendingSecurityProfile, whilePending } = write;
  const columns = {
    ...(passwordHash !== undefined ? { basic_auth_password_hash: passwordHash } : {}),
    ...(securityProfile !== undefined ? { security_profile: securityProfile } : {}),
    ...(pendingSecurityProfile !== undefined
      ? { pending_security_profile: pendingSecurityProfile }
      : {}),
  };
  if (Object.keys(columns).length === 0) return;
  await tx`
    UPDATE charging_stations SET ${tx(columns)}, updated_at = now()
    WHERE id = ${stationDbId}
      ${whilePending == null ? tx`` : tx`AND pending_security_profile = ${whilePending}`}
  `;
}

/**
 * Before a password goes out: the sign-in accepts it beside the one in use from now on. False when
 * the station may hold `MAX_OFFERED_PASSWORDS` others; then nothing may be sent. A station that uses
 * no password gets in without one, so there the oldest goes (`insteadOfOldest`).
 */
export async function offerPassword(
  claim: SecurityChangeClaim,
  hash: string,
  { insteadOfOldest = false } = {},
): Promise<boolean> {
  return writeInChange(claim, { offered: { add: hash, insteadOfOldest } });
}

/** The station has stored the offered password and uses it after its next restart. */
export async function awaitRestartForPassword(claim: SecurityChangeClaim): Promise<void> {
  await writeInChange(claim, { passwordAfterRestart: true });
}

/** The station refused the password, or certainly never got it. */
export async function withdrawPassword(claim: SecurityChangeClaim, hash: string): Promise<void> {
  await writeInChange(claim, { offered: { remove: hash } });
}

/**
 * The station uses this password now, or an operator stored it for one that is configured on site.
 * `keepOffered` for a connected station that uses no password: it may switch to one it was sent.
 */
export async function usePassword(
  claim: SecurityChangeClaim,
  passwordHash: string,
  { keepOffered = false } = {},
): Promise<void> {
  await writeInChange(claim, { passwordHash, ...(keepOffered ? {} : { offered: 'none' }) });
}

/**
 * An operator ends every offered password: only the one in use counts from now on. A station that
 * uses one of them, or would at its next start, is locked out. False when none was offered.
 */
export async function endOfferedPasswords(claim: SecurityChangeClaim): Promise<boolean> {
  const [row] = await client<{ any: boolean }[]>`
    SELECT cardinality(offered_password_hashes) > 0 AS any FROM station_security_changes
    WHERE station_id = ${claim.stationDbId}
  `;
  await writeInChange(claim, { offered: 'none' });
  return row?.any === true;
}

/** The station has signed in with this password, or accepted it. */
export async function isPasswordInUse(stationDbId: string, passwordHash: string): Promise<boolean> {
  const rows = await client`
    SELECT 1 FROM charging_stations
    WHERE id = ${stationDbId} AND basic_auth_password_hash = ${passwordHash}
  `;
  return rows.length > 0;
}

/**
 * The profile sent to a station and not used yet; null takes it back. The sign-in accepts both until
 * the station connects with the new one. With `whilePending` it writes only while that profile is
 * the pending one, never over a promotion of that moment.
 */
export async function setPendingSecurityProfile(
  claim: SecurityChangeClaim,
  profile: number | null,
  whilePending?: number,
): Promise<void> {
  await writeInChange(claim, {
    pendingSecurityProfile: profile,
    ...(whilePending != null ? { whilePending } : {}),
  });
}

/**
 * The operator cancelled the pending profile. A station on No Auth gets in without a password, so
 * the ones that were sent for the new profile go too.
 */
export async function cancelPendingSecurityProfile(
  claim: SecurityChangeClaim,
  currentProfile: number,
): Promise<void> {
  await writeInChange(claim, {
    pendingSecurityProfile: null,
    ...(currentProfile === 0 ? { offered: 'none' as const } : {}),
  });
}

/**
 * The profile of an offline station, which is configured on site to match. A given password is the
 * one in use; without one, null removes it and undefined keeps it, the offered ones too.
 */
export async function setSecurityProfile(
  claim: SecurityChangeClaim,
  securityProfile: number,
  passwordHash: string | null | undefined,
): Promise<void> {
  await writeInChange(claim, {
    securityProfile,
    pendingSecurityProfile: null,
    ...(passwordHash !== undefined ? { passwordHash, offered: 'none' as const } : {}),
  });
}

/** Keeps, or ends, that the station may still switch to its certificate without a pending profile. */
export async function setMayUseCertificate(
  claim: SecurityChangeClaim,
  may: boolean,
): Promise<void> {
  await writeInChange(claim, { mayUseCertificate: may });
}

/**
 * Another host stands behind the station from now on (a setup code of a Local Controller). In the
 * transaction of the caller: a change that runs ends, nothing it sent or offered counts any more,
 * and it can store nothing later.
 */
export async function replaceStationSecurity(
  tx: postgres.TransactionSql,
  stationDbId: string,
  access: { passwordHash: string; securityProfile: number },
): Promise<void> {
  await writeStation(tx, stationDbId, { ...access, pendingSecurityProfile: null });
  await tx`
    UPDATE station_security_changes
    SET offered_password_hashes = '{}', offered_since = NULL, old_password_used_at = NULL,
        password_after_restart = false, may_use_certificate = false, claim_token = NULL,
        claimed_until = NULL, updated_at = now()
    WHERE station_id = ${stationDbId}
  `;
}

/**
 * The pending profile 3 of an installation (certificate-install.ts), in its transaction: opened, or
 * taken back while it is still pending. No change of an operator starts while one is open.
 */
export async function setInstallationProfile(
  tx: postgres.TransactionSql,
  stationDbId: string,
  open: boolean,
): Promise<void> {
  await writeStation(
    tx,
    stationDbId,
    open ? { pendingSecurityProfile: 3 } : { pendingSecurityProfile: null, whilePending: 3 },
  );
}

/**
 * Ends the offered passwords of the stations that have not taken them: a day after such a station
 * restarted and came back with the old one, while it is online, has not said that it needs a restart
 * and no change runs. A sign-in with the old one alone proves nothing: the station may use the new
 * one at its next start. Returns the stations.
 */
export async function dropStalePasswords(sql: postgres.Sql): Promise<string[]> {
  const dropped = await sql<{ id: string }[]>`
    WITH station AS MATERIALIZED (
      SELECT cs.id FROM charging_stations cs
      JOIN station_security_changes ssc ON ssc.station_id = cs.id
      WHERE ssc.old_password_restart_at <= now() - make_interval(hours => ${OFFERED_STALE_HOURS})
        AND cs.is_online
      FOR NO KEY UPDATE OF cs SKIP LOCKED
    )
    UPDATE station_security_changes
    SET offered_password_hashes = '{}', offered_since = NULL, old_password_used_at = NULL,
        old_password_restart_at = NULL, updated_at = now()
    WHERE station_id IN (SELECT id FROM station) AND NOT password_after_restart
      AND old_password_restart_at >= old_password_used_at
      AND old_password_restart_at <= now() - make_interval(hours => ${OFFERED_STALE_HOURS})
      AND (claimed_until IS NULL OR claimed_until <= now())
    RETURNING station_id AS id
  `;
  return dropped.map((row) => row.id);
}

/** Two passwords of a station are accepted, for the Security tab. */
export interface OfferedPassword {
  since: Date;
  /** The station uses the new one after its next restart. */
  restartNeeded: boolean;
}

export async function offeredPasswordOf(
  sql: postgres.Sql,
  stationDbId: string,
): Promise<OfferedPassword | null> {
  // Text over the client Drizzle shares.
  const [row] = await sql<{ since: Date | string; restart: boolean }[]>`
    SELECT ssc.offered_since AS since, ssc.password_after_restart AS restart
    FROM station_security_changes ssc JOIN charging_stations cs ON cs.id = ssc.station_id
    WHERE cs.id = ${stationDbId} AND cs.security_profile IN (1, 2)
      AND cs.basic_auth_password_hash IS NOT NULL AND ssc.offered_since IS NOT NULL
  `;
  return row == null ? null : { since: new Date(row.since), restartNeeded: row.restart };
}

/** SQL: station `alias` was told of security profile 3 and is not on it. It may still switch. */
export function toldOfProfile3Sql(alias: string): string {
  return `(${alias}.security_profile < 3 AND (${alias}.pending_security_profile = 3 OR EXISTS (
    SELECT 1 FROM station_security_changes ssc
    WHERE ssc.station_id = ${alias}.id AND ssc.may_use_certificate)))`;
}

/** SQL: a change runs on station `alias` (a column with its id) now. */
export function securityChangeRunsSql(stationIdColumn: string): string {
  return `EXISTS (SELECT 1 FROM station_security_changes ssc
    WHERE ssc.station_id = ${stationIdColumn} AND ssc.claimed_until > now())`;
}
