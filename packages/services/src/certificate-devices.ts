// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every charger and Local Controller with the certificate it signs in with, as one SQL text: the
// Certificates page lists and counts it, the page of a charger reads its own row, and the emails and
// the Dashboard ask it who needs attention.

import type postgres from 'postgres';
import { certificateHealthSql } from '@evtivity/lib/certificate-health';
import type { CertificateHealth } from '@evtivity/lib/certificate-health';
import { watchedLcCertificateExpiry } from './local-controller-certificate-expiry.js';
import { toldOfProfile3Sql } from './station-security-state.js';

export const RENEW_AUTOMATICALLY_SETTING = 'chargerCertificates.renewAutomatically';

/** Why a charger cannot get a certificate, known without asking it now. */
export type NotSupportedReason = 'not_supported' | 'no_credentials' | 'behind_controller';

export interface CertificateDevice {
  id: string;
  name: string;
  type: 'charger' | 'controller';
  model: string | null;
  siteId: string | null;
  siteName: string | null;
  online: boolean;
  lastSeenAt: Date | string | null;
  health: CertificateHealth;
  validTo: Date | string | null;
  /** When its current certificate was signed. */
  renewedAt: Date | string | null;
  renewal: 'csms' | 'controller' | 'by_hand' | null;
  renewAutomatically: boolean;
  renewAfter: Date | string | null;
  failedRenewals: number;
  alternating: boolean;
  /** The state of its open run. */
  runState: string | null;
  notSupported: NotSupportedReason | null;
  /** A run ended without success, but the charger may still switch to security profile 3 by itself. */
  mayStillSwitch: boolean;
  /** Until then the CSMS accepts the certificate it would use. */
  mayStillSwitchUntil: Date | string | null;
}

/** The certificate of a controller as `controllerCertificates` yields it. */
export interface ControllerCertificate {
  station_id: string;
  valid_to: string;
  renewed_at: string;
}

/**
 * The certificates Local Controllers show to their chargers and renew by themselves. The one to
 * watch is found by key type (`watchedLcCertificateExpiry`), which SQL cannot read.
 */
export async function controllerCertificates(sql: postgres.Sql): Promise<ControllerCertificate[]> {
  const rows = await sql<
    {
      station_id: string;
      certificate: string;
      valid_to: Date | string;
      created_at: Date | string;
    }[]
  >`
    SELECT station_id, certificate, valid_to, created_at FROM station_certificates
    WHERE certificate_type = 'LCCertificate' AND status = 'active' AND valid_to IS NOT NULL
    ORDER BY created_at DESC
  `;
  const byController = new Map<string, (typeof rows)[number][]>();
  for (const row of rows) {
    byController.set(row.station_id, [...(byController.get(row.station_id) ?? []), row]);
  }
  return [...byController].flatMap(([stationId, own]) => {
    const watched = watchedLcCertificateExpiry(
      own.map((row) => ({ certificate: row.certificate, validTo: row.valid_to })),
    );
    if (watched == null) return [];
    const newest = own.find((row) => new Date(row.valid_to).getTime() === watched.getTime());
    return [
      {
        station_id: stationId,
        valid_to: watched.toISOString(),
        renewed_at: new Date(newest?.created_at ?? watched).toISOString(),
      },
    ];
  });
}

/** `controller_cert` without a row: a controller then shows the certificate it signs in with. */
export const NO_CONTROLLERS_SQL = `controller_cert AS (
  SELECT NULL::text AS station_id, NULL::timestamptz AS valid_to, NULL::timestamptz AS renewed_at
  WHERE false
)`;

/** SQL: the row shows the certificate a controller has for its chargers and renews by itself. */
const CONTROLLERS_OWN = `(lc.station_id IS NOT NULL
  AND (cert.valid_to IS NULL OR lc.valid_to <= cert.valid_to))`;

/**
 * The FROM item `d`: one row for each charger and Local Controller, columns as `CertificateDevice`.
 * It reads `controller_cert`, a CTE of `ControllerCertificate` rows the caller provides.
 * Conformance stations are left out, and blocked ones unless `withBlocked` asks for them.
 */
const devicesSql = (withBlocked: boolean): string => `(
  SELECT f.*, ${certificateHealthSql({
    hasCertificate: 'f."hasCertificate"',
    validTo: 'f."validTo"',
    renewal: 'f."renewal"',
    renewAutomatically: 'f."renewAutomatically"',
    failedRenewals: 'f."failedRenewals"',
    alternating: 'f."alternating"',
  })} AS health
  FROM (
    SELECT cs.id, cs.station_id AS name,
           CASE cs.kind WHEN 'local_controller' THEN 'controller' ELSE 'charger' END AS type,
           cs.model, cs.site_id AS "siteId", s.name AS "siteName",
           cs.is_online AS online, cs.last_heartbeat AS "lastSeenAt",
           cs.created_at AS "createdAt",
           COALESCE(lc.station_id, cert.id::text) IS NOT NULL AS "hasCertificate",
           -- A controller has two: for its chargers, and to sign in itself. The one that ends first.
           LEAST(lc.valid_to, cert.valid_to) AS "validTo",
           CASE WHEN ${CONTROLLERS_OWN} THEN lc.renewed_at ELSE cert.created_at END AS "renewedAt",
           CASE WHEN ${CONTROLLERS_OWN} THEN 'controller'
                WHEN cert.id IS NULL THEN NULL
                WHEN cert.authority_id IS NULL THEN 'by_hand' ELSE 'csms' END AS renewal,
           cert.renew_after AS "renewAfter",
           cert.id AS "certificateId", cert.renewal_alert_step AS "alertStep",
           (SELECT value FROM settings WHERE key = '${RENEW_AUTOMATICALLY_SETTING}')
             IS DISTINCT FROM 'false'::jsonb AS "renewAutomatically",
           (
             SELECT count(*)::int FROM certificate_installs i
             WHERE i.station_id = cs.id AND i.kind = 'renewal' AND i.state = 'failed'
               AND i.created_at > cert.created_at
           ) AS "failedRenewals",
           COALESCE(run.reason = 'alternating_certificates', false) AS alternating,
           open.state::text AS "runState",
           CASE
             WHEN cs.kind = 'local_controller' AND lc.station_id IS NOT NULL THEN NULL
             WHEN cs.connected_through_controller <> (cs.local_controller_id IS NOT NULL)
               THEN 'behind_controller'
             WHEN cs.security_profile = 0 THEN 'no_credentials'
             WHEN cs.certificate_support = 'not_supported' THEN 'not_supported'
           END AS "notSupported",
           -- Told by an installation that has ended or by hand (mayStillSwitch).
           COALESCE(${toldOfProfile3Sql('cs')}
             AND (run.state IS NULL OR run.state IN ('done', 'failed', 'cancelled')), false)
             AS "mayStillSwitch",
           unused.valid_to AS "mayStillSwitchUntil"
    FROM charging_stations cs
    LEFT JOIN sites s ON s.id = cs.site_id
    LEFT JOIN controller_cert lc ON lc.station_id = cs.id
    -- The certificate it signs in with, on security profile 3 only: the one it used last.
    LEFT JOIN LATERAL (
      SELECT sc.id, sc.valid_to, sc.created_at, sc.authority_id, sc.renew_after,
             sc.renewal_alert_step
      FROM station_certificates sc
      LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
      WHERE sc.station_id = cs.id AND cs.security_profile = 3
        AND sc.certificate_type = 'ChargingStationCertificate' AND sc.status <> 'revoked'
        AND a.status IS DISTINCT FROM 'removed'
      ORDER BY sc.last_used_at DESC NULLS LAST, sc.id DESC LIMIT 1
    ) cert ON true
    LEFT JOIN LATERAL (
      SELECT i.state, i.reason FROM certificate_installs i
      WHERE i.station_id = cs.id AND i.kind <> 'server_root'
      ORDER BY i.created_at DESC, i.id DESC LIMIT 1
    ) run ON true
    -- Not a root run that makes room for a certificate (startCertificateInstall).
    LEFT JOIN LATERAL (
      SELECT i.state FROM certificate_installs i
      WHERE i.station_id = cs.id AND i.state NOT IN ('done', 'failed', 'cancelled')
        AND (i.kind <> 'server_root' OR i.progress ? 'changing') LIMIT 1
    ) open ON true
    -- What a charger that switches by itself would sign in with.
    LEFT JOIN LATERAL (
      SELECT max(sc.valid_to) AS valid_to FROM station_certificates sc
      LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
      WHERE a.status IS DISTINCT FROM 'removed' AND sc.station_id = cs.id AND cs.security_profile < 3 AND sc.status = 'active'
        AND sc.certificate_type = 'ChargingStationCertificate' AND sc.last_used_at IS NULL
    ) unused ON true
    WHERE NOT cs.is_conformance${withBlocked ? '' : " AND cs.onboarding_status <> 'blocked'"}
      AND cs.kind IN ('station', 'local_controller')
  ) f
) d`;

/** The list, its counts and everything that adds stations up. */
export const CERTIFICATE_DEVICES_SQL = devicesSql(false);

/** The page of one station: a blocked one keeps its certificates until somebody revokes them. */
export const CERTIFICATE_DEVICE_SQL = devicesSql(true);
