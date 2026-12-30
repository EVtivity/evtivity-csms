// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { getQueryKeysForEvent, IMMEDIATE_EVENT_TYPES, type CsmsEvent } from '../event-query-keys';

function makeEvent(eventType: string, extra: Partial<CsmsEvent> = {}): CsmsEvent {
  return {
    eventType,
    stationId: null,
    siteId: null,
    sessionId: null,
    caseId: null,
    runId: null,
    ...extra,
  };
}

describe('AI roadmap events (v0.1.44)', () => {
  it('TC-AI-WK-UI-01: the AI Inbox event is gone; an action change refreshes the insights', () => {
    expect(getQueryKeysForEvent(makeEvent('ai.proposal.updated', { siteId: 's1' }))).toEqual([]);
    expect(IMMEDIATE_EVENT_TYPES.has('ai.proposal.updated')).toBe(false);
  });

  it('ai.insight.updated refreshes every insight view now (translations included)', () => {
    expect(getQueryKeysForEvent(makeEvent('ai.insight.updated'))).toEqual([['ai', 'insights']]);
    expect(IMMEDIATE_EVENT_TYPES.has('ai.insight.updated')).toBe(true);
  });

  it('ai.usage.threshold refreshes the usage views and the AI alert banner', () => {
    expect(getQueryKeysForEvent(makeEvent('ai.usage.threshold'))).toEqual([
      ['ai', 'usage'],
      ['ai', 'alerts'],
    ]);
  });

  it('ai.alerts.changed refreshes the AI alert banner', () => {
    expect(getQueryKeysForEvent(makeEvent('ai.alerts.changed'))).toEqual([['ai', 'alerts']]);
  });
});

function hasKey(keys: string[][], key: string[]): boolean {
  return keys.some((k) => k.length === key.length && k.every((p, i) => p === key[i]));
}

describe('getQueryKeysForEvent', () => {
  it('invalidates the authorize-log on authorize.attempt', () => {
    const keys = getQueryKeysForEvent(makeEvent('authorize.attempt'));
    expect(hasKey(keys, ['authorize-attempts'])).toBe(true);
  });

  it('invalidates the reservations list on reservation.changed', () => {
    const keys = getQueryKeysForEvent(makeEvent('reservation.changed'));
    expect(hasKey(keys, ['reservations'])).toBe(true);
  });

  it('invalidates roaming sessions on roaming.session.changed', () => {
    const keys = getQueryKeysForEvent(makeEvent('roaming.session.changed'));
    expect(hasKey(keys, ['ocpi-sessions'])).toBe(true);
  });

  it('reloads the partner pages when a partner registers', () => {
    const keys = getQueryKeysForEvent(makeEvent('roaming.partner.changed'));
    expect(hasKey(keys, ['ocpi-partners'])).toBe(true);
  });

  it('invalidates roaming CDRs on roaming.cdr.changed', () => {
    const keys = getQueryKeysForEvent(makeEvent('roaming.cdr.changed'));
    expect(hasKey(keys, ['ocpi-cdrs'])).toBe(true);
  });

  describe('access.log routes by category', () => {
    it('csms category -> access-logs-csms only', () => {
      const keys = getQueryKeysForEvent(makeEvent('access.log', { category: 'csms' }));
      expect(hasKey(keys, ['access-logs-csms'])).toBe(true);
      expect(hasKey(keys, ['access-logs-portal'])).toBe(false);
      expect(hasKey(keys, ['access-logs-api'])).toBe(false);
    });

    it('portal category -> access-logs-portal only', () => {
      const keys = getQueryKeysForEvent(makeEvent('access.log', { category: 'portal' }));
      expect(hasKey(keys, ['access-logs-portal'])).toBe(true);
      expect(hasKey(keys, ['access-logs-csms'])).toBe(false);
    });

    it('api category -> access-logs-api only', () => {
      const keys = getQueryKeysForEvent(makeEvent('access.log', { category: 'api' }));
      expect(hasKey(keys, ['access-logs-api'])).toBe(true);
      expect(hasKey(keys, ['access-logs-csms'])).toBe(false);
    });

    it('unknown category -> no keys', () => {
      const keys = getQueryKeysForEvent(makeEvent('access.log', { category: 'other' }));
      expect(keys).toHaveLength(0);
    });
  });

  it('a recorded notification refreshes the log tab of its channel', () => {
    for (const channel of ['email', 'sms', 'push', 'webhook'])
      expect(getQueryKeysForEvent(makeEvent('notification.logged', { channel }))).toEqual([
        [`${channel}-logs`],
      ]);
  });

  it('invalidates support-cases list, detail and nav count (via prefix) on supportCase events', () => {
    for (const type of ['supportCase.created', 'supportCase.updated', 'supportCase.newMessage']) {
      const keys = getQueryKeysForEvent(makeEvent(type, { caseId: 'case-1' }));
      // ['support-cases'] is a prefix of the detail key ['support-cases', id] and
      // of the nav count key ['support-cases', 'unassigned-count'].
      expect(hasKey(keys, ['support-cases'])).toBe(true);
    }
  });

  it('treats support-case events as immediate (bypass the invalidation throttle)', () => {
    expect(IMMEDIATE_EVENT_TYPES.has('supportCase.newMessage')).toBe(true);
    expect(IMMEDIATE_EVENT_TYPES.has('supportCase.created')).toBe(true);
    expect(IMMEDIATE_EVENT_TYPES.has('supportCase.updated')).toBe(true);
    // High-frequency station events stay throttled.
    expect(IMMEDIATE_EVENT_TYPES.has('station.status')).toBe(false);
  });

  it('returns no keys for an unknown event type', () => {
    expect(getQueryKeysForEvent(makeEvent('nope.unknown'))).toHaveLength(0);
  });

  it('still maps a pre-existing event (station.status) including station-scoped keys', () => {
    const keys = getQueryKeysForEvent(makeEvent('station.status', { stationId: 'CS-1' }));
    expect(hasKey(keys, ['stations'])).toBe(true);
    expect(hasKey(keys, ['stations', 'CS-1'])).toBe(true);
  });

  describe('station.status', () => {
    it('adds site-scoped keys when a site is given', () => {
      const keys = getQueryKeysForEvent(makeEvent('station.status', { siteId: 'S-1' }));
      expect(hasKey(keys, ['dashboard', 'station-status'])).toBe(true);
      expect(hasKey(keys, ['sites', 'S-1', 'stations'])).toBe(true);
      expect(hasKey(keys, ['sites', 'S-1', 'layout'])).toBe(true);
      expect(keys.some((k) => k[0] === 'stations' && k.length > 1)).toBe(false);
    });
  });

  it('station.evChargingNeeds refreshes the station charging needs and EV schedules', () => {
    const keys = getQueryKeysForEvent(makeEvent('station.evChargingNeeds', { stationId: 'CS-1' }));
    expect(hasKey(keys, ['stations', 'CS-1', 'ev-charging-needs'])).toBe(true);
    expect(hasKey(keys, ['stations', 'CS-1', 'ev-charging-schedules'])).toBe(true);
  });

  it('session.ended refreshes the charging needs, which end with the transaction', () => {
    const keys = getQueryKeysForEvent(makeEvent('session.ended', { stationId: 'CS-1' }));
    expect(hasKey(keys, ['stations', 'CS-1', 'ev-charging-needs'])).toBe(true);
  });

  describe.each(['session.started', 'session.ended'])('%s', (type) => {
    it('refreshes dashboard, list, station and site keys', () => {
      const keys = getQueryKeysForEvent(makeEvent(type, { stationId: 'CS-1', siteId: 'S-1' }));
      expect(hasKey(keys, ['dashboard', 'session-history'])).toBe(true);
      expect(hasKey(keys, ['dashboard', 'revenue-history'])).toBe(true);
      expect(hasKey(keys, ['finance', 'session-revenue'])).toBe(true);
      expect(hasKey(keys, ['sessions'])).toBe(true);
      expect(hasKey(keys, ['finance', 'payments'])).toBe(true);
      expect(hasKey(keys, ['stations', 'CS-1', 'sessions'])).toBe(true);
      expect(hasKey(keys, ['sites', 'S-1', 'revenue-history'])).toBe(true);
    });

    it('omits entity keys without a station or site', () => {
      const keys = getQueryKeysForEvent(makeEvent(type));
      expect(keys.some((k) => k[0] === 'stations' || k[0] === 'sites')).toBe(false);
      expect(hasKey(keys, ['dashboard', 'stats'])).toBe(true);
    });
  });

  it('session.updated refreshes lists and entity sessions without touching the dashboard', () => {
    const keys = getQueryKeysForEvent(
      makeEvent('session.updated', { stationId: 'CS-1', siteId: 'S-1' }),
    );
    expect(hasKey(keys, ['sessions'])).toBe(true);
    expect(hasKey(keys, ['stations', 'CS-1', 'metrics'])).toBe(true);
    expect(hasKey(keys, ['sites', 'S-1', 'sessions'])).toBe(true);
    // The site layout (Layout tab and dashboard card) shows the session's energy and cost.
    expect(hasKey(keys, ['sites', 'S-1', 'layout'])).toBe(true);
    expect(keys.some((k) => k[0] === 'dashboard')).toBe(false);
    expect(getQueryKeysForEvent(makeEvent('session.updated'))).toEqual([['sessions']]);
  });

  it('meter.values refreshes station and site energy keys', () => {
    const keys = getQueryKeysForEvent(
      makeEvent('meter.values', { stationId: 'CS-1', siteId: 'S-1' }),
    );
    expect(hasKey(keys, ['stations', 'CS-1', 'meter-values'])).toBe(true);
    expect(hasKey(keys, ['sites', 'S-1', 'load-management'])).toBe(true);
    expect(hasKey(keys, ['sites', 'S-1', 'layout'])).toBe(true);
    expect(hasKey(keys, ['sites', 'S-1', 'energy-history'])).toBe(true);
    expect(getQueryKeysForEvent(makeEvent('meter.values'))).toEqual([
      ['dashboard', 'financial-stats'],
      ['dashboard', 'load-management'],
      ['dashboard', 'local-controllers'],
      ['dashboard', 'revenue-history'],
    ]);
  });

  it('payment.settled refreshes financial keys and reservation fee payments', () => {
    const keys = getQueryKeysForEvent(makeEvent('payment.settled'));
    expect(hasKey(keys, ['dashboard', 'payment-breakdown'])).toBe(true);
    expect(hasKey(keys, ['finance', 'session-revenue'])).toBe(true);
    expect(hasKey(keys, ['finance', 'payments'])).toBe(true);
    expect(hasKey(keys, ['reservation-fee-payments'])).toBe(true);
  });

  it('load.updated refreshes the dashboard chart and, with a site, its tab', () => {
    expect(getQueryKeysForEvent(makeEvent('load.updated', { siteId: 'S-1' }))).toEqual([
      ['dashboard', 'load-management'],
      ['dashboard', 'local-controllers'],
      ['sites', 'S-1', 'load-management'],
    ]);
    expect(getQueryKeysForEvent(makeEvent('load.updated'))).toEqual([
      ['dashboard', 'load-management'],
      ['dashboard', 'local-controllers'],
    ]);
  });

  it('station.status refreshes the dashboard load management chart', () => {
    expect(
      hasKey(getQueryKeysForEvent(makeEvent('station.status')), ['dashboard', 'load-management']),
    ).toBe(true);
  });

  it('station.status refreshes the Local Controller list and pages', () => {
    expect(
      hasKey(getQueryKeysForEvent(makeEvent('station.status', { stationId: 'sta_lc' })), [
        'local-controllers',
      ]),
    ).toBe(true);
  });

  it('station.status, meter.values and load.updated refresh the Local Controller charts', () => {
    for (const type of ['station.status', 'meter.values', 'load.updated']) {
      expect(
        hasKey(getQueryKeysForEvent(makeEvent(type)), ['dashboard', 'local-controllers']),
        type,
      ).toBe(true);
    }
  });

  it('fleetCharging.updated refreshes the depot plan, its layout and the departure lists', () => {
    expect(getQueryKeysForEvent(makeEvent('fleetCharging.updated', { siteId: 'S-1' }))).toEqual([
      ['site-charging-plan', 'S-1'],
      ['sites', 'S-1', 'layout'],
      ['fleet-departures'],
    ]);
    expect(getQueryKeysForEvent(makeEvent('fleetCharging.updated'))).toEqual([
      ['fleet-departures'],
    ]);
  });

  it('departure.changed refreshes the departure lists and the depot plan of its site', () => {
    expect(getQueryKeysForEvent(makeEvent('departure.changed', { siteId: 'S-1' }))).toEqual([
      ['fleet-departures'],
      ['site-charging-plan', 'S-1'],
      ['sites', 'S-1', 'layout'],
    ]);
  });

  it('ocpp.message needs a station', () => {
    expect(getQueryKeysForEvent(makeEvent('ocpp.message', { stationId: 'CS-1' }))).toEqual([
      ['stations', 'CS-1', 'ocpp-logs'],
    ]);
    expect(getQueryKeysForEvent(makeEvent('ocpp.message'))).toEqual([]);
  });

  it('displayMessage.updated refreshes the station display messages', () => {
    expect(
      getQueryKeysForEvent(makeEvent('displayMessage.updated', { stationId: 'sta-1' })),
    ).toEqual([['display-messages', 'sta-1']]);
    expect(getQueryKeysForEvent(makeEvent('displayMessage.updated'))).toEqual([]);
  });

  it.each(['displayMessage.updated', 'reservation.changed', 'station.configurations'])(
    '%s refreshes the open layout of its site',
    (type) => {
      const keys = getQueryKeysForEvent(makeEvent(type, { stationId: 'sta-1', siteId: 'S-1' }));
      expect(hasKey(keys, ['sites', 'S-1', 'layout'])).toBe(true);
    },
  );

  it('station.chargingProfiles refreshes the station charging profiles', () => {
    expect(
      getQueryKeysForEvent(makeEvent('station.chargingProfiles', { stationId: 'sta-1' })),
    ).toEqual([['stations', 'sta-1', 'charging-profiles']]);
    expect(getQueryKeysForEvent(makeEvent('station.chargingProfiles'))).toEqual([]);
  });

  it('station.securityEvent refreshes security logs, the station detail and the Dashboard card', () => {
    const keys = getQueryKeysForEvent(makeEvent('station.securityEvent', { stationId: 'CS-1' }));
    expect(keys).toEqual([
      ['stations', 'CS-1', 'security-logs'],
      ['stations', 'CS-1'],
      ['dashboard', 'security-events'],
    ]);
    expect(getQueryKeysForEvent(makeEvent('station.securityEvent'))).toEqual([
      ['dashboard', 'security-events'],
    ]);
  });

  it('station.event refreshes the station Events tab', () => {
    expect(getQueryKeysForEvent(makeEvent('station.event', { stationId: 'CS-1' }))).toEqual([
      ['stations', 'CS-1', 'events'],
    ]);
    expect(getQueryKeysForEvent(makeEvent('station.event'))).toEqual([]);
  });

  it('payment.changed refreshes the session, and no page that needs payments:read', () => {
    expect(getQueryKeysForEvent(makeEvent('payment.changed', { sessionId: 'ses-1' }))).toEqual([
      ['dashboard', 'stats'],
      ['sessions', 'ses-1'],
    ]);
  });

  it.each(['payment.preAuthFailed', 'payment.missingPaymentMethod'])(
    '%s refreshes the session and the Payments page',
    (type) => {
      expect(getQueryKeysForEvent(makeEvent(type, { sessionId: 'ses-1' }))).toEqual([
        ['sessions', 'ses-1'],
        ['finance', 'payments'],
      ]);
      expect(getQueryKeysForEvent(makeEvent(type))).toEqual([['finance', 'payments']]);
    },
  );

  // Notice-only events change no list.
  it.each([
    'station.profileMismatch',
    'config.driftDetected',
    'localController.certificateExpiring',
  ])('%s is notice-only and refreshes nothing', (type) => {
    expect(getQueryKeysForEvent(makeEvent(type, { stationId: 'CS-1', siteId: 'S-1' }))).toEqual([]);
  });

  it('certificate.expired is not published and maps to nothing', () => {
    expect(getQueryKeysForEvent(makeEvent('certificate.expired', { stationId: 'CS-1' }))).toEqual(
      [],
    );
  });

  it('ocpp.health refreshes the OCPP health card', () => {
    expect(getQueryKeysForEvent(makeEvent('ocpp.health'))).toEqual([['dashboard', 'ocpp-health']]);
  });

  it('a changed installation refreshes the station too: its security profile changes with it', () => {
    const changed = getQueryKeysForEvent(makeEvent('certificate.changed', { stationId: 'CS-1' }));
    expect(hasKey(changed, ['charger-certificates'])).toBe(true);
    expect(hasKey(changed, ['stations', 'CS-1'])).toBe(true);
    expect(hasKey(changed, ['local-controllers', 'CS-1'])).toBe(true);
    const signed = getQueryKeysForEvent(makeEvent('certificate.signed', { stationId: 'CS-1' }));
    expect(hasKey(signed, ['stations', 'CS-1'])).toBe(false);
  });

  it.each(['certificate.signed', 'certificate.expiring'])(
    '%s refreshes certificate lists and the station certificates tab',
    (type) => {
      const keys = getQueryKeysForEvent(makeEvent(type, { stationId: 'CS-1' }));
      expect(hasKey(keys, ['pnc-ca-certificates'])).toBe(true);
      expect(hasKey(keys, ['pnc-station-certificates'])).toBe(true);
      expect(hasKey(keys, ['pnc-csr-requests'])).toBe(true);
      expect(hasKey(keys, ['stations', 'CS-1', 'certificates'])).toBe(true);
      expect(hasKey(keys, ['charger-certificates'])).toBe(true);
      expect(getQueryKeysForEvent(makeEvent(type))).toHaveLength(4);
    },
  );

  it('octt.progress refreshes the run list and the run detail as strings', () => {
    const keys = getQueryKeysForEvent(makeEvent('octt.progress', { runId: 7 }));
    expect(keys).toEqual([['octt-runs'], ['octt-runs', '7'], ['octt-runs', '7', 'summary']]);
    expect(getQueryKeysForEvent(makeEvent('octt.progress'))).toEqual([['octt-runs']]);
  });

  it.each(['firmwareCampaign.stationUpdated', 'firmwareCampaign.completed'])(
    '%s refreshes firmware campaigns',
    (type) => {
      expect(getQueryKeysForEvent(makeEvent(type))).toEqual([['firmware-campaigns']]);
    },
  );

  it('localAuthList.changed targets the station local auth list prefix', () => {
    expect(getQueryKeysForEvent(makeEvent('localAuthList.changed', { stationId: 'CS-1' }))).toEqual(
      [['local-auth-list', 'CS-1']],
    );
    expect(getQueryKeysForEvent(makeEvent('localAuthList.changed'))).toEqual([]);
  });

  it('maintenance.changed refreshes the maintenance, site and station lists', () => {
    const keys = getQueryKeysForEvent(makeEvent('maintenance.changed', { siteId: 'S-1' }));
    expect(keys).toEqual([['maintenance'], ['sites'], ['stations']]);
  });

  it('token.changed refreshes tokens and the authorize log', () => {
    expect(getQueryKeysForEvent(makeEvent('token.changed'))).toEqual([
      ['tokens'],
      ['authorize-attempts'],
    ]);
  });

  it('pricing.changed refreshes pricing lists and each affected entity', () => {
    const keys = getQueryKeysForEvent(
      makeEvent('pricing.changed', {
        siteId: 'S-1',
        stationId: 'CS-1',
        driverId: 'D-1',
        fleetId: 'F-1',
      }),
    );
    expect(hasKey(keys, ['pricing-groups'])).toBe(true);
    expect(hasKey(keys, ['sites', 'S-1'])).toBe(true);
    expect(hasKey(keys, ['stations', 'CS-1'])).toBe(true);
    expect(hasKey(keys, ['drivers', 'D-1'])).toBe(true);
    expect(hasKey(keys, ['fleets', 'F-1'])).toBe(true);
    expect(getQueryKeysForEvent(makeEvent('pricing.changed'))).toEqual([
      ['pricing-groups'],
      ['pricing-holidays'],
      // The price displays of the open layout of any site.
      ['sites'],
    ]);
    const ofDriver = getQueryKeysForEvent(makeEvent('pricing.changed', { driverId: 'D-1' }));
    expect(hasKey(ofDriver, ['sites'])).toBe(false);
  });
});
