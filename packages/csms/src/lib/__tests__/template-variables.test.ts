// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  OCPP_NOTIFICATION_EVENT_TYPES,
  SECURITY_NOTICE_EVENT_TYPES,
} from '@evtivity/lib/notification-events';
import {
  OCPP_16_EVENTS,
  OCPP_21_EVENTS,
  OCPP_2X_EVENTS,
  OCPP_COMMON_EVENTS,
  OCPP_EVENT_TYPES,
  FLEET_DEPARTURE_EVENTS,
  OPERATOR_AI_EVENTS,
  OPERATOR_EVENT_TYPES,
  OPERATOR_LOCAL_CONTROLLER_EVENTS,
  OPERATOR_PAYMENT_TERMINAL_EVENTS,
  OPERATOR_SESSION_EVENTS,
  TEMPLATE_VARIABLES,
} from '../template-variables';
import en from '../../i18n/locales/en.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import zh from '../../i18n/locales/zh.json';
import zhTW from '../../i18n/locales/zh-TW.json';

const LOCALES = { en, de, es, zh, 'zh-TW': zhTW };

describe('fleet departure alert events', () => {
  it('lists the at-risk and missed departure events as operator events with their variables', () => {
    expect(FLEET_DEPARTURE_EVENTS).toEqual([
      'fleet.DepartureAtRisk',
      'fleet.DepartureMissed',
      'fleet.DepotRequestsRefused',
    ]);
    for (const event of ['fleet.DepartureAtRisk', 'fleet.DepartureMissed'] as const) {
      expect(OPERATOR_EVENT_TYPES).toContain(event);
      const names = (TEMPLATE_VARIABLES[event] ?? []).map((v) => v.name);
      expect(names).toEqual(
        expect.arrayContaining(['vehicleName', 'siteName', 'departureAt', 'readinessUrl']),
      );
    }
    const atRisk = (TEMPLATE_VARIABLES['fleet.DepartureAtRisk'] ?? []).map((v) => v.name);
    expect(atRisk).toEqual(
      expect.arrayContaining([
        'cannotMeet',
        'shortfallKwh',
        'reasonSiteCapacity',
        'reasonUnknownSoc',
      ]),
    );
  });

  it('names both events and the alert group in every locale', () => {
    for (const [lang, locale] of Object.entries(LOCALES)) {
      const notifications = locale.notifications as Record<string, unknown>;
      const eventNames = notifications['eventNames'] as Record<string, string>;
      expect(eventNames['fleet.DepartureAtRisk'], lang).toBeTruthy();
      expect(eventNames['fleet.DepartureMissed'], lang).toBeTruthy();
      expect(notifications['fleetDepartureAlertEvents'], lang).toBeTruthy();
    }
  });

  it('lists and names the bus depot notices in every locale', () => {
    expect(OPERATOR_EVENT_TYPES).toContain('fleet.DepotRequestsRefused');
    expect(OPERATOR_EVENT_TYPES).toContain('security.DepotSystemChanged');
    const refused = (TEMPLATE_VARIABLES['fleet.DepotRequestsRefused'] ?? []).map((v) => v.name);
    expect(refused).toEqual(expect.arrayContaining(['depotSystemName', 'refusedCount']));
    for (const [lang, locale] of Object.entries(LOCALES)) {
      const notifications = locale.notifications as Record<string, unknown>;
      const eventNames = notifications['eventNames'] as Record<string, string>;
      expect(eventNames['fleet.DepotRequestsRefused'], lang).toBeTruthy();
      expect(eventNames['security.DepotSystemChanged'], lang).toBeTruthy();
    }
  });
});

describe('operator session alert events', () => {
  it('lists session.EndRequestFailed as an operator event with its variables', () => {
    expect(OPERATOR_SESSION_EVENTS).toContain('session.EndRequestFailed');
    expect(OPERATOR_EVENT_TYPES).toContain('session.EndRequestFailed');
    const names = (TEMPLATE_VARIABLES['session.EndRequestFailed'] ?? []).map((v) => v.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'sessionId',
        'stationId',
        'siteName',
        'transactionId',
        'endRequestReason',
        'attempts',
        'startedAt',
        'endedAt',
      ]),
    );
  });

  it('names the event and its group in every locale', () => {
    for (const [lang, locale] of Object.entries(LOCALES)) {
      const notifications = locale.notifications as Record<string, unknown>;
      const eventNames = notifications['eventNames'] as Record<string, string>;
      expect(eventNames['session.EndRequestFailed'], lang).toBeTruthy();
      expect(notifications['sessionAlertEvents'], lang).toBeTruthy();
    }
  });
});

describe('payment terminal events', () => {
  it('lists paymentTerminal.Offline as an operator event with its variables', () => {
    expect(OPERATOR_PAYMENT_TERMINAL_EVENTS).toEqual(['paymentTerminal.Offline']);
    expect(OPERATOR_EVENT_TYPES).toContain('paymentTerminal.Offline');
    const names = (TEMPLATE_VARIABLES['paymentTerminal.Offline'] ?? []).map((v) => v.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'terminalLabel',
        'terminalModel',
        'stationId',
        'siteName',
        'offlineSince',
        'minutes',
      ]),
    );
  });

  it('lists the payment terminal settings notice with its variables', () => {
    expect(OPERATOR_EVENT_TYPES).toContain('security.PaymentTerminalSettingsChanged');
    const names = (TEMPLATE_VARIABLES['security.PaymentTerminalSettingsChanged'] ?? []).map(
      (v) => v.name,
    );
    expect(names).toEqual(
      expect.arrayContaining(['isDriver', 'provider', 'accountChanged', 'enabled']),
    );
  });

  it('names both events and the alert group in every locale', () => {
    for (const [lang, locale] of Object.entries(LOCALES)) {
      const notifications = locale.notifications as Record<string, unknown>;
      const eventNames = notifications['eventNames'] as Record<string, string>;
      expect(eventNames['paymentTerminal.Offline'], lang).toBeTruthy();
      expect(eventNames['security.PaymentTerminalSettingsChanged'], lang).toBeTruthy();
      expect(notifications['paymentTerminalAlertEvents'], lang).toBeTruthy();
    }
  });
});

describe('local controller events', () => {
  it('lists localController.Offline as an operator event with its variables', () => {
    expect(OPERATOR_LOCAL_CONTROLLER_EVENTS).toContain('localController.Offline');
    expect(OPERATOR_EVENT_TYPES).toContain('localController.Offline');
    expect(OPERATOR_EVENT_TYPES).toContain('localController.SetupCodeUsed');
    const names = (TEMPLATE_VARIABLES['localController.Offline'] ?? []).map((v) => v.name);
    expect(names).toEqual(
      expect.arrayContaining(['stationId', 'siteName', 'dnsName', 'memberCount', 'offlineSince']),
    );
  });

  it('names the event and the via-controller status in every locale', () => {
    for (const [lang, locale] of Object.entries(LOCALES)) {
      const notifications = locale.notifications as Record<string, unknown>;
      const eventNames = notifications['eventNames'] as Record<string, string>;
      expect(eventNames['localController.Offline'], lang).toBeTruthy();
      expect(eventNames['localController.SetupCodeUsed'], lang).toBeTruthy();
      const status = locale.status as Record<string, string>;
      expect(status['offlineViaLocalController'], lang).toBeTruthy();
    }
  });
});

describe('AI proposal digest event', () => {
  it('lists ai.ProposalDigest as an operator AI event with count-only variables', () => {
    expect(OPERATOR_AI_EVENTS).toEqual([
      'ai.ProposalDigest',
      'ai.ProviderQuotaExceeded',
      'ai.BudgetWarning',
      'ai.BudgetExhausted',
    ]);
    expect(OPERATOR_EVENT_TYPES).toContain('ai.ProposalDigest');
    const names = (TEMPLATE_VARIABLES['ai.ProposalDigest'] ?? []).map((v) => v.name);
    expect(names).toEqual([
      'firstName',
      'lastName',
      'digestDate',
      'pendingCount',
      'stuckSessionsCount',
      'networkSummaryCount',
      'siteCount',
      'siteNames',
      'insightsUrl',
    ]);
  });

  it('gives the AI alert events their variables, never provider text or keys', () => {
    expect((TEMPLATE_VARIABLES['ai.ProviderQuotaExceeded'] ?? []).map((v) => v.name)).toEqual([
      'firstName',
      'lastName',
      'provider',
      'providerName',
      'since',
    ]);
    for (const event of ['ai.BudgetWarning', 'ai.BudgetExhausted']) {
      expect((TEMPLATE_VARIABLES[event] ?? []).map((v) => v.name)).toEqual([
        'firstName',
        'lastName',
        'scope',
        'siteName',
        'period',
        'percent',
        'usedTokens',
        'limitTokens',
      ]);
    }
  });

  it('names every security notice event in every locale', () => {
    const events = [...SECURITY_NOTICE_EVENT_TYPES];
    for (const [lang, locale] of Object.entries(LOCALES)) {
      const notifications = locale.notifications as Record<string, unknown>;
      const eventNames = notifications['eventNames'] as Record<string, string>;
      const missing = events.filter((event) => !eventNames[event]);
      expect(missing, lang).toEqual([]);
    }
  });

  it('names the events and the AI group in every locale', () => {
    for (const [lang, locale] of Object.entries(LOCALES)) {
      const notifications = locale.notifications as Record<string, unknown>;
      const eventNames = notifications['eventNames'] as Record<string, string>;
      for (const event of OPERATOR_AI_EVENTS) {
        expect(eventNames[event], `${lang} ${event}`).toBeTruthy();
      }
      expect(notifications['aiEvents'], lang).toBeTruthy();
    }
  });
});

// Every OCPP and station template: ocpp/src/templates/<lang>/{ocpp,station}/<Event>/<channel>.hbs.
const OCPP_TEMPLATES = import.meta.glob<string>(
  [
    '../../../../ocpp/src/templates/*/ocpp/*/*.hbs',
    '../../../../ocpp/src/templates/*/station/*/*.hbs',
  ],
  { query: '?raw', import: 'default', eager: true },
);

function templateEvent(path: string): { language: string; event: string } {
  const [language, family, event] = path.split('/').slice(-4, -1);
  return { language: language ?? '', event: `${family ?? ''}.${event ?? ''}` };
}

describe('OCPP event groups', () => {
  it('split the shared OCPP event list into the common, 1.6, 2.x and 2.1 groups', () => {
    expect(
      [...OCPP_COMMON_EVENTS, ...OCPP_16_EVENTS, ...OCPP_2X_EVENTS, ...OCPP_21_EVENTS].sort(),
    ).toEqual([...OCPP_NOTIFICATION_EVENT_TYPES].sort());
    expect(OCPP_COMMON_EVENTS).toContain('ocpp.SecurityEventNotification');
    expect(OCPP_2X_EVENTS).toContain('ocpp.NotifyReport');
    expect(OCPP_21_EVENTS).not.toContain('ocpp.NotifyReport');
    expect(OCPP_EVENT_TYPES).toEqual(OCPP_NOTIFICATION_EVENT_TYPES);
  });

  it('list every OCPP and station event with templates, in all five languages', () => {
    const listed = new Set<string>(OCPP_NOTIFICATION_EVENT_TYPES);
    const byLanguage = new Map<string, Set<string>>();
    for (const path of Object.keys(OCPP_TEMPLATES)) {
      const { language, event } = templateEvent(path);
      expect(listed.has(event), `${event} has templates but is in no OCPP group`).toBe(true);
      const events = byLanguage.get(language) ?? new Set<string>();
      events.add(event);
      byLanguage.set(language, events);
    }
    expect([...byLanguage.keys()].sort()).toEqual(Object.keys(LOCALES).sort());
    for (const [language, events] of byLanguage) {
      expect([...events].sort(), language).toEqual([...listed].sort());
    }
  });

  it('documents every variable the OCPP templates use', () => {
    for (const [path, source] of Object.entries(OCPP_TEMPLATES)) {
      const { event } = templateEvent(path);
      const documented = new Set((TEMPLATE_VARIABLES[event] ?? []).map((v) => v.name));
      for (const match of source.matchAll(/{{{?(?:#if |#unless |else if )?([a-zA-Z]+)}?}}/g)) {
        const name = match[1] ?? '';
        if (name === 'else' || name.startsWith('company')) continue;
        expect(documented.has(name), `${path}: {{${name}}}`).toBe(true);
      }
    }
  });
});
