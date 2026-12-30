// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MEMBER_CERTIFICATE_HEADER } from '@evtivity/lib/local-controller';
import { STATION_IDENTITY } from '@evtivity/lib/station-identity';
import { openStationQueue } from '../station-queue.js';
import type { StationQueue } from '../station-queue.js';
import { X509Certificate } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type postgres from 'postgres';
import {
  getRegistrationPolicy,
  isLocalControllerEnabled,
  stationAuditLog,
  writeAudit,
} from '@evtivity/database';
import type { Logger } from '@evtivity/lib';
import { certificatesShown } from '@evtivity/services/accepted-certificates';
import type { KnownCertificate } from '@evtivity/services/accepted-certificates';
import { logConnectionEvent, logConnectionFailure } from './connection-log.js';
import { hasSimulatorMarker, reconcileSimulatorIdentity } from './simulator-identity.js';
import { offeredSubprotocols, selectOcppSubprotocol } from '../subprotocol.js';
import type { OcppSubprotocol } from '../subprotocol.js';
import { StationPasswordVerifier } from './station-password-verifier.js';
import { confirmStationPassword } from './station-passwords.js';
import { confirmUsedCertificate } from '../../services/pki/station-certificate-signing.js';

// Callers without their own verifier (tests, tools) check every password with
// argon2, cache nothing and keep no failed-attempt backoff. OcppServer passes
// its own, with a cache and the backoff.
const uncachedVerifier = new StationPasswordVerifier({ cache: null, backoff: null });

export type AuthFailure =
  | 'unknown_station'
  | 'blocked'
  | 'tls_required'
  | 'client_certificate'
  | 'credentials'
  | 'locked_out'
  | 'local_controller_disabled'
  | 'unavailable';

/** A `station_certificates` row a connection signed in with. */
export interface ClientCertificate {
  id: number;
  /** The CSMS's own authority signed it. */
  managed: boolean;
  /**
   * It ended, and an operator allowed exactly this certificate (Allow Expired Certificate). The
   * station may then only renew it (A00.FR.429).
   */
  expired: boolean;
  /** This connection wrote the time of its use: the first one ever, or the first in an hour. */
  use: 'first' | 'again' | null;
}

export interface AuthResult {
  authenticated: boolean;
  stationId: string | null;
  stationDbId: string | null;
  error?: string | undefined;
  failure?: AuthFailure | undefined;
  /** 'locked_out' only: seconds until the station may try a password again. */
  retryAfterSeconds?: number | undefined;
  /** `charging_stations.onboarding_status` at connect (authenticated results). */
  onboardingStatus?: string | undefined;
  /**
   * The station is pending and the registration policy requires approval, so
   * its BootNotification would be answered Pending. The connection then starts
   * at boot status Pending and the boot guard refuses other CALLs.
   */
  awaitingApproval?: boolean | undefined;
  /** The connection is a Local Controller's own (charging_stations.kind local_controller). */
  localController?: boolean | undefined;
  /** The station is a Local Controller member (charging_stations.local_controller_id set). */
  localControllerMember?: boolean | undefined;
  /**
   * The charging_stations.id of the Local Controller whose client certificate
   * opened this member connection (profile 3, LC.083). Unset for a direct
   * connection and for a profile 2 member (its password is relayed as is).
   */
  viaLocalControllerId?: string | undefined;
  /** The security profile the connection signed in with. */
  securityProfile?: number | undefined;
  /** The registered client certificate the station itself signed in with (profile 3). */
  clientCertificate?: ClientCertificate | undefined;
  /**
   * The certificate of the Local Controller that opened the connection for it. The connection rests
   * on both and ends with either (safety rule S24).
   */
  relayCertificate?: ClientCertificate | undefined;
  /** The station's message queue as this connection starts (station-queue.ts). */
  queue?: StationQueue | undefined;
}

export interface AuthRejection {
  status: number;
  message: string;
  headers?: Record<string, string>;
}

// HTTP response for a rejected WebSocket upgrade. Stations that send Basic
// auth only after a challenge (RFC 7617) need 401 with WWW-Authenticate; a
// challenge is only offered where Basic auth applies and the transport is
// acceptable (SP1, or SP2 over TLS). OCPP-J 1.6 recommends 404 for an unknown
// charge point identity.
export function rejectionFor(auth: AuthResult): AuthRejection {
  switch (auth.failure) {
    case 'credentials':
      return {
        status: 401,
        message: 'Unauthorized',
        headers: { 'WWW-Authenticate': 'Basic realm="OCPP", charset="UTF-8"' },
      };
    case 'tls_required':
    case 'client_certificate':
      return { status: 401, message: 'Unauthorized' };
    case 'unknown_station':
      return { status: 404, message: 'Not Found' };
    case 'blocked':
    case 'local_controller_disabled':
      return { status: 403, message: 'Forbidden' };
    case 'locked_out':
      return {
        status: 429,
        message: 'Too Many Requests',
        headers: { 'Retry-After': String(Math.max(1, auth.retryAfterSeconds ?? 1)) },
      };
    case 'unavailable':
    case undefined:
      return serviceUnavailable();
  }
}

// A refused upgrade during a reconnect wave or a database outage. Retry-After
// (RFC 9110) tells a station that honors it when to come back; the jitter
// spreads those retries instead of returning the whole wave at once.
export const RETRY_AFTER_BASE_SECONDS = 10;
export const RETRY_AFTER_JITTER_SECONDS = 10;

export function serviceUnavailable(random: () => number = Math.random): AuthRejection {
  const seconds =
    RETRY_AFTER_BASE_SECONDS + Math.floor(random() * (RETRY_AFTER_JITTER_SECONDS + 1));
  return {
    status: 503,
    message: 'Service Unavailable',
    headers: { 'Retry-After': String(seconds) },
  };
}

/** The SHA-256 fingerprint (`AA:BB:...`) of a stored PEM certificate; null when it does not parse. */
function certificateFingerprint(pem: unknown): string | null {
  if (typeof pem !== 'string') return null;
  try {
    return new X509Certificate(pem).fingerprint256;
  } catch {
    // fail-open: an unreadable stored certificate matches nothing, so the connection is refused
    return null;
  }
}

// The auth scheme is case-insensitive (RFC 9110 11.1).
const BASIC_SCHEME = /^basic /i;

/** The username and password of a Basic Authorization header, else null. */
export function parseBasicCredentials(
  header: string | undefined,
): { username: string; password: string } | null {
  if (header == null || !BASIC_SCHEME.test(header)) return null;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf-8');
  const colonIndex = decoded.indexOf(':');
  return {
    username: colonIndex >= 0 ? decoded.slice(0, colonIndex) : decoded,
    password: colonIndex >= 0 ? decoded.slice(colonIndex + 1) : '',
  };
}

// OCPP identifierString characters (2.1 Part 2 and 1.6 CiString identities):
// a-z, A-Z, 0-9 and * - _ = : + | @ .

/**
 * The station identity from the OCPP WebSocket URL, `/<stationId>`. The one
 * path segment is percent-decoded (a station may encode `|` or `@`), then
 * must be 1 to 128 identifierString characters.
 */
export function extractStationId(url: string | undefined): string | null {
  if (url == null) return null;
  const match = /^\/([^/?#]+)$/.exec(url);
  const segment = match?.[1];
  if (segment == null) return null;
  let stationId: string;
  try {
    stationId = decodeURIComponent(segment);
  } catch (err) {
    if (err instanceof URIError) return null;
    throw err;
  }
  return STATION_IDENTITY.test(stationId) ? stationId : null;
}

export async function authenticateConnection(
  req: IncomingMessage,
  logger: Logger,
  sql: postgres.Sql | null,
  clientIp: string | null = req.socket.remoteAddress ?? null,
  viaTls: boolean = 'encrypted' in req.socket && req.socket.encrypted === true,
  verifier: StationPasswordVerifier = uncachedVerifier,
  // A client CA (OCPP_TLS_CA) is configured. Without one Node checks client
  // certificates against its public roots, so profile 3 is refused.
  clientCaConfigured = true,
): Promise<AuthResult> {
  const stationId = extractStationId(req.url);
  if (stationId == null) {
    return {
      authenticated: false,
      stationId: null,
      stationDbId: null,
      error: 'Missing station ID in URL',
      failure: 'unknown_station',
    };
  }

  // Without a database connection, reject in production, allow in test
  if (sql == null) {
    if (process.env['NODE_ENV'] === 'test') {
      logger.warn({ stationId }, 'No database connection; skipping auth validation (test mode)');
      return { authenticated: true, stationId, stationDbId: null };
    }
    logger.error({ stationId }, 'No database connection; rejecting connection');
    return {
      authenticated: false,
      stationId,
      stationDbId: null,
      error: 'Database unavailable',
      failure: 'unavailable',
    };
  }

  // Look up station in database
  // The paired simulator row (if any) rides along so a simulator-flagged
  // station needs no second lookup (see simulator-identity.ts).
  const rows = await sql`
    SELECT cs.id, cs.security_profile, cs.pending_security_profile, cs.basic_auth_password_hash,
           cs.availability, cs.onboarding_status, cs.is_simulator, cs.ocpp_protocol,
           cs.local_controller_id, cs.kind, ssc.offered_password_hashes,
           css.enabled AS css_enabled, css.marker_seen_at AS css_marker_seen_at
    FROM charging_stations cs
    LEFT JOIN station_security_changes ssc ON ssc.station_id = cs.id
    LEFT JOIN css_stations css ON css.station_id = cs.station_id
    WHERE cs.station_id = ${stationId}
  `;
  const station = rows[0] as
    | {
        id: string;
        security_profile: number;
        pending_security_profile: number | null;
        basic_auth_password_hash: string | null;
        availability: string;
        onboarding_status: string;
        is_simulator?: boolean | null;
        ocpp_protocol?: string | null;
        local_controller_id?: string | null;
        kind?: string | null;
        offered_password_hashes?: string[] | null;
        css_enabled?: boolean | null;
        css_marker_seen_at?: Date | null;
      }
    | undefined;

  if (station == null) {
    logger.warn({ stationId }, 'Connection rejected: unknown station');
    return {
      authenticated: false,
      stationId,
      stationDbId: null,
      error: 'Unknown station',
      failure: 'unknown_station',
    };
  }

  if (station.onboarding_status === 'blocked') {
    logger.warn({ stationId }, 'Connection rejected: station is blocked');
    return {
      authenticated: false,
      stationId,
      stationDbId: station.id,
      error: 'Station is blocked',
      failure: 'blocked',
    };
  }

  // While Local Controllers are off, a controller's own connection is refused:
  // the CSMS does no controller work, so nothing on
  // its connection is wanted. A failed switch read counts as off.
  if (station.kind === 'local_controller' && !(await isLocalControllerEnabled())) {
    logger.warn({ stationId }, 'Connection rejected: Local Controllers are off');
    return {
      authenticated: false,
      stationId,
      stationDbId: station.id,
      error: 'Local Controllers are off',
      failure: 'local_controller_disabled',
    };
  }

  // Pending stations are allowed to connect so operators can send OCPP commands
  // during onboarding. Charging is blocked at the API level instead.
  // Blocked stations are rejected here at the connection level.

  const remoteAddress = clientIp;
  const ctx = {
    req,
    sql,
    logger,
    stationId,
    station,
    remoteAddress,
    viaTls,
    verifier,
    clientCaConfigured,
  };

  // An upgrade sent to the station is pending until the station connects with
  // the new profile. Try it first; on success promote it, after which the old
  // profile is no longer accepted (OCPP 2.1 A05.FR.07). Its failures are not
  // logged: until the station switches, every connection fails this check.
  const pending = station.pending_security_profile;
  let result: AuthResult | null = null;
  let usedProfile = station.security_profile;
  // Only an upgrade is ever pending: a lower or equal value is ignored,
  // so a stray row never lets a station connect on a weaker profile.
  if (pending != null && pending > station.security_profile) {
    const matched = await authenticateForProfile(pending, ctx, false);
    // An ended certificate an operator allowed opens for a few days only: it must not close the
    // old way in (S2).
    const ended = matched.clientCertificate?.expired === true;
    const upgraded = ended ? null : await useCertificates(sql, matched, logger);
    if (upgraded?.authenticated === true) {
      const promoted = await promotePendingSecurityProfile(
        sql,
        station.id,
        station.security_profile,
        pending,
        remoteAddress,
        logger,
      );
      if (promoted) {
        result = upgraded;
        usedProfile = pending;
      }
    }
  }
  result ??= await useCertificates(
    sql,
    await authenticateForProfile(station.security_profile, ctx, true),
    logger,
  );

  // A pending station whose BootNotification would be answered Pending starts
  // its connection at boot status Pending (the boot guard refuses other CALLs
  // until a BootNotification is Accepted, OCPP 2.1 B02.FR.09). The policy
  // reader is cached and falls back to approval-required on a failed read,
  // as the BootNotification handler does.
  if (result.authenticated) {
    const awaitingApproval =
      station.onboarding_status === 'pending' &&
      (await getRegistrationPolicy()) === 'approval-required';
    result = {
      ...result,
      securityProfile: usedProfile,
      onboardingStatus: station.onboarding_status,
      awaitingApproval,
      ...(station.kind === 'local_controller' ? { localController: true } : {}),
      ...(station.local_controller_id != null ? { localControllerMember: true } : {}),
    };
  }

  // A simulator-flagged station: tell the simulator from a real station that
  // uses its identity. Never changes the outcome of the authentication.
  if (result.authenticated && station.is_simulator === true) {
    await reconcileSimulatorIdentity(
      sql,
      {
        stationDbId: station.id,
        stationId,
        securityProfile: usedProfile,
        markerPresent: hasSimulatorMarker(req),
        pairing:
          station.css_enabled == null
            ? null
            : { enabled: station.css_enabled, markerSeenAt: station.css_marker_seen_at ?? null },
        remoteAddress,
      },
      logger,
    );
  }

  // Store the negotiated protocol before the upgrade completes, so it is in the
  // database before the station can send a message and before any projection
  // marks it online. The station.Connected projection also writes it, but it
  // can run after a projection of the station's first messages has marked the
  // station online (inbound message logs are not persisted to domain_events,
  // so they reach the projection queue first), and an API call in that window
  // read a missing or previous protocol (OCPP_VERSION_MISMATCH).
  if (result.authenticated) {
    const protocol = selectOcppSubprotocol(
      offeredSubprotocols(req.headers['sec-websocket-protocol']),
    );
    if (protocol != null && protocol !== station.ocpp_protocol) {
      await storeNegotiatedProtocol(sql, station.id, protocol, logger);
    }
    // Before the station can send: what it has queued is older than now.
    result = { ...result, queue: (await openStationQueue(sql, station.id, logger)) ?? undefined };
  }
  return result;
}

/**
 * The Local Controller whose active ChargingStationCertificate is the
 * presented certificate, with that certificate, when `localControllerId` (the
 * member's charging_stations.local_controller_id) names a registered
 * controller. Null otherwise: a non-member, a member at another site than its
 * controller, another controller's certificate, a revoked or replaced
 * certificate (plan 8.2, I10), a certificate of a removed authority.
 */
export async function localControllerCertificateMatch(
  sql: postgres.Sql,
  memberDbId: string,
  localControllerId: string | null,
  normalizedSerial: string,
  presentedFingerprint: string | undefined,
): Promise<{ localControllerId: string; certificate: ClientCertificate } | null> {
  if (localControllerId == null || presentedFingerprint == null) return null;
  if (!(await isLocalControllerEnabled())) return null;
  const rows = await sql<CertificateRow[]>`
    SELECT sc.id, sc.certificate, sc.authority_id,
           sc.last_used_at IS NULL AS never_used,
           sc.last_used_at < now() - interval '1 hour' AS use_due
    FROM station_certificates sc
    JOIN charging_stations lc ON lc.id = sc.station_id
    LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
    WHERE sc.station_id = ${localControllerId}
      AND lc.kind = 'local_controller'
      AND lc.security_profile = 3
      AND lc.onboarding_status <> 'blocked'
      AND UPPER(REGEXP_REPLACE(sc.serial_number, '[^0-9A-Fa-f]', '', 'g')) = ${normalizedSerial}
      AND sc.status = 'active'
      AND a.status IS DISTINCT FROM 'removed'
      AND sc.certificate_type = 'ChargingStationCertificate'
      AND EXISTS (
        SELECT 1 FROM charging_stations m
        WHERE m.id = ${memberDbId} AND m.local_controller_id = lc.id AND m.site_id = lc.site_id
      )
    LIMIT 10
  `;
  const row = rows.find((r) => certificateFingerprint(r.certificate) === presentedFingerprint);
  return row == null ? null : { localControllerId, certificate: clientCertificateOf(row) };
}

/**
 * S18: the controller names the certificate a member signed in with. `certificate`: one the CSMS
 * knows for this member and accepts now. `refused`: one it revoked, that has ended, or of another
 * station. `unknown`: none was named, or one of an authority only the controller knows; the member is
 * then accepted by the controller's certificate alone, as from a controller before this version.
 */
async function memberCertificate(
  sql: postgres.Sql,
  memberDbId: string,
  header: string | string[] | undefined,
): Promise<{ certificate: ClientCertificate } | 'refused' | 'unknown'> {
  if (header == null) return 'unknown';
  if (typeof header !== 'string' || !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(header)) {
    return 'refused';
  }
  const rows = await certificatesShown(sql, header, memberDbId);
  const row = rows.find((r) => r.counts && r.stationId === memberDbId);
  if (row != null) return { certificate: { ...signedInWith(row), expired: false } };
  return rows.length > 0 ? 'refused' : 'unknown';
}

interface CertificateRow {
  id: number;
  certificate: string;
  authority_id: string | null;
  never_used: boolean;
  /** Its last use was recorded more than an hour ago; null when never used. */
  use_due: boolean | null;
}

const signedInWith = (
  row: Pick<KnownCertificate, 'id' | 'authorityId' | 'neverUsed' | 'useDue'>,
): Omit<ClientCertificate, 'expired'> => ({
  id: row.id,
  managed: row.authorityId != null,
  use: row.neverUsed ? 'first' : row.useDue === true ? 'again' : null,
});

const clientCertificateOf = (row: CertificateRow, expired = false): ClientCertificate => ({
  ...signedInWith({
    id: row.id,
    authorityId: row.authority_id,
    neverUsed: row.never_used,
    useDue: row.use_due,
  }),
  expired,
});

/**
 * The station's certificate that ended and that an operator allowed for a few days. An ended
 * certificate of a trusted and of an unknown authority fail the TLS check with the same error, so
 * only the SHA-256 fingerprint of a certificate the CSMS's own authority issued to this station
 * counts here, never the serial number and never the error text.
 */
async function allowedExpiredCertificate(
  sql: postgres.Sql,
  stationDbId: string,
  presentedFingerprint: string | undefined,
): Promise<ClientCertificate | null> {
  if (presentedFingerprint == null) return null;
  const rows = await sql<CertificateRow[]>`
    SELECT sc.id, sc.certificate, sc.authority_id,
           sc.last_used_at IS NULL AS never_used,
           sc.last_used_at < now() - interval '1 hour' AS use_due
    FROM station_certificates sc
    JOIN charger_certificate_authorities a ON a.id = sc.authority_id
    WHERE sc.station_id = ${stationDbId}
      AND sc.fingerprint = ${presentedFingerprint}
      AND sc.status IN ('active', 'expired')
      AND a.status <> 'removed'
      AND sc.certificate_type = 'ChargingStationCertificate'
      AND sc.expired_allowed_until > now()
    LIMIT 10
  `;
  const row = rows.find((r) => certificateFingerprint(r.certificate) === presentedFingerprint);
  return row == null ? null : clientCertificateOf(row, true);
}

/** `useCertificate` for every certificate the sign-in rests on; one that does not count refuses it. */
async function useCertificates(
  sql: postgres.Sql,
  auth: AuthResult,
  logger: Logger,
): Promise<AuthResult> {
  const own = await useCertificate(sql, auth, 'clientCertificate', logger);
  return useCertificate(sql, own, 'relayCertificate', logger);
}

/**
 * Writes when the CSMS last saw the certificate of a sign-in: its first use at once, then at most
 * once an hour. Two connections at once write once. The first use is also the last check: a station
 * that is connected with a new certificate throws its old way in away (A02.FR.10, A05.FR.06), so
 * a certificate taken back since the lookup is refused, and one whose use cannot be stored must
 * wait: a failed installation takes back what was never used. A later use is fail-open.
 */
async function useCertificate(
  sql: postgres.Sql,
  auth: AuthResult,
  proof: 'clientCertificate' | 'relayCertificate',
  logger: Logger,
): Promise<AuthResult> {
  const certificate = auth[proof];
  // An expired one is asked for each time: its permission may end in this moment.
  if (!auth.authenticated || certificate == null) return auth;
  if (certificate.use == null && !certificate.expired) return auth;
  const refused = (failure: AuthFailure, error: string): AuthResult => ({
    authenticated: false,
    stationId: auth.stationId,
    stationDbId: auth.stationDbId,
    error,
    failure,
  });
  try {
    // With another certificate Allow Expired Certificate has done its work: the expired one ends
    // in the same statement, not some days later.
    const written = await sql`
      WITH used AS (
        UPDATE station_certificates SET last_used_at = now(), updated_at = now()
        WHERE id = ${certificate.id} AND status <> 'revoked'
          AND CASE WHEN ${certificate.expired} THEN expired_allowed_until > now()
            ELSE last_used_at IS NULL OR last_used_at < now() - interval '1 hour' END
        RETURNING id, station_id
      ), over AS (
        UPDATE station_certificates old SET expired_allowed_until = NULL, updated_at = now()
        FROM used
        WHERE ${!certificate.expired} AND old.station_id = used.station_id AND old.id <> used.id
          AND old.expired_allowed_until IS NOT NULL
      )
      SELECT id FROM used
    `;
    if (written.length > 0) {
      // Its answer to CertificateSigned may have been lost: the certificate works.
      void confirmUsedCertificate(sql, certificate.id);
      return auth;
    }
    if (certificate.expired) {
      return refused('client_certificate', 'The expired client certificate is allowed no more');
    }
    const [row] = await sql`SELECT status FROM station_certificates WHERE id = ${certificate.id}`;
    if (row?.['status'] === 'revoked') {
      return refused('client_certificate', 'Client certificate was taken back');
    }
    return { ...auth, [proof]: { ...certificate, use: null } };
  } catch (err) {
    logger.warn({ err, certificateId: certificate.id }, 'Use of a client certificate not recorded');
    if (certificate.use === 'first' || certificate.expired)
      return refused('unavailable', 'Database unavailable');
    return { ...auth, [proof]: { ...certificate, use: null } };
  }
}

async function storeNegotiatedProtocol(
  sql: postgres.Sql,
  stationDbId: string,
  protocol: OcppSubprotocol,
  logger: Logger,
): Promise<void> {
  // Fail open: the station authenticated, and the station.Connected projection
  // writes the protocol too, so a failed write only reopens the short window
  // above for this connection.
  try {
    await sql`
      UPDATE charging_stations
      SET ocpp_protocol = ${protocol}, updated_at = now()
      WHERE id = ${stationDbId} AND ocpp_protocol IS DISTINCT FROM ${protocol}
    `;
  } catch (err) {
    logger.warn(
      { err, stationDbId, protocol },
      'Failed to store the negotiated OCPP protocol at connection',
    );
  }
}

interface ProfileAuthContext {
  req: IncomingMessage;
  sql: postgres.Sql;
  logger: Logger;
  stationId: string;
  station: {
    id: string;
    basic_auth_password_hash: string | null;
    /** Passwords that were sent and that the station may hold beside that one. */
    offered_password_hashes?: string[] | null;
    local_controller_id?: string | null;
  };
  remoteAddress: string | null;
  // TLS on the socket, or reported by a trusted load balancer that ended it.
  viaTls: boolean;
  verifier: StationPasswordVerifier;
  clientCaConfigured: boolean;
}

async function authenticateForProfile(
  securityProfile: number,
  ctx: ProfileAuthContext,
  logFailures: boolean,
): Promise<AuthResult> {
  const {
    req,
    sql,
    logger,
    stationId,
    station,
    remoteAddress,
    viaTls,
    verifier,
    clientCaConfigured,
  } = ctx;
  // Failures are aggregated per station, reason and minute.
  const logEvent = logFailures ? logConnectionFailure : async (): Promise<void> => {};

  // SP0: no authentication required
  if (securityProfile === 0) {
    logger.debug({ stationId }, 'SP0: accepting connection without credentials');
    return { authenticated: true, stationId, stationDbId: station.id };
  }

  // SP3: require TLS + valid client certificate (no password needed)
  if (securityProfile === 3) {
    const isTls = 'encrypted' in req.socket && req.socket.encrypted === true;
    if (!isTls) {
      await logEvent(
        sql,
        station.id,
        'auth_failed',
        remoteAddress,
        {
          reason: 'SP3 requires TLS',
        },
        logger,
      );
      return {
        authenticated: false,
        stationId,
        stationDbId: station.id,
        error: 'SP3 requires TLS',
        failure: 'tls_required',
      };
    }

    if (!clientCaConfigured) {
      await logEvent(
        sql,
        station.id,
        'auth_failed',
        remoteAddress,
        {
          reason:
            'No charger certificate authority is trusted (none stored in the CSMS, OCPP_TLS_CA not set)',
        },
        logger,
      );
      return {
        authenticated: false,
        stationId,
        stationDbId: station.id,
        error: 'Security profile 3 needs a charger certificate authority or OCPP_TLS_CA',
        failure: 'client_certificate',
      };
    }

    // The TLS server hands a TLSSocket; only its peer certificate check is read.
    const tlsSocket = req.socket as unknown as Pick<
      import('node:tls').TLSSocket,
      'getPeerCertificate' | 'authorized' | 'authorizationError'
    >;
    const cert = tlsSocket.getPeerCertificate();
    if (Object.keys(cert).length === 0) {
      await logEvent(
        sql,
        station.id,
        'auth_failed',
        remoteAddress,
        {
          reason: 'No client certificate presented',
        },
        logger,
      );
      return {
        authenticated: false,
        stationId,
        stationDbId: station.id,
        error: 'Client certificate required for SP3',
        failure: 'client_certificate',
      };
    }

    const presentedFingerprint = (cert as { fingerprint256?: string }).fingerprint256;
    if (!tlsSocket.authorized) {
      const authError = tlsSocket.authorizationError;
      const allowed =
        String(authError) === 'CERT_HAS_EXPIRED'
          ? await allowedExpiredCertificate(sql, station.id, presentedFingerprint)
          : null;
      if (allowed != null) {
        logger.info(
          { stationId, certificateId: allowed.id },
          'SP3: authenticated with an ended client certificate an operator allowed',
        );
        return {
          authenticated: true,
          stationId,
          stationDbId: station.id,
          clientCertificate: allowed,
        };
      }
      await logEvent(
        sql,
        station.id,
        'auth_failed',
        remoteAddress,
        {
          reason: 'Client certificate rejected',
          error: String(authError),
        },
        logger,
      );
      return {
        authenticated: false,
        stationId,
        stationDbId: station.id,
        error: 'Client certificate not trusted',
        failure: 'client_certificate',
      };
    }

    // Defense in depth: the CA chain check above only proves the cert was
    // issued by a trusted CA. It does NOT prove this cert belongs to THIS
    // station. Without the per-station serial check, any station holding a
    // valid CA-signed cert could impersonate any other SP3 station. Match
    // on (stationId, serialNumber, active, ChargingStationCertificate).
    // Node's getPeerCertificate() can leave serialNumber undefined when the
    // cert lacks the extension entirely; the prior `=== ''` check missed
    // that case and the DB-lookup branch below silently returned "serial
    // not registered" instead of the real "no serial" reason. Cover both.
    const certSerial = cert.serialNumber as string | undefined;
    if (certSerial == null || certSerial === '') {
      await logEvent(
        sql,
        station.id,
        'auth_failed',
        remoteAddress,
        {
          reason: 'Client certificate missing serial number',
        },
        logger,
      );
      return {
        authenticated: false,
        stationId,
        stationDbId: station.id,
        error: 'Client certificate missing serial number',
        failure: 'client_certificate',
      };
    }
    // Node returns the serial uppercase without separators; normalize the DB
    // side too in case it was stored from a different source.
    const normalizedSerial = certSerial.toUpperCase().replace(/[^0-9A-F]/g, '');
    const certRows = await sql<CertificateRow[]>`
      SELECT sc.id, sc.certificate, sc.authority_id,
             sc.last_used_at IS NULL AS never_used,
             sc.last_used_at < now() - interval '1 hour' AS use_due
      FROM station_certificates sc
      LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
      WHERE sc.station_id = ${station.id}
        AND UPPER(REGEXP_REPLACE(sc.serial_number, '[^0-9A-Fa-f]', '', 'g')) = ${normalizedSerial}
        AND sc.status = 'active'
        AND a.status IS DISTINCT FROM 'removed'
        AND sc.certificate_type = 'ChargingStationCertificate'
      LIMIT 10
    `;
    // A serial is unique per issuer only: the presented certificate must be the
    // registered one, compared by its SHA-256 fingerprint.
    const registered = certRows.find(
      (row) => certificateFingerprint(row.certificate) === presentedFingerprint,
    );
    // LC.083: a member of a Local Controller is relayed with the controller's
    // own client certificate. It is accepted only for the controller whose id
    // the station row carries, never for any other station.
    const viaController =
      registered != null
        ? null
        : await localControllerCertificateMatch(
            sql,
            station.id,
            station.local_controller_id ?? null,
            normalizedSerial,
            presentedFingerprint,
          );
    if (viaController != null) {
      const own = await memberCertificate(sql, station.id, req.headers[MEMBER_CERTIFICATE_HEADER]);
      if (own === 'refused') {
        await logEvent(
          sql,
          station.id,
          'auth_failed',
          remoteAddress,
          { reason: 'The certificate the station showed its Local Controller does not count' },
          logger,
        );
        return {
          authenticated: false,
          stationId,
          stationDbId: station.id,
          error: 'Client certificate not registered for this station',
          failure: 'client_certificate',
        };
      }
      logger.debug(
        {
          stationId,
          localControllerId: viaController.localControllerId,
          certSerial: normalizedSerial,
        },
        'SP3: authenticated via the Local Controller certificate of a member',
      );
      return {
        authenticated: true,
        stationId,
        stationDbId: station.id,
        viaLocalControllerId: viaController.localControllerId,
        relayCertificate: viaController.certificate,
        ...(own === 'unknown' ? {} : { clientCertificate: own.certificate }),
      };
    }
    if (registered == null) {
      await logEvent(
        sql,
        station.id,
        'auth_failed',
        remoteAddress,
        {
          reason: 'Client certificate serial not registered for this station',
          certSerial: normalizedSerial,
        },
        logger,
      );
      return {
        authenticated: false,
        stationId,
        stationDbId: station.id,
        error: 'Client certificate not registered for this station',
        failure: 'client_certificate',
      };
    }

    logger.debug(
      { stationId, cn: cert.subject.CN, certSerial: normalizedSerial },
      'SP3: authenticated via client certificate',
    );
    return {
      authenticated: true,
      stationId,
      stationDbId: station.id,
      clientCertificate: clientCertificateOf(registered),
    };
  }

  // SP2: require TLS. A load balancer may end it; SP3 needs the client
  // certificate on this socket, so only SP2 accepts that.
  if (securityProfile === 2) {
    if (!viaTls) {
      await logEvent(
        sql,
        station.id,
        'auth_failed',
        remoteAddress,
        {
          reason: 'SP2 requires TLS',
        },
        logger,
      );
      return {
        authenticated: false,
        stationId,
        stationDbId: station.id,
        error: 'Security Profile 2 requires TLS',
        failure: 'tls_required',
      };
    }
  }

  // SP1 and SP2: require Basic auth
  const authHeader = req.headers['authorization'];
  if (authHeader == null) {
    await logEvent(
      sql,
      station.id,
      'auth_failed',
      remoteAddress,
      {
        reason: 'Missing credentials',
      },
      logger,
    );
    return {
      authenticated: false,
      stationId,
      stationDbId: station.id,
      error: 'Basic auth credentials required',
      failure: 'credentials',
    };
  }

  if (!BASIC_SCHEME.test(authHeader)) {
    await logEvent(
      sql,
      station.id,
      'auth_failed',
      remoteAddress,
      {
        reason: 'Invalid auth scheme',
      },
      logger,
    );
    return {
      authenticated: false,
      stationId,
      stationDbId: station.id,
      error: 'Invalid auth scheme',
      failure: 'credentials',
    };
  }

  const { username, password } = parseBasicCredentials(authHeader) ?? {
    username: '',
    password: '',
  };

  // OCPP 1.6 §4.7 and OCPP 2.1 SP1/SP2 require the Basic auth username to
  // equal the ChargingStationId from the URL path. Without this check, a
  // station presenting valid credentials for station A could connect to
  // station B's URL and inherit B's identity for the session.
  if (username !== stationId) {
    await logEvent(
      sql,
      station.id,
      'auth_failed',
      remoteAddress,
      {
        reason: 'Username does not equal ChargingStationId',
      },
      logger,
    );
    return {
      authenticated: false,
      stationId,
      stationDbId: station.id,
      error: 'Username must equal the ChargingStationId',
      failure: 'credentials',
    };
  }

  const offered = station.offered_password_hashes ?? [];
  let accepted = [station.basic_auth_password_hash, ...offered].filter((h) => h != null);
  if (accepted.length === 0) {
    await logEvent(
      sql,
      station.id,
      'auth_failed',
      remoteAddress,
      {
        reason: 'No password configured',
      },
      logger,
    );
    return {
      authenticated: false,
      stationId,
      stationDbId: station.id,
      error: 'No password configured for station',
      failure: 'credentials',
    };
  }

  let storedHash = '';
  let cached = false;
  try {
    for (let again = false; ; again = true) {
      const check =
        accepted.length > 0
          ? await verifier.verifyAny(station.id, accepted, password, remoteAddress, stationId)
          : { valid: false, cached: false };
      storedHash = check.usedHash ?? '';
      cached = check.cached;
      if (check.lockedForMs != null) {
        // Repeated wrong passwords: refused without argon2 (StationAuthBackoff).
        await logEvent(
          sql,
          station.id,
          'auth_failed',
          remoteAddress,
          {
            reason: 'Too many failed password attempts',
          },
          logger,
        );
        return {
          authenticated: false,
          stationId,
          stationDbId: station.id,
          error: 'Too many failed password attempts',
          failure: 'locked_out',
          retryAfterSeconds: Math.ceil(check.lockedForMs / 1000),
        };
      }
      if (!check.valid) {
        await logEvent(
          sql,
          station.id,
          'auth_failed',
          remoteAddress,
          {
            reason: 'Invalid password',
          },
          logger,
        );
        return {
          authenticated: false,
          stationId,
          stationDbId: station.id,
          error: 'Invalid credentials',
          failure: 'credentials',
        };
      }
      const confirmation = await confirmStationPassword(
        sql,
        station.id,
        storedHash,
        offered.length > 0 || again,
      );
      if (confirmation.confirmed) break;
      // Replaced or rehashed meanwhile: checked once more, against the ones that count now.
      if (again) throw new Error('The passwords of the station changed twice during its sign-in');
      accepted = confirmation.accepted;
    }
  } catch (err: unknown) {
    logger.error(
      { stationId, error: err instanceof Error ? err.message : String(err) },
      'Password verification error',
    );
    return {
      authenticated: false,
      stationId,
      stationDbId: station.id,
      error: 'Authentication error',
      failure: 'unavailable',
    };
  }

  if (!cached && verifier.needsRehash(storedHash)) {
    const stationDbId = station.id;
    verifier.scheduleRehash(stationDbId, () =>
      rehashStationPassword(sql, stationDbId, storedHash, password, verifier, logger),
    );
  }

  logger.debug({ stationId, cached }, 'Station authenticated via Basic Auth');
  return { authenticated: true, stationId, stationDbId: station.id };
}

// A hash stored with other parameters (the argon2 default before
// STATION_PASSWORD_HASH_OPTIONS) is replaced after the station proves the
// password, the only time the plaintext is known. It runs in the verifier's
// background lane, after the connection was accepted and outside the
// connection admission limit, so a post-upgrade reconnect wave pays one
// argon2 verify per station, not a verify plus a new hash. The update only
// applies while the row still holds the hash just verified, so a password the
// operator set in the meantime always wins, however late the rehash runs.
// Fail-open: the station authenticated, and the next connection retries.
async function rehashStationPassword(
  sql: postgres.Sql,
  stationDbId: string,
  storedHash: string,
  password: string,
  verifier: StationPasswordVerifier,
  logger: Logger,
): Promise<void> {
  try {
    const newHash = await verifier.rehash(password);
    const updated = await sql`
      UPDATE charging_stations
      SET basic_auth_password_hash = ${newHash}, updated_at = now()
      WHERE id = ${stationDbId} AND basic_auth_password_hash = ${storedHash}
      RETURNING id
    `;
    if (updated.length > 0) await verifier.remember(stationDbId, newHash, password);
  } catch (err) {
    logger.warn({ err, stationDbId }, 'Failed to rehash the station password');
  }
}

async function promotePendingSecurityProfile(
  sql: postgres.Sql,
  stationDbId: string,
  fromProfile: number,
  toProfile: number,
  remoteAddress: string | null,
  logger: Logger,
): Promise<boolean> {
  // Fail open: the station authenticated with the new profile; a failed write
  // only delays the promotion to its next connection.
  try {
    const rows = await sql`
      WITH promoted AS (
        UPDATE charging_stations
        SET security_profile = ${toProfile}, pending_security_profile = NULL, updated_at = now(),
          basic_auth_password_hash =
            CASE WHEN ${toProfile} = 3 THEN NULL ELSE basic_auth_password_hash END
        WHERE id = ${stationDbId} AND pending_security_profile = ${toProfile}
          AND pending_security_profile > security_profile
        RETURNING id
      ), cleared AS (
        -- With its certificate the station is where it was told to go, and has no password.
        UPDATE station_security_changes
        SET offered_password_hashes = '{}', offered_since = NULL, old_password_used_at = NULL,
          password_after_restart = false, may_use_certificate = false, updated_at = now()
        WHERE ${toProfile} = 3 AND station_id IN (SELECT id FROM promoted)
      )
      SELECT id FROM promoted
    `;
    if (rows.length === 0) {
      // A concurrent connection promoted it, or the pending profile was taken back. The station
      // would throw its lower profiles away once it is connected (A05.FR.06): refused then.
      const [row] =
        await sql`SELECT security_profile FROM charging_stations WHERE id = ${stationDbId}`;
      return Number(row?.['security_profile']) >= toProfile;
    }
  } catch (err) {
    logger.warn({ err, stationDbId, toProfile }, 'Failed to promote pending security profile');
    return true;
  }
  // The station audit row, only from the connection whose compare-and-set
  // promoted it. Fail-open (writeAudit).
  await writeAudit(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: stationDbId,
      entityIdSnapshot: stationDbId,
      action: 'updated',
      actor: 'ocpp',
      actorLabel: 'security_profile_upgraded',
      before: { securityProfile: fromProfile, pendingSecurityProfile: toProfile },
      after: { securityProfile: toProfile, pendingSecurityProfile: null },
      facts: toProfile === 3 ? { basicAuthPasswordCleared: true } : undefined,
      notes: 'The station connected with the pending security profile',
    },
    undefined,
    logger,
  );
  logger.info({ stationDbId, fromProfile, toProfile }, 'Security profile upgrade completed');
  await logConnectionEvent(
    sql,
    stationDbId,
    'security_profile_upgraded',
    remoteAddress,
    { fromProfile, toProfile },
    logger,
  );
  return true;
}
