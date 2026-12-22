// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import i18next from 'i18next';
import {
  CUSTOM_SECURITY_EVENT_TYPES,
  SECURITY_EVENT_TYPES_16,
  SECURITY_EVENT_TYPES_2X,
} from '@evtivity/lib/security-severity';
import en from '../../i18n/locales/en.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import zh from '../../i18n/locales/zh.json';
import zhTW from '../../i18n/locales/zh-TW.json';
import {
  CONNECTION_EVENTS,
  resolveSecurityEvent,
  securityEventLabel,
  securityEventOptions,
} from '../security-event-labels';

const LOCALES = { en, de, es, zh, 'zh-TW': zhTW };
const i18n = i18next.createInstance();
await i18n.init({
  lng: 'en',
  resources: Object.fromEntries(
    Object.entries(LOCALES).map(([lng, translation]) => [lng, { translation }]),
  ),
});
const t = i18n.getFixedT('en');

// The API's list, so an event added there cannot miss its label here.
const API_ROUTES = Object.values(
  import.meta.glob<string>('../../../../api/src/routes/stations.ts', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
)[0];

describe('securityEventLabel', () => {
  it.each(Object.entries(LOCALES))('has a label of every known event in %s', (_lng, locale) => {
    expect(Object.keys(locale.stations.connectionEvents)).toEqual([...CONNECTION_EVENTS]);
    expect(Object.keys(locale.simulate.securityEvents)).toEqual(
      expect.arrayContaining([
        ...SECURITY_EVENT_TYPES_16,
        ...SECURITY_EVENT_TYPES_2X,
        ...CUSTOM_SECURITY_EVENT_TYPES,
      ]),
    );
  });

  it('covers the connection events the API lists', () => {
    const list = /CONNECTION_LOG_EVENTS = \[([^\]]*)\]/.exec(API_ROUTES ?? '')?.[1] ?? '';
    expect([...list.matchAll(/'(\w+)'/g)].map((m) => m[1])).toEqual([...CONNECTION_EVENTS]);
  });

  it.each([
    ['StartupOfTheDevice', 'Station Started'],
    ['security_profile_change_sent', 'Security Profile Change Sent'],
    ['DoorSensorOpen', 'Door Sensor Open'],
    ['vendor_door_open', 'Vendor Door Open'],
    ['InvalidTLSHandshake', 'Invalid TLS Handshake'],
    ['Door open: lid.1', 'Door Open: Lid.1'],
    ['constructor', 'Constructor'],
    ['__', '__'],
    ['', ''],
  ])('shows %s as %s', (event, label) => {
    expect(securityEventLabel(t, event)).toBe(label);
  });
});

describe('the event filter', () => {
  const both = { connection: true, security: true };

  it('finds the stored name by label, name or suggestion, in any case', () => {
    const options = securityEventOptions(t, 'ocpp2.1', both, ['DoorSensorOpen']);
    expect(resolveSecurityEvent(options, 'station started')).toBe('StartupOfTheDevice');
    expect(resolveSecurityEvent(options, 'STARTUPOFTHEDEVICE')).toBe('StartupOfTheDevice');
    expect(resolveSecurityEvent(options, 'Station Started · StartupOfTheDevice')).toBe(
      'StartupOfTheDevice',
    );
    expect(resolveSecurityEvent(options, 'Authentication Failed')).toBe('auth_failed');
    expect(resolveSecurityEvent(options, 'Door Sensor Open')).toBe('DoorSensorOpen');
    expect(resolveSecurityEvent(options, ' Unlisted Event ')).toBe('Unlisted Event');
  });

  it('uses the event names of the OCPP version of the station', () => {
    const find = (protocol: string): string =>
      resolveSecurityEvent(securityEventOptions(t, protocol, both, []), 'Invalid CSMS Certificate');
    expect(find('ocpp1.6')).toBe('InvalidCentralSystemCertificate');
    expect(find('ocpp2.0.1')).toBe('InvalidCsmsCertificate');
  });

  it('suggests connection events only without the security events', () => {
    const options = securityEventOptions(t, null, { connection: true, security: false }, ['X']);
    expect(options.map((option) => option.value)).toEqual([...CONNECTION_EVENTS]);
  });
});
