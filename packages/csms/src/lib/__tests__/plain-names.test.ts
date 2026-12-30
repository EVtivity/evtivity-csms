// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { OCPP_NOTIFICATION_EVENT_TYPES } from '@evtivity/lib/notification-events';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zhTw from '@/i18n/locales/zh-TW.json';
import zh from '@/i18n/locales/zh.json';
import { DRIVER_EVENT_TYPES, OPERATOR_EVENT_TYPES } from '../template-variables';
import {
  accessLogActionName,
  accessLogActionsNamed,
  codeWords,
  eventName,
  stopReasonName,
  triggerReasonName,
} from '../plain-names';

const SCHEMAS = import.meta.glob<string>(
  [
    '../../../../../schemas/ocpp-2.1/TransactionEventRequest.json',
    '../../../../../schemas/ocpp-1.6/StopTransaction.json',
  ],
  { query: '?raw', import: 'default', eager: true },
);

const LOCALES = { en, de, es, zh, 'zh-TW': zhTw };

const t = ((key: string, options: Record<string, unknown> = {}) => {
  const value = key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
  if (value == null) return options['defaultValue'] ?? key;
  if (typeof value !== 'string') return value;
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name]));
}) as unknown as TFunction;

function schemaEnum(file: string, type: string): string[] {
  const [, raw] = Object.entries(SCHEMAS).find(([path]) => path.endsWith(file)) ?? [];
  const schema = JSON.parse(raw ?? '{}') as {
    definitions?: Record<string, { enum: string[] }>;
    properties: Record<string, { enum?: string[] }>;
  };
  return schema.definitions?.[type]?.enum ?? schema.properties[type]?.enum ?? [];
}

describe('plain names', () => {
  it('names every notification event in every language', () => {
    const events = [
      ...DRIVER_EVENT_TYPES,
      ...OPERATOR_EVENT_TYPES,
      ...OCPP_NOTIFICATION_EVENT_TYPES,
    ];
    expect(events.length).toBeGreaterThan(90);
    for (const [language, locale] of Object.entries(LOCALES)) {
      const names = locale.notifications.eventNames as Record<string, string>;
      expect(events.filter((event) => !names[event]).join(' '), language).toBe('');
    }
    expect(eventName(t, 'payment.CaptureFailed')).toBe('Payment Not Collected');
  });

  it('names every OCPP stop reason and trigger reason in every language', () => {
    const stops = [
      ...schemaEnum('TransactionEventRequest.json', 'ReasonEnumType'),
      ...schemaEnum('StopTransaction.json', 'reason'),
    ];
    const triggers = schemaEnum('TransactionEventRequest.json', 'TriggerReasonEnumType');
    expect(stops.length).toBeGreaterThan(25);
    expect(triggers.length).toBeGreaterThan(25);
    for (const [language, locale] of Object.entries(LOCALES)) {
      const stopNames = locale.sessions.stopReasons as Record<string, string>;
      const triggerNames = locale.transactions.triggers as Record<string, string>;
      expect(stops.filter((reason) => !stopNames[reason]).join(' '), language).toBe('');
      expect(triggers.filter((reason) => !triggerNames[reason]).join(' '), language).toBe('');
    }
    expect(stopReasonName(t, 'MissingPaymentMethod')).toBe('No Payment Method');
    expect(triggerReasonName(t, 'EVDeparted')).toBe('Vehicle Left');
  });

  it.each([
    ['POST', '/v1/users/me/webauthn/registration', 'user.create', 'Passkey Added'],
    ['DELETE', '/v1/users/me/webauthn/12', 'user.delete', 'Passkey Removed'],
    ['POST', '/v1/users/me/change-password', 'user.create', 'Password Changed'],
    ['POST', '/v1/users/me/mfa/confirm', 'user.create', 'Two-Factor Authentication Turned On'],
    ['DELETE', '/v1/users/me/mfa', 'user.delete', 'Two-Factor Authentication Turned Off'],
    ['POST', '/v1/users/usr_1/unlock', 'user.create', 'Sign-In Unlocked'],
    ['POST', '/v1/users', 'user.create', 'User: Sent or Created'],
  ])('names %s %s', (method, path, action, name) => {
    expect(accessLogActionName(t, action, { method, path })).toBe(name);
  });

  it('names a change of the account the browser logged, new and old', () => {
    expect(accessLogActionName(t, 'account.passkeyAdded')).toBe('Passkey Added');
    expect(accessLogActionName(t, 'account.signInUnlocked')).toBe('Sign-In Unlocked');
    const metadata = { path: '/v1/users/usr_1/unlock' };
    expect(accessLogActionName(t, 'user.create', { metadata })).toBe('Sign-In Unlocked');
    expect(accessLogActionName(t, 'user.create', { metadata: null })).toBe('User: Sent or Created');
  });

  it('finds the action codes by their shown name', () => {
    expect(accessLogActionsNamed(t, 'passkey')).toEqual([
      'account.passkeyAdded',
      'account.passkeyRemoved',
    ]);
    expect(accessLogActionsNamed(t, 'Simulator: Ch')).toEqual(['cs.update']);
    expect(accessLogActionsNamed(t, 'signed in')).toEqual(['login']);
    expect(accessLogActionsNamed(t, 'p')).toEqual([]);
    expect(accessLogActionsNamed(t, 'no such name')).toEqual([]);
    expect(accessLogActionsNamed(t, 'changed').length).toBeLessThanOrEqual(200);
  });

  it('names what a user did, and reads an unknown code as its words', () => {
    expect(accessLogActionName(t, 'station.create')).toBe('Station: Sent or Created');
    expect(accessLogActionName(t, 'cs.create')).toBe('Simulator: Sent or Created');
    expect(accessLogActionName(t, 'login')).toBe('Signed In');
    expect(accessLogActionName(t, 'new_thing.update')).toBe('New thing: Changed');
    expect(codeWords('VendorEVFault')).toBe('Vendor EV Fault');
  });
});
