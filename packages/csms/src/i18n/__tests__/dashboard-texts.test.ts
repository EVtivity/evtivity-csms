// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import i18next, { type i18n } from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';
import { stationStateCountKey } from '@evtivity/lib/charger-status';
import en from '../locales/en.json';
import es from '../locales/es.json';

const SPANISH = import.meta.glob<string>(
  [
    '../locales/es.json',
    '../../../../portal/src/i18n/locales/es.json',
    '../../../../lib/src/report-labels/es.json',
  ],
  { query: '?raw', import: 'default', eager: true },
);
let texts: i18n;

beforeAll(async () => {
  texts = i18next.createInstance();
  await texts.init({
    lng: 'es',
    fallbackLng: false,
    resources: { es: { translation: es }, en: { translation: en } },
    interpolation: { escapeValue: false },
  });
});

describe('the number of stations in a state on the site layout', () => {
  it('has a plural in Spanish, in lower case after the number', () => {
    const text = (count: number): string => texts.t(stationStateCountKey('offline'), { count });
    expect([text(1), text(3)]).toEqual(['1 desconectada', '3 desconectadas']);
  });

  it('keeps the English badge', () => {
    expect(texts.getFixedT('en')(stationStateCountKey('offline'), { count: 3 })).toBe('3 Offline');
  });
});

describe('Spanish words', () => {
  it('says "costo", never "coste", in the CSMS, the portal and the reports', () => {
    const files = Object.entries(SPANISH);
    expect(files).toHaveLength(3);
    for (const [file, text] of files) {
      expect([file, text.match(/.*\bcostes?\b.*/gi)]).toEqual([file, null]);
    }
  });

  it('names no "worker" on the Dashboard', () => {
    expect(JSON.stringify(Object.values(es.dashboard.worker))).not.toMatch(/worker/i);
  });
});

describe('the text below the title of Logs', () => {
  const LOCALES = import.meta.glob<{ logs: { subtitle: string } }>('../locales/*.json', {
    import: 'default',
    eager: true,
  });

  it('speaks of every tab in every language, not of the access log of the operators alone', () => {
    const subtitles = Object.entries(LOCALES).map(([file, text]) => [file, text.logs.subtitle]);
    expect(subtitles).toHaveLength(5);
    const workers = /worker|segundo plano|后台任务|後臺任務/i;
    for (const [file, subtitle] of subtitles) {
      expect([file, subtitle]).toEqual([file, expect.stringMatching(/CSMS.*API/)]);
      expect([file, subtitle]).toEqual([file, expect.stringMatching(workers)]);
    }
  });
});
