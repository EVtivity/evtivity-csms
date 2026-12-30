// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A connection ends when one of the proofs it rests on ends. The message a change publishes is only
// the fast way: every OCPP process asks this for all its connections each minute, so a message that
// was lost costs a minute.

import type postgres from 'postgres';
import type { AuthResult, ClientCertificate } from './middleware/authenticate.js';
import type { SessionState } from './session-state.js';

/** Every certificate a sign-in can rest on: of the station, and of the controller that relays it. */
export const CERTIFICATE_PROOFS = ['clientCertificate', 'relayCertificate'] as const;

type CertificatesOf<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends ClientCertificate ? K : never;
}[keyof T];
type Forgotten = Exclude<
  CertificatesOf<AuthResult> | CertificatesOf<SessionState>,
  (typeof CERTIFICATE_PROOFS)[number]
>;
/** Does not compile while a sign-in carries a certificate that the list above leaves out. */
export const EVERY_CERTIFICATE_IS_LISTED: [Forgotten] extends [never] ? true : Forgotten = true;

/** Hands the certificates of a sign-in to its session. */
export function takeProofs(session: SessionState, auth: AuthResult): void {
  for (const proof of CERTIFICATE_PROOFS) {
    const certificate = auth[proof];
    if (certificate != null) session[proof] = certificate;
  }
}

type Proven = Pick<SessionState, 'stationDbId' | (typeof CERTIFICATE_PROOFS)[number]>;

/**
 * The sessions of which a proof has ended. However it signed in, with a password too: its station was
 * blocked or deleted. A certificate, of whatever authority: it was revoked or deleted, its authority
 * removed, its station blocked, or the time an operator allowed for an expired one is over. One that
 * was replaced stays while its follower counts: the station holds that one for its next connection.
 * The day a certificate expires ends nothing (S24).
 */
export async function endedSessions<T extends Proven>(
  sql: postgres.Sql,
  sessions: readonly T[],
): Promise<T[]> {
  const known = sessions.filter(({ stationDbId }) => stationDbId != null);
  if (known.length === 0) return [];
  const certificates = known.flatMap((session) =>
    CERTIFICATE_PROOFS.flatMap((proof) => session[proof] ?? []),
  );
  const expired = certificates.filter((c) => c.expired).map(({ id }) => id);
  const [stations, valid] = await Promise.all([
    sql<{ id: string }[]>`
      SELECT id FROM charging_stations
      WHERE id = ANY(${known.map(({ stationDbId }) => stationDbId ?? '')})
        AND onboarding_status <> 'blocked'
    `,
    certificates.length === 0
      ? []
      : sql<{ id: number }[]>`
          SELECT sc.id FROM station_certificates sc
          JOIN charging_stations cs ON cs.id = sc.station_id AND cs.onboarding_status <> 'blocked'
          LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
          WHERE sc.id = ANY(${certificates.map(({ id }) => id)})
            AND a.status IS DISTINCT FROM 'removed'
            AND (sc.id <> ALL(${expired}) OR sc.expired_allowed_until > now())
            AND (sc.status <> 'revoked' OR (sc.revoked_reason = 'replaced' AND EXISTS (
              SELECT 1 FROM station_certificates next
              LEFT JOIN charger_certificate_authorities na ON na.id = next.authority_id
              WHERE next.station_id = sc.station_id AND next.certificate_type = sc.certificate_type
                AND next.status = 'active' AND next.created_at > sc.created_at
                AND na.status IS DISTINCT FROM 'removed'
            )))
        `,
  ]);
  const stationIds = new Set(stations.map(({ id }) => id));
  const certificateIds = new Set(valid.map(({ id }) => id));
  return known.filter(
    (session) =>
      !stationIds.has(session.stationDbId ?? '') ||
      CERTIFICATE_PROOFS.some((proof) => {
        const certificate = session[proof];
        return certificate != null && !certificateIds.has(certificate.id);
      }),
  );
}
