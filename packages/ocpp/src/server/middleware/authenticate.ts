// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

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
import { logConnectionEvent, logConnectionFailure } from './connection-log.js';
import { hasSimulatorMarker, reconcileSimulatorIdentity } from './simulator-identity.js';
import { offeredSubprotocols, selectOcppSubprotocol } from '../subprotocol.js';
import type { OcppSubprotocol } from '../subprotocol.js';
import { StationPasswordVerifier } from './station-password-verifier.js';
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
           cs.local_controller_id, cs.kind,
           css.enabled AS css_enabled, css.marker_seen_at AS css_marker_seen_at
    FROM charging_stations cs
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
    const upgraded = await authenticateForProfile(pending, ctx, false);
    if (upgraded.authenticated) {
      await promotePendingSecurityProfile(
        sql,
        station.id,
        station.security_profile,
        pending,
        remoteAddress,
        logger,
      );
      result = upgraded;
      usedProfile = pending;
    }
  }
  result ??= await authenticateForProfile(station.security_profile, ctx, true);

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
 * presented certificate, when `localControllerId` (the member's
 * charging_stations.local_controller_id) names a registered controller.
 * Null otherwise: a non-member, a member at another site than its
 * controller, another controller's certificate, a revoked or replaced
 * certificate (plan 8.2, I10).
 */
export async function localControllerCertificateMatch(
  sql: postgres.Sql,
  memberDbId: string,
  localControllerId: string | null,
  normalizedSerial: string,
  presentedFingerprint: string | undefined,
): Promise<string | null> {
  if (localControllerId == null || presentedFingerprint == null) return null;
  if (!(await isLocalControllerEnabled())) return null;
  const rows = await sql`
    SELECT sc.certificate FROM station_certificates sc
    JOIN charging_stations lc ON lc.id = sc.station_id
    WHERE sc.station_id = ${localControllerId}
      AND lc.kind = 'local_controller'
      AND lc.onboarding_status <> 'blocked'
      AND UPPER(REGEXP_REPLACE(sc.serial_number, '[^0-9A-Fa-f]', '', 'g')) = ${normalizedSerial}
      AND sc.status = 'active'
      AND sc.certificate_type = 'ChargingStationCertificate'
      AND EXISTS (
        SELECT 1 FROM charging_stations m
        WHERE m.id = ${memberDbId} AND m.local_controller_id = lc.id AND m.site_id = lc.site_id
      )
    LIMIT 10
  `;
  return rows.some((row) => certificateFingerprint(row['certificate']) === presentedFingerprint)
    ? localControllerId
    : null;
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
        { reason: 'No client CA configured (OCPP_TLS_CA)' },
        logger,
      );
      return {
        authenticated: false,
        stationId,
        stationDbId: station.id,
        error: 'Security profile 3 needs OCPP_TLS_CA',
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

    if (!tlsSocket.authorized) {
      const authError = tlsSocket.authorizationError;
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
    const certRows = await sql`
      SELECT id, certificate, confirmed_at FROM station_certificates
      WHERE station_id = ${station.id}
        AND UPPER(REGEXP_REPLACE(serial_number, '[^0-9A-Fa-f]', '', 'g')) = ${normalizedSerial}
        AND status = 'active'
        AND certificate_type = 'ChargingStationCertificate'
      LIMIT 10
    `;
    // A serial is unique per issuer only: the presented certificate must be the
    // registered one, compared by its SHA-256 fingerprint.
    const presentedFingerprint = (cert as { fingerprint256?: string }).fingerprint256;
    const registered = certRows.find(
      (row) => certificateFingerprint(row['certificate']) === presentedFingerprint,
    );
    // LC.083: a member of a Local Controller is relayed with the controller's
    // own client certificate. It is accepted only for the controller whose id
    // the station row carries, never for any other station.
    const viaLocalControllerId =
      registered != null
        ? null
        : await localControllerCertificateMatch(
            sql,
            station.id,
            station.local_controller_id ?? null,
            normalizedSerial,
            presentedFingerprint,
          );
    if (viaLocalControllerId != null) {
      logger.debug(
        { stationId, localControllerId: viaLocalControllerId, certSerial: normalizedSerial },
        'SP3: authenticated via the Local Controller certificate of a member',
      );
      return { authenticated: true, stationId, stationDbId: station.id, viaLocalControllerId };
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
    // Its answer to CertificateSigned was lost: the certificate works.
    if (registered['confirmed_at'] == null) {
      void confirmUsedCertificate(sql, registered['id'] as number);
    }
    return { authenticated: true, stationId, stationDbId: station.id };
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

  if (station.basic_auth_password_hash == null) {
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

  const storedHash = station.basic_auth_password_hash;
  let cached: boolean;
  try {
    const check = await verifier.verify(station.id, storedHash, password, remoteAddress, stationId);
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
): Promise<void> {
  // Fail open: the station authenticated with the new profile; a failed write
  // only delays the promotion to its next connection.
  let promoted: boolean;
  try {
    const rows = await sql`
      UPDATE charging_stations
      SET security_profile = ${toProfile}, pending_security_profile = NULL, updated_at = now(),
        basic_auth_password_hash = CASE WHEN ${toProfile} = 3 THEN NULL ELSE basic_auth_password_hash END
      WHERE id = ${stationDbId} AND pending_security_profile = ${toProfile}
        AND pending_security_profile > security_profile
      RETURNING id
    `;
    promoted = rows.length > 0;
  } catch (err) {
    logger.warn({ err, stationDbId, toProfile }, 'Failed to promote pending security profile');
    return;
  }
  // The station audit row, only from the connection whose compare-and-set
  // promoted it (a concurrent connection on another pod finds nothing).
  // Fail-open (writeAudit).
  if (promoted) {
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
  }
  logger.info({ stationDbId, fromProfile, toProfile }, 'Security profile upgrade completed');
  await logConnectionEvent(
    sql,
    stationDbId,
    'security_profile_upgraded',
    remoteAddress,
    { fromProfile, toProfile },
    logger,
  );
}
