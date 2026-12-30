// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import zh from '@/i18n/locales/zh.json';
import { countText, notAcceptedText } from '../count-text';

const i18n = createInstance({
  lng: 'en',
  fallbackLng: false,
  resources: Object.fromEntries(
    Object.entries({ en, de, es, zh, 'zh-TW': zhTW }).map(([lng, translation]) => [
      lng,
      { translation },
    ]),
  ),
  interpolation: { escapeValue: false },
});
await i18n.init();

const city = (lng: string, stations: number, sites: number): string => {
  const t = i18n.getFixedT(lng);
  return t('dashboard.cityTooltip', {
    stations: countText(t, 'stations', stations),
    sites: countText(t, 'sites', sites),
  });
};

describe('texts with two counts', () => {
  it('gives each count its own singular or plural', () => {
    expect(city('en', 42, 1)).toBe('42 stations, 1 site');
    expect(city('en', 1, 2)).toBe('1 station, 2 sites');
    expect(city('de', 1, 1)).toBe('1 Station, 1 Standort');
    expect(city('es', 1, 3)).toBe('1 estación, 3 sitios');
    expect(city('zh', 1, 1)).toBe('1 个充电桩，1 个充电站');
    expect(city('zh-TW', 2, 1)).toBe('2 個充電樁，1 個充電站');
    const t = i18n.getFixedT('en');
    expect(
      t('dashboard.connectorTypeTooltip', {
        evses: countText(t, 'evses', 1),
        connectors: countText(t, 'connectors', 1),
      }),
    ).toBe('1 EVSE, 1 connector');
  });

  it('counts the stations and the sites of Load Management and the sessions of a currency', () => {
    const line = (lng: string, stations: number, sites: number): string => {
      const t = i18n.getFixedT(lng);
      return t('dashboard.loadManagement.totalsStations', {
        count: stations,
        stations: String(stations),
        sites: t('dashboard.loadManagement.totalsSites', {
          count: sites,
          formatted: String(sites),
        }),
      });
    };
    expect(line('en', 1, 1)).toBe('1 load-managed station on 1 site');
    expect(line('en', 3, 2)).toBe('3 load-managed stations on 2 sites');
    expect(line('de', 1, 2)).toBe('1 Station mit Lastmanagement an 2 Standorten');
    expect(line('es', 2, 1)).toBe('2 estaciones con gestión de carga en 1 sitio');
    const sessions = (lng: string, count: number): string =>
      i18n.getFixedT(lng)('dashboard.otherCurrencySessions', { currency: 'EUR', count });
    expect(sessions('en', 1)).toBe('EUR (1 session)');
    expect(sessions('de', 1)).toBe('EUR (1 Ladevorgang)');
    expect(sessions('es', 2)).toBe('EUR (2 sesiones)');
  });

  it('says one of a thing in the singular', () => {
    const say = (lng: string, key: string, count: number): string =>
      i18n.getFixedT(lng)(key as 'tokens.imported', { count, failed: 1, n: 2 });
    const singular: Record<string, [string, string, string]> = {
      'limitCheck.summary.profiles_known': [
        '1 known profile, not in the way.',
        '1 bekanntes Profil, nicht im Weg.',
        '1 perfil conocido, sin conflicto.',
      ],
      'limitCheck.summary.conflict': [
        '1 profile holds the same slot.',
        '1 Profil belegt denselben Platz.',
        '1 perfil ocupa el mismo lugar.',
      ],
      'limitCheck.summary.rejected': [
        'Refused on 1 of 1 EVSE.',
        'Auf 1 von 1 EVSE abgelehnt.',
        'Rechazado en 1 de 1 EVSE.',
      ],
      'loadManagement.formula.boxCount': ['1 box', '1 Box', '1 caja'],
      'loadManagement.formula.evseCount': ['1 EVSE', '1 EVSE', '1 EVSE'],
      'settings.apiKeyDays': ['1 day', '1 Tag', '1 día'],
      'tokens.imported': ['1 token imported.', '1 Token importiert.', '1 token importado.'],
      'invoiceTemplates.preview.morePages': [
        '1 more page in the Test PDF',
        '1 weitere Seite im Test-PDF',
        '1 página más en el PDF de prueba',
      ],
      'layoutDesigner.browser.group': [
        'Group 2 (1 item)',
        'Gruppe 2 (1 Element)',
        'Grupo 2 (1 elemento)',
      ],
      'invoiceTemplates.assignedFleets': ['1 fleet', '1 Flotte', '1 flota'],
      'invoiceTemplates.assignedDrivers': ['1 driver', '1 Fahrer', '1 conductor'],
    };
    for (const [key, texts] of Object.entries(singular)) {
      expect(['en', 'de', 'es'].map((lng) => say(lng, key, 1))).toEqual(texts);
      for (const lng of ['en', 'de', 'es', 'zh', 'zh-TW']) expect(say(lng, key, 3)).toContain('3');
    }
  });

  it('gives the noun after "x of n" the form of n, and the other counts a singular', () => {
    const say = (lng: string, key: string, count: number): string =>
      i18n.getFixedT(lng)(key as 'sites.freeVendWaiting', {
        count,
        total: count,
        pending: 1,
        refused: 1,
        finished: 1,
        accepted: 1,
      });
    // The words after the count: en, de, es for one, then the same for three.
    const nouns: Record<string, RegExp[]> = {
      'sites.freeVendRefusedOn': [
        /1 of 1 station did/,
        /1 von 1 Station\./,
        /1 de 1 estación\./,
        /1 of 3 stations did/,
        /1 von 3 Stationen\./,
        /1 de 3 estaciones\./,
      ],
      'sites.freeVendRefusedOff': [
        /1 of 1 station did/,
        /1 von 1 Station\./,
        /1 de 1 estación\./,
        /1 of 3 stations did/,
        /1 von 3 Stationen\./,
        /1 de 3 estaciones\./,
      ],
      'sites.freeVendWaiting': [
        /1 of 1 station\./,
        /1 von 1 Station\./,
        /1 de 1 estación\./,
        /1 of 3 stations\./,
        /1 von 3 Stationen\./,
        /1 de 3 estaciones\./,
      ],
      'sites.dynamicQr.enablingProgress': [
        /1 of 1 station /,
        /1 von 1 Station /,
        /1 de 1 estación /,
        /1 of 3 stations /,
        /1 von 3 Stationen /,
        /1 de 3 estaciones /,
      ],
      'sites.dynamicQr.disablingProgress': [
        /1 of 1 station /,
        /1 von 1 Station /,
        /1 de 1 estación /,
        /1 of 3 stations /,
        /1 von 3 Stationen /,
        /1 de 3 estaciones /,
      ],
      'dashboard.loadManagement.stackLabel': [
        /of 1 station$/,
        /von 1 Station$/,
        /de 1 estación$/,
        /of 3 stations$/,
        /von 3 Stationen$/,
        /de 3 estaciones$/,
      ],
      'commands.result.variableCount': [
        /1 of 1 variable\./,
        /1 von 1 Variable /,
        /1 de 1 variable\./,
        /1 of 3 variables\./,
        /1 von 3 Variablen /,
        /1 de 3 variables\./,
      ],
      'limitCheck.pendingClears': [
        /^1 test limit /,
        /^1 Testgrenze /,
        /^1 límite /,
        /^3 test limits /,
        /^3 Testgrenzen /,
        /^3 límites /,
      ],
      'loadManagement.formula.bindingCircuit': [
        /1 charging station$/,
        /1 Ladestation$/,
        /1 estación de carga$/,
        /3 charging stations$/,
        /3 Ladestationen$/,
        /3 estaciones de carga$/,
      ],
      'validation.numberDecimals': [
        /1 digit /,
        /1 Stelle /,
        /1 cifra /,
        /3 digits /,
        /3 Stellen /,
        /3 cifras /,
      ],
      'billingRecipient.allToDriversDescription': [
        /of 1 driver /,
        /von 1 Fahrer /,
        /de 1 conductor /,
        /of 3 drivers /,
        /von 3 Fahrern /,
        /de 3 conductores /,
      ],
      'billingRecipient.allToFleetDescription': [
        /of 1 driver /,
        /von 1 Fahrer /,
        /de 1 conductor /,
        /of 3 drivers /,
        /von 3 Fahrern /,
        /de 3 conductores /,
      ],
    };
    for (const [key, texts] of Object.entries(nouns)) {
      texts.forEach((text, i) => {
        const lng = ['en', 'de', 'es'][i % 3] ?? 'en';
        expect(say(lng, key, i < 3 ? 1 : 3), `${key} ${lng}`).toMatch(text);
      });
      for (const lng of ['zh', 'zh-TW']) expect(say(lng, key, 3), `${key} ${lng}`).toContain('3');
    }
  });

  it('has no text of the limit check without a singular where it counts', () => {
    const texts = Object.entries(en.limitCheck.summary);
    const counting = texts.filter(([, text]) => text.includes('{{count}}')).map(([key]) => key);
    expect(counting.filter((key) => !/_(?:one|other)$/.test(key))).toEqual([]);
    expect(counting).toHaveLength(26);
  });
});

describe('notAcceptedText', () => {
  it('groups the digits of large numbers and stays away without such stations', () => {
    const t = i18n.getFixedT('en');
    const text = notAcceptedText(t, 1052, 1356);
    expect(text).toContain('1,052');
    expect(text).toContain('1,356');
    expect(notAcceptedText(t, 0, 0)).toBeUndefined();
    expect(notAcceptedText(t, 0, 1)).toBeDefined();
  });
});
