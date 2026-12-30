// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Conformance test stations never appear or count where operators and
 * drivers look (lib/conformance-stations.ts). Every server source file that
 * queries charging stations either applies one of the conformance helpers or
 * is listed below as one that only reads or writes stations by id (lookups,
 * OCPP message handling, per-station commands and protocol crons). A new file
 * that queries stations fails here until it uses a helper or joins the list.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGES = resolve(import.meta.dirname, '../../..');

const SCANNED = [
  'api/src',
  'services/src',
  'worker/src',
  'ocpi/src',
  'database/src/lib',
  'ocpp/src/services',
];

const STATION_QUERY = /\bchargingStations\b|\bcharging_stations\b/;

// The helpers, and the shared queries built on them (public portal stations,
// payment and revenue scopes).
const HELPER =
  /\b(?:isOperatorStation|inOperatorStation|isCountedStation|inCountedStation|countedStationSql|countedStationIdSql|operatorStationSql|operatorStationIdSql|publicStationListed|publicStationServed|qrCheckableStation|paymentRecordsOfOperatorStations|sessionItemsSql|revenueItemsSql)\b/;

/** Files that only touch stations by id, or define the helpers. */
const BY_ID_ONLY = new Set([
  // Local controllers and their members, by the controller id (kind checked).
  'api/src/services/local-controller.service.ts',
  // The Dashboard controllers (kind checked) and their members by the controller id; the
  // members' draw goes through controllerMembersLiveDrawKwSql, which applies the helper.
  'api/src/routes/local-controller-dashboard.ts',
  // The station of the driver's own session a notice names, by the session's station id.
  'api/src/routes/portal/notifications.ts',
  // The Dashboard SIM data limit list: the station of a SIM's open attachment, by its id.
  'api/src/routes/sim-dashboard.ts',
  // Zone membership of one station, by its OCPP id (a conformance station is never a member).
  'api/src/lib/controller-zone-member.ts',
  // Whether the station of a path exists, by its id.
  'api/src/lib/path-params.ts',
  // Whether the controller of one station is online, by the controller id.
  'api/src/lib/station-stack-level.ts',
  // The station of one local list send, by its OCPP id.
  'api/src/lib/local-list-sync.ts',
  // The members and delegated panel of one controller, by the controller id.
  'api/src/lib/local-controller-in-use.ts',
  // The kind of the one station an AI tool targets, by its id or OCPP id.
  'api/src/services/ai/tools/local-controller-target.ts',
  // The controllers of a site's delegated panels, joined by the panel's controller id.
  'services/src/local-controller-zone.ts',
  // The member stations of one firmware campaign publication, by the campaign rows' station ids.
  'database/src/lib/firmware-campaign-dispatch.ts',
  // The stations and controllers of campaign updates and publications, by the campaign rows' ids.
  'database/src/lib/firmware-campaign-endings.ts',
  'database/src/lib/firmware-campaign-publications.ts',
  // The stations and controllers a saved layout design names, by their ids at the site.
  'database/src/lib/site-layout-design.ts',
  'services/src/local-controller-sync.ts',
  'worker/src/handlers/local-controller-certificate-alerts.ts',
  // The controller of a queued LCCertificate request, by the request's station id.
  'ocpp/src/services/pki/lc-auto-sign.ts',
  // The station of a queued charger certificate request, by its id; the name it asks for is
  // compared with every other station on purpose, conformance stations too.
  'ocpp/src/services/pki/charger-auto-sign.ts',
  // The site of one station whose Monitoring Rules table refreshes, by its id.
  'services/src/variable-monitoring.ts',
  // The station an operator alert names, by its id.
  'services/src/local-controller-alerts.ts',
  // The certificates of controllers, and of their members by the controller id.
  'services/src/controller-setup.ts',
  'services/src/controller-trust.ts',
  // Memberships of a station by id, or of the stations on circuits a tree change unassigns.
  'database/src/lib/local-controller-placement.ts',
  // Audit rows name stations and sessions by the ids they hold.
  'api/src/lib/audit-entity-names.ts',
  'api/src/lib/charging-profile-id.ts',
  'api/src/lib/command-station.ts',
  'api/src/lib/css-pairing.ts',
  // The station of a departure's requested EVSE, by the EVSE id.
  'api/src/lib/departure-views.ts',
  // A driver's own sessions name their station by the session's station id.
  'api/src/lib/driver-data-export.ts',
  'api/src/lib/fleet-operation-scope.ts',
  // The station of one guest's own session, by its OCPP id.
  'api/src/lib/guest-session-link.ts',
  'api/src/lib/pricing-events.ts',
  'api/src/lib/remote-start-timeout.ts',
  // A driver's own reservations name their station by the reservation's station id.
  'api/src/lib/reservation-charges.ts',
  'api/src/lib/session-site-scope.ts',
  'api/src/lib/sim-site-scope.ts',
  'api/src/lib/sim-views.ts',
  'api/src/lib/site-access.ts',
  'api/src/lib/site-layout-connectivity.ts',
  'api/src/lib/station-circuit.ts',
  'api/src/lib/station-command-audit.ts',
  // Columns of one station row (units by its id, its controller); the list routes apply the helper.
  'api/src/lib/station-list-columns.ts',
  'api/src/lib/station-log-window.ts',
  'api/src/lib/station-message-log.ts',
  'api/src/lib/support-case-scope.ts',
  'api/src/routes/ai-insights.ts',
  'api/src/routes/audit.ts',
  // A station audit row stamps its station's site, by the row's station id.
  'database/src/lib/audit.ts',
  'api/src/routes/display-messages.ts',
  'api/src/routes/fleet-reservations.ts',
  // A fleet card's charge scope and usage at one station, by the station id.
  'database/src/lib/fleet-card-scope.ts',
  'database/src/lib/fleet-usage-limits.ts',
  // A station of the URL site, by its id.
  'api/src/routes/unit-load-budgets.ts',
  // A station of the URL site, by its id (priority and minimum power).
  'api/src/routes/load-management-station-settings.ts',
  // The station of each invoice line's session, by the session id.
  'api/src/routes/invoices.ts',
  'api/src/routes/local-auth-list.ts',
  'api/src/routes/payment-terminals.ts',
  'api/src/routes/portal/support-cases.ts',
  'api/src/routes/reports.ts',
  'api/src/routes/station-sim.ts',
  'api/src/routes/support-cases.ts',
  'api/src/services/ai/engine/explain-context.ts',
  // An erased driver's own reservations name their station by the reservation's station id.
  'api/src/services/driver-erasure.service.ts',
  'api/src/services/free-vend.service.ts',
  'api/src/services/session-rebill.service.ts',
  'api/src/services/station-unit.service.ts',
  'api/src/services/station-ai-insights.service.ts',
  'api/src/services/station-evse-retire.service.ts',
  'api/src/services/station-onboarding.service.ts',
  'api/src/services/station-security.service.ts',
  // The password one station uses, by its id.
  'services/src/station-security-state.ts',
  // The station of a cancelled reservation, by the reservation's station id.
  'services/src/reservation-cancel.ts',
  // The station of a certificate and of a signing request, by its id.
  'services/src/station-certificate-row.ts',
  'ocpp/src/services/pki/charger-hand-sign.ts',
  'api/src/services/station-simulator.service.ts',
  'api/src/services/station.service.ts',
  'api/src/services/token.service.ts',
  // Dynamic QR changes: the site of the station a change names, by its id.
  'api/src/services/web-payment-change.service.ts',
  'database/src/lib/autocharge.ts',
  'database/src/lib/firmware-updates.ts',
  'database/src/lib/fixture-stations.ts',
  'database/src/lib/card-monthly-limit.ts',
  // The station of each running session under a limit, by the session's station id.
  'database/src/lib/running-session-limits.ts',
  'database/src/lib/fleet-credit-limit.ts',
  'database/src/lib/free-vend-setting.ts',
  // A recompute request names the station by its id; a station on no circuit matches nothing.
  'database/src/lib/load-management-recompute.ts',
  'database/src/lib/load-management-state.ts',
  'database/src/lib/load-management-tree.ts',
  // The station of the URL site a unit budget is written for, by its id.
  'database/src/lib/load-management-unit-budgets.ts',
  'database/src/lib/ocpp-session-tariff.ts',
  'database/src/lib/payment-terminals.ts',
  'database/src/lib/remote-start-timeout.ts',
  'database/src/lib/reservation-fee-terms.ts',
  'database/src/lib/session-fee-floor.ts',
  // When the station of one session was added, by the session's station id.
  'database/src/lib/session-measurement.ts',
  'database/src/lib/session-site.ts',
  'database/src/lib/station-offline.ts',
  'database/src/lib/station-status.ts',
  // Units of one station, locked and read by its id.
  'database/src/lib/station-units.ts',
  // Counts every station that uses units, conformance ones included: the
  // setting is refused off while any station uses units.
  'database/src/lib/station-units-setting.ts',
  'database/src/lib/station-watch.ts',
  'database/src/lib/tariff-resolution.ts',
  'ocpi/src/routes/cpo/commands.ts',
  // The limit method of the station of an ISO 15118 transaction, by the station id.
  'ocpp/src/services/charging-needs.ts',
  // The departure plan site of a transaction at a station, by the station id.
  'ocpp/src/services/charging-profile-computer.ts',
  'services/src/ad-hoc-payment.service.ts',
  'services/src/ai-evidence/authorization.ts',
  'services/src/ai-evidence/concurrent-session.ts',
  'services/src/ai-evidence/driver.ts',
  'services/src/ai-evidence/reservation.ts',
  'services/src/ai-evidence/session.ts',
  'services/src/ai-evidence/state.ts',
  'services/src/ai-evidence/station.ts',
  // The protocol of the planned stations, by their ids.
  'services/src/fleet-invoice.service.ts',
  // The unbound stations a breach alert names, by their ids.
  // The station of each invoiced session, by the session's station id.
  'services/src/invoice-line-sessions.ts',
  'services/src/load-management-held-alert.ts',
  // The configuration and unit EVSEs of the stations a cycle sends limits to, by their ids.
  'services/src/load-management-send.ts',
  'services/src/maintenance-check.ts',
  'services/src/payment-terminal-flow.ts',
  'services/src/reservation-expiry.ts',
  'services/src/reservation.service.ts',
  // The active session of a transaction at a station, by the station id.
  'services/src/session-profile-cap.ts',
  'services/src/sim-inventory.service.ts',
  'services/src/station-data-plan.service.ts',
  'services/src/station-derived-status.ts',
  // The station of a certificate installation, by its id; the due runs, by the runs.
  'services/src/certificate-install.ts',
  // The pending security profile of a station, by its id.
  'services/src/station-security-switch.ts',
  // The station a Charging Limit Check runs on, by its id.
  'services/src/station-limit-check-steps.ts',
  // The stations of Charging Limit Check runs by their ids; the pending clear sweep is a
  // protocol cron over the runs.
  'services/src/station-limit-check.service.ts',
  // What depends on a certificate authority: conformance stations are left out, Local Controllers
  // with a certificate of it are counted, so no shared helper fits.
  'services/src/charger-authority.ts',
  // The stations that need a root certificate, without the conformance ones.
  'services/src/charger-server-roots.ts',
  // The Certificates page lists stations and Local Controllers, without the conformance ones.
  'services/src/certificate-devices.ts',
  // The page of one station, by its id.
  'api/src/routes/station-certificate.ts',
  // The chargers of a certificate batch, by its runs. Which ones it takes comes from the
  // Certificates page's own list (certificate-devices.ts), which leaves the conformance ones out.
  'api/src/routes/certificate-batches.ts',
  'services/src/certificate-batch-sql.ts',
  'services/src/certificate-gate-sql.ts',
  // Its chargers come from certificate-devices.ts too; it counts the open runs beside it.
  'services/src/certificate-renewal.ts',
  'services/src/certificate-batch.ts',
  // The station of one certificate request, by the request's station id.
  'ocpp/src/services/pki/station-certificate-signing.ts',
  'services/src/station-sim.service.ts',
  'services/src/support-case-notify.ts',
  'worker/src/driver-ai/analyze.ts',
  'worker/src/handlers/certificate-expiration-check.ts',
  'worker/src/handlers/offline-command-cleanup.ts',
  'worker/src/handlers/reservation-activate.ts',
  'worker/src/handlers/reservation-expiry-check.ts',
  'worker/src/handlers/stale-session-cleanup.ts',
  'worker/src/handlers/station-message-charging-refresh.ts',
  'worker/src/handlers/station-watch-dispatch.ts',
  'worker/src/handlers/tariff-boundary-check.ts',
  'worker/src/redis-recovery.ts',
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (
      name === 'node_modules' ||
      name === 'dist' ||
      name === 'generated' ||
      name.startsWith('__')
    ) {
      return [];
    }
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

const files = SCANNED.flatMap((dir) => sourceFiles(join(PACKAGES, dir)))
  .map((path) => ({ path: relative(PACKAGES, path), text: readFileSync(path, 'utf8') }))
  .filter((file) => STATION_QUERY.test(file.text));

describe('conformance station exclusion guard', () => {
  it('scans the server sources that query stations', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('every station query applies a conformance helper or reads by id only', () => {
    const missing = files
      .filter((file) => !HELPER.test(file.text) && !BY_ID_ONLY.has(file.path))
      // List sort definitions name station columns for an ORDER BY only: the route's own
      // query applies the conformance helper (`api/routes.md`, "List sorting").
      .filter((file) => !file.path.startsWith('api/src/lib/sorts/'))
      .map((file) => file.path);
    expect(missing).toEqual([]);
  });

  it('lists no file that now uses a helper or no longer exists', () => {
    const known = new Map(files.map((file) => [file.path, file.text]));
    const stale = [...BY_ID_ONLY].filter((path) => {
      const text = known.get(path);
      return text == null || HELPER.test(text);
    });
    expect(stale).toEqual([]);
  });

  it('never matches the conformance id prefix outside the helper file and the runners', () => {
    const prefix = files.filter((file) => /LIKE\s+'OCTT-/.test(file.text)).map((file) => file.path);
    expect(prefix).toEqual([]);
  });
});
