// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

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
export function getQueryKeysForEvent(event: CsmsEvent): string[][] {
  const keys: string[][] = [];
  const { eventType, stationId, siteId, driverId, fleetId, category } = event;

  switch (eventType) {
    case 'station.status':
      keys.push(['dashboard', 'stats']);
      keys.push(['dashboard', 'load-management']);
      // The Local Controller charts: a controller or member went online or offline.
      keys.push(['dashboard', 'local-controllers']);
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
        keys.push(['sites', siteId, 'layout']);
      }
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
      keys.push(['transactions']);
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
      }
      break;

    case 'session.updated':
      keys.push(['sessions']);
      keys.push(['transactions']);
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
      keys.push(['transactions']);
      // A reservation fee refund confirmed by webhook (no session).
      keys.push(['reservation-fee-payments']);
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
      break;

    case 'station.securityEvent':
      if (stationId != null) {
        keys.push(['stations', stationId, 'security-logs']);
        keys.push(['stations', stationId, 'security-events']);
        // Auto-disable on a critical event flips availability, so refresh the
        // station detail query too.
        keys.push(['stations', stationId]);
      }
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

    case 'certificate.signed':
    case 'certificate.expiring':
    case 'certificate.expired':
      keys.push(['pnc-ca-certificates']);
      keys.push(['pnc-station-certificates']);
      keys.push(['pnc-csr-requests']);
      if (stationId != null) {
        keys.push(['stations', stationId, 'certificates']);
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
      if (siteId != null) keys.push(['site', siteId]);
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
      break;

    case 'roaming.session.changed':
      keys.push(['ocpi-sessions']);
      break;

    case 'roaming.cdr.changed':
      keys.push(['ocpi-cdrs']);
      break;

    case 'access.log':
      // The 'api' category is throttled at the source (app.ts).
      if (category === 'csms') keys.push(['access-logs-csms']);
      else if (category === 'portal') keys.push(['access-logs-portal']);
      else if (category === 'api') keys.push(['access-logs-api']);
      break;

    case 'token.changed':
      keys.push(['tokens']);
      // A token mutation changes the outcome the next authorize attempt
      // produces, so refresh any open authorize-log view.
      keys.push(['authorize-attempts']);
      break;

    case 'pricing.changed':
      // Prefix covers list, detail, tariffs, schedule, holidays, active-tariff.
      keys.push(['pricing-groups']);
      keys.push(['pricing-holidays']);
      keys.push(['active-tariff']);
      keys.push(['pricing-audit']);
      // assignment.changed events carry entity context so the affected detail
      // page also refreshes its pricing section.
      if (siteId != null) keys.push(['sites', siteId]);
      if (stationId != null) keys.push(['stations', stationId]);
      if (driverId != null) keys.push(['drivers', driverId]);
      if (fleetId != null) keys.push(['fleets', fleetId]);
      break;
  }

  return keys;
}
