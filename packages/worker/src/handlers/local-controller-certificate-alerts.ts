// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Logger } from 'pino';
import { client, isLocalControllerEnabled } from '@evtivity/database';
import type { PubSubClient } from '@evtivity/lib';
import { LC_CERTIFICATE_ALERT_DAYS } from '@evtivity/lib/local-controller';
import {
  LOCAL_CONTROLLER_CERTIFICATE_EXPIRING_EVENT,
  notifyLocalControllerOperators,
} from '@evtivity/services/local-controller-alerts';
import { watchedLcCertificateExpiry } from '@evtivity/services/local-controller-certificate-expiry';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The alert step a certificate with `msLeft` until expiry has reached: the
 * smallest of 30, 14 and 7 days it is within, or null above 30 days.
 */
export function lcCertificateAlertStep(msLeft: number): number | null {
  let step: number | null = null;
  for (const days of LC_CERTIFICATE_ALERT_DAYS) {
    if (msLeft <= days * DAY_MS) step = days;
  }
  return step;
}

interface LcCertificateRow {
  station_id: string;
  ocpp_id: string;
  site_id: string | null;
  dns_name: string;
  certificate: string | null;
  valid_to: Date | string;
  certificate_alert_days: number | null;
}

/**
 * Alerts once per step when a Local Controller's server certificate
 * (LCCertificate) has 30, 14 and 7 days left (plan 8.3, F11). The expiry is
 * `watchedLcCertificateExpiry`: the earliest among the newest active
 * certificate of each key type (EC and RSA, A00.FR.421). Each alert is an error log
 * line, a `localController.certificateExpiring` event for the CSMS, the
 * `localController.CertificateExpiring` email to the operators who manage the
 * controller's site, and the step stored on the controller so the next hourly
 * run stays quiet. A newly signed certificate clears the step
 * (local-controller.service.ts).
 */
export async function lcCertificateExpiryAlerts(
  log: Logger,
  pubsub: PubSubClient,
  now: Date = new Date(),
  templatesDirs: readonly string[] = ALL_TEMPLATES_DIRS,
): Promise<number> {
  if (!(await isLocalControllerEnabled())) return 0;
  const certificates = await client<LcCertificateRow[]>`
    SELECT lc.station_id, cs.station_id AS ocpp_id, cs.site_id, lc.dns_name, sc.certificate,
           sc.valid_to, lc.certificate_alert_days
    FROM local_controllers lc
    JOIN charging_stations cs ON cs.id = lc.station_id
    JOIN station_certificates sc ON sc.station_id = lc.station_id
    WHERE sc.certificate_type = 'LCCertificate' AND sc.status = 'active'
      AND sc.valid_to IS NOT NULL
    ORDER BY lc.station_id
  `;
  const byController = new Map<string, LcCertificateRow[]>();
  for (const row of certificates) {
    const list = byController.get(row.station_id) ?? [];
    list.push(row);
    byController.set(row.station_id, list);
  }
  let alerted = 0;
  for (const list of byController.values()) {
    const [row] = list;
    if (row == null) continue;
    const validTo = watchedLcCertificateExpiry(
      list.map((c) => ({ certificate: c.certificate, validTo: c.valid_to })),
    );
    if (validTo == null) continue;
    const step = lcCertificateAlertStep(validTo.getTime() - now.getTime());
    if (step == null) continue;
    if (row.certificate_alert_days != null && row.certificate_alert_days <= step) continue;
    const updated = await client`
      UPDATE local_controllers SET certificate_alert_days = ${step}, updated_at = now()
      WHERE station_id = ${row.station_id}
        AND (certificate_alert_days IS NULL OR certificate_alert_days > ${step})
    `;
    if (updated.count === 0) continue;
    alerted++;
    log.error(
      { stationId: row.ocpp_id, validTo: validTo.toISOString(), days: step },
      'Local controller certificate expires soon; sign its renewal on the Local Controller page',
    );
    try {
      await pubsub.publish(
        'csms_events',
        JSON.stringify({
          eventType: 'localController.certificateExpiring',
          stationId: row.station_id,
          siteId: row.site_id,
          sessionId: null,
        }),
      );
    } catch (err) {
      log.warn({ err, stationId: row.ocpp_id }, 'Certificate expiry event not published');
    }
    await notifyLocalControllerOperators(
      LOCAL_CONTROLLER_CERTIFICATE_EXPIRING_EVENT,
      row.station_id,
      { dnsName: row.dns_name, daysLeft: step, expiresAt: validTo.toISOString() },
      log,
      templatesDirs,
    );
  }
  return alerted;
}
