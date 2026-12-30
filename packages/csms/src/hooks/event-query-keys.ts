// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  SITES_FILTER_OPTIONS_KEY,
  SITES_LIST_KEY,
  siteWebPaymentsKey,
} from '@/lib/list-query-keys';

export interface CsmsEvent {
  eventType: string;
  stationId: string | null;
  siteId: string | null;
  sessionId: string | null;
  caseId: string | null;
  runId: number | null;
  campaignId?: string | null;
  driverId?: string | null;
  fleetId?: string | null;
  category?: string | null;
  /** paymentTerminal.changed and .transactionChanged: the terminal, or that of the transaction. */
  terminalId?: string | null;
  /** notification.logged: the channel of the recorded notification. */
  channel?: string | null;
}

// Events that refresh the UI immediately, bypassing the SSE invalidation
// throttle. Support-case chat is human-paced and low-volume, so the batch
// window (meant for station/meter floods) just makes incoming messages lag.
export const IMMEDIATE_EVENT_TYPES: ReadonlySet<string> = new Set([
  'supportCase.created',
  'supportCase.updated',
  'supportCase.newMessage',
  // AI insights (and their actions) are low-volume and a person is waiting on them.
  'ai.insight.updated',
]);

// Maps an SSE event to the TanStack Query keys to invalidate. Pure so it can be
// unit-tested without the EventSource machinery.
//
// Notice-only events change no list and map to no key:
// `station.profileMismatch` and `config.driftDetected` (worker
// checks that only read) and `localController.certificateExpiring` (writes a
// field no route returns).
export function getQueryKeysForEvent(event: CsmsEvent): string[][] {
  const keys: string[][] = [];
  const { eventType, stationId, siteId, driverId, fleetId, category } = event;

  switch (eventType) {
    case 'station.status':
      keys.push(['dashboard', 'stats']);
      keys.push(['dashboard', 'load-management']);
      // The Local Controller charts: a controller or member went online or offline.
      keys.push(['dashboard', 'local-controllers']);
      // The Local Controller list and pages, their members included.
      keys.push(['local-controllers']);
      keys.push(['dashboard', 'station-status']);
      keys.push(['dashboard', 'uptime']);
      keys.push(['dashboard', 'ocpp-health']);
      keys.push(['stations']);
      if (stationId != null) {
        keys.push(['stations', stationId]);
        keys.push(['stations', stationId, 'metrics']);
        keys.push(['stations', stationId, 'connectors']);
      }
      if (siteId != null) {
        keys.push(['sites', siteId, 'metrics']);
        keys.push(['sites', siteId, 'stations']);
        keys.push(siteWebPaymentsKey(siteId));
        keys.push(['sites', siteId, 'layout']);
      }
      break;

    // A site was created, changed or deleted (no site ID: an import created sites). Only its own
    // page and the list read again, never an open page of another site.
    case 'site.changed':
      keys.push(SITES_LIST_KEY, SITES_FILTER_OPTIONS_KEY);
      if (siteId != null) keys.push(['sites', siteId]);
      break;

    // ISO 15118 charging needs and the EV schedules checked against them.
    case 'station.evChargingNeeds':
      if (stationId != null) {
        keys.push(['stations', stationId, 'ev-charging-needs']);
        keys.push(['stations', stationId, 'ev-charging-schedules']);
      }
      break;

    case 'session.started':
    case 'session.ended':
      // The charging needs of an EVSE end with its transaction.
      if (eventType === 'session.ended' && stationId != null) {
        keys.push(['stations', stationId, 'ev-charging-needs']);
      }
      keys.push(['dashboard', 'stats']);
      keys.push(['dashboard', 'session-history']);
      keys.push(['dashboard', 'energy-history']);
      keys.push(['dashboard', 'utilization']);
      keys.push(['dashboard', 'peak-usage']);
      keys.push(['dashboard', 'financial-stats']);
      keys.push(['dashboard', 'revenue-history']);
      // The Finance Manager's session revenue cards.
      keys.push(['finance', 'session-revenue']);
      keys.push(['sessions']);
      // The Payments page: a session's payment record starts and settles.
      keys.push(['finance', 'payments']);
      if (stationId != null) {
        keys.push(['stations', stationId, 'metrics']);
        keys.push(['stations', stationId, 'sessions']);
        keys.push(['stations', stationId, 'revenue-history']);
      }
      if (siteId != null) {
        keys.push(['sites', siteId, 'metrics']);
        keys.push(['sites', siteId, 'sessions']);
        keys.push(['sites', siteId, 'layout']);
        keys.push(['sites', siteId, 'revenue-history']);
        // The sessions a planned maintenance window counts.
        keys.push(['maintenance', 'station-preview', siteId]);
      }
      break;

    case 'session.updated':
      // No Payments page refresh: a running session changes no payment row.
      keys.push(['sessions']);
      if (stationId != null) {
        keys.push(['stations', stationId, 'sessions']);
        keys.push(['stations', stationId, 'metrics']);
      }
      if (siteId != null) {
        keys.push(['sites', siteId, 'sessions']);
        keys.push(['sites', siteId, 'metrics']);
        // The site layout session popup: energy and cost so far.
        keys.push(['sites', siteId, 'layout']);
      }
      break;

    case 'meter.values':
      keys.push(['dashboard', 'financial-stats']);
      keys.push(['dashboard', 'load-management']);
      keys.push(['dashboard', 'local-controllers']);
      keys.push(['dashboard', 'revenue-history']);
      if (stationId != null) {
        keys.push(['stations', stationId, 'meter-values']);
        keys.push(['stations', stationId, 'energy-history']);
        keys.push(['stations', stationId, 'revenue-history']);
        keys.push(['stations', stationId, 'metrics']);
      }
      if (siteId != null) {
        keys.push(['sites', siteId, 'meter-values']);
        keys.push(['sites', siteId, 'energy-history']);
        keys.push(['sites', siteId, 'layout']);
        keys.push(['sites', siteId, 'load-management']);
        keys.push(['sites', siteId, 'revenue-history']);
        keys.push(['sites', siteId, 'metrics']);
      }
      break;

    case 'payment.settled':
      keys.push(['dashboard', 'stats']);
      keys.push(['dashboard', 'financial-stats']);
      keys.push(['dashboard', 'payment-breakdown']);
      keys.push(['finance', 'session-revenue']);
      keys.push(['finance', 'payments']);
      // A reservation fee refund confirmed by webhook (no session).
      keys.push(['reservation-fee-payments']);
      break;

    // Any payment event for a person without payments:read: the pages that show a session.
    case 'payment.changed':
      keys.push(['dashboard', 'stats']);
      if (event.sessionId != null) keys.push(['sessions', event.sessionId]);
      break;

    // The payment gate refused or could not hold a payment: the session page
    // and the Payments page (ids only; the reasons never go on the stream).
    case 'payment.preAuthFailed':
    case 'payment.missingPaymentMethod':
      if (event.sessionId != null) keys.push(['sessions', event.sessionId]);
      keys.push(['finance', 'payments']);
      break;

    case 'load.updated':
      keys.push(['dashboard', 'load-management']);
      keys.push(['dashboard', 'local-controllers']);
      if (siteId != null) {
        keys.push(['sites', siteId, 'load-management']);
      }
      break;

    // Route-aware charging: the depot plan was written (loadManagement:read).
    case 'fleetCharging.updated':
      if (siteId != null) {
        keys.push(['site-charging-plan', siteId]);
        keys.push(['sites', siteId, 'layout']);
      }
      keys.push(['fleet-departures']);
      break;

    // Departures of a depot were created, edited, cancelled, imported or completed (fleets:read).
    case 'departure.changed':
      keys.push(['fleet-departures']);
      if (siteId != null) {
        keys.push(['site-charging-plan', siteId]);
        keys.push(['sites', siteId, 'layout']);
      }
      break;

    case 'ocpp.message':
      if (stationId != null) {
        keys.push(['stations', stationId, 'ocpp-logs']);
      }
      break;

    case 'station.chargingProfiles':
      if (stationId != null) {
        keys.push(['stations', stationId, 'charging-profiles']);
      }
      break;

    case 'displayMessage.updated':
      if (stationId != null) {
        keys.push(['display-messages', stationId]);
      }
      // The charger screen of the open site layout shows the message.
      if (siteId != null) keys.push(['sites', siteId, 'layout']);
      break;

    case 'station.securityEvent':
      if (stationId != null) {
        keys.push(['stations', stationId, 'security-logs']);
        // Auto-disable on a critical event flips availability, so refresh the
        // station detail query too.
        keys.push(['stations', stationId]);
      }
      // The Dashboard Security Events card (securityEvents:read, as the event).
      keys.push(['dashboard', 'security-events']);
      break;

    // A NotifyEvent was stored: the station Events tab.
    case 'station.event':
      if (stationId != null) {
        keys.push(['stations', stationId, 'events']);
      }
      break;

    // The station Firmware, Configurations and Monitoring Rules tabs.
    case 'station.firmware':
      if (stationId != null) keys.push(['stations', stationId, 'firmware-history']);
      break;

    case 'station.configurations':
      if (stationId != null) keys.push(['stations', stationId, 'configurations']);
      // A device model report tells whether the station supports dynamic QR codes.
      if (siteId != null) {
        keys.push(siteWebPaymentsKey(siteId));
        // The site layout shows the reported network connection and signal.
        keys.push(['sites', siteId, 'layout']);
      }
      break;

    // Dynamic QR codes were turned on or off, or a site batch moved on.
    case 'station.webPayments':
      if (stationId != null) keys.push(['stations', stationId, 'web-payments']);
      if (siteId != null) keys.push(siteWebPaymentsKey(siteId));
      break;

    case 'station.monitoringRules':
      if (stationId != null) keys.push(['stations', stationId, 'monitoring-rules']);
      break;

    case 'ocpp.health':
      keys.push(['dashboard', 'ocpp-health']);
      break;

    case 'supportCase.created':
    case 'supportCase.updated':
    case 'supportCase.newMessage':
      // Prefix also covers the detail page (['support-cases', id]) and the nav
      // count (['support-cases', 'unassigned-count']).
      keys.push(['support-cases']);
      break;

    // AI roadmap v0.1.44: the insight cards, lists and actions (an action's
    // change publishes the insight's event), the nav count and the usage
    // views. The SSE stream already filters by site.
    case 'ai.insight.updated':
      keys.push(['ai', 'insights']);
      break;

    case 'ai.usage.threshold':
      keys.push(['ai', 'usage']);
      // The company budget part of the AI alert banner.
      keys.push(['ai', 'alerts']);
      break;

    // A provider quota alert started or cleared (AI alert banner).
    case 'ai.alerts.changed':
      keys.push(['ai', 'alerts']);
      break;

    // An installation went on or ended, a certificate was revoked, or the authority changed.
    case 'certificate.changed':
    case 'certificate.signed':
    case 'certificate.expiring':
      keys.push(['pnc-ca-certificates']);
      keys.push(['pnc-station-certificates']);
      keys.push(['pnc-csr-requests']);
      keys.push(['charger-certificates']);
      if (stationId != null) {
        keys.push(['stations', stationId, 'certificates']);
        // The run changes the security profile of the station too.
        if (event.eventType === 'certificate.changed') {
          keys.push(['stations', stationId]);
          // Perhaps it is a Local Controller, whose page shows the security profile.
          keys.push(['local-controllers', stationId]);
        }
      }
      break;

    case 'octt.progress':
      keys.push(['octt-runs']);
      if (event.runId != null) {
        keys.push(['octt-runs', String(event.runId)]);
        keys.push(['octt-runs', String(event.runId), 'summary']);
      }
      break;

    case 'firmwareCampaign.stationUpdated':
    case 'firmwareCampaign.completed':
      // Prefix covers the list, detail, and sub-queries.
      keys.push(['firmware-campaigns']);
      break;

    case 'localAuthList.changed':
      // Must be ['local-auth-list', stationId]: the StationLocalAuthList query
      // is ['local-auth-list', stationId, page] and prefix matching starts at
      // index 0.
      if (stationId != null) {
        keys.push(['local-auth-list', stationId]);
      }
      break;

    case 'maintenance.changed':
      keys.push(['maintenance']);
      keys.push(['sites']);
      keys.push(['stations']);
      break;

    case 'authorize.attempt':
      // The CSMS logged an authorize decision. Reload the Authorize Log page and
      // the Token / Station / Driver detail tabs.
      keys.push(['authorize-attempts']);
      break;

    case 'reservation.changed':
      // A reservation changed outside this operator's own action (worker, station
      // report, or another operator). Prefix also covers the detail page.
      keys.push(['reservations']);
      // The Reserved sign of the site layout and its times.
      if (siteId != null) {
        keys.push(['sites', siteId, 'layout']);
        // The reservations a planned maintenance window cancels.
        keys.push(['maintenance', 'station-preview', siteId]);
      }
      break;

    case 'roaming.session.changed':
      keys.push(['ocpi-sessions']);
      break;

    // A partner sync log row was written (roaming:read, all-site users only).
    case 'roaming.syncLog':
      keys.push(['ocpi-sync-log']);
      break;

    // A partner registered or left by itself.
    case 'roaming.partner.changed':
      keys.push(['ocpi-partners'], ['ocpi-sync-log']);
      break;

    case 'roaming.cdr.changed':
      keys.push(['ocpi-cdrs']);
      break;

    case 'access.log':
      // The 'api' category is throttled at the source (app.ts).
      if (category === 'csms') keys.push(['access-logs-csms']);
      else if (category === 'portal') keys.push(['access-logs-portal']);
      else if (category === 'api') keys.push(['access-logs-api']);
      // The worker's job log rows (worker/src/job-logger.ts): the Worker Logs page.
      else if (category === 'worker') keys.push(['worker-logs']);
      break;

    // A notification was recorded (notifications:read): its channel's log tab.
    case 'notification.logged':
      if (event.channel === 'email') keys.push(['email-logs']);
      else if (event.channel === 'sms') keys.push(['sms-logs']);
      else if (event.channel === 'push') keys.push(['push-logs']);
      else if (event.channel === 'webhook') keys.push(['webhook-logs']);
      break;

    // An audit row was written (audit:read, all-site users only): the Audit
    // page and every History tab.
    case 'audit.changed':
      keys.push(['audit']);
      keys.push(['audit-global']);
      break;

    // An invoice or credit note changed (invoices:read, all-site users only):
    // the Invoices page, the driver and fleet invoice tabs and an invoice's
    // payments (prefix ['invoices']).
    case 'invoice.changed':
      keys.push(['invoices']);
      break;

    // A received payment or allocation changed (payments:read, all-site users
    // only): the Payments page and the payments of an invoice.
    case 'ledger.changed':
      keys.push(['finance', 'payments']);
      keys.push(['invoices']);
      break;

    // A terminal was created, changed, paired, deleted, or went online or offline
    // (paymentTerminals:read, site of the terminal): the list, the terminal's page
    // and the card on the station page. Its test payments need payments:read.
    case 'paymentTerminal.changed':
      keys.push(['payment-terminals']);
      break;

    // A terminal card payment changed (paymentTerminals:read and payments:read,
    // site of the transaction): that terminal's queries, its payments included.
    case 'paymentTerminal.transactionChanged':
      if (event.terminalId != null) keys.push(['payment-terminals', event.terminalId]);
      break;

    case 'token.changed':
      keys.push(['tokens']);
      // A token mutation changes the outcome the next authorize attempt
      // produces, so refresh any open authorize-log view.
      keys.push(['authorize-attempts']);
      break;

    case 'pricing.changed':
      // Prefix covers list, detail, tariffs, schedule and holidays.
      keys.push(['pricing-groups']);
      keys.push(['pricing-holidays']);
      // assignment.changed events carry entity context so the affected detail
      // page also refreshes its pricing section.
      if (siteId != null) keys.push(['sites', siteId]);
      // A tariff, group or holiday can price any site: the price displays of an open layout.
      else if (driverId == null && fleetId == null) keys.push(['sites']);
      if (stationId != null) keys.push(['stations', stationId]);
      if (driverId != null) keys.push(['drivers', driverId]);
      if (fleetId != null) keys.push(['fleets', fleetId]);
      break;
  }

  return keys;
}
