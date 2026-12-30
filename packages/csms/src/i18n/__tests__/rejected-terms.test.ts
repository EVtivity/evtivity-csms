// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import csmsEn from '../locales/en.json';
import csmsDe from '../locales/de.json';
import csmsEs from '../locales/es.json';
import csmsZh from '../locales/zh.json';
import csmsZhTW from '../locales/zh-TW.json';
import { REJECTED } from './helpers/rejected-words';

// By glob, not by import: the image build of the dashboard type checks this file without the portal.
const PORTAL = import.meta.glob<Record<string, unknown>>(
  '../../../../portal/src/i18n/locales/*.json',
  { eager: true, import: 'default' },
);

const SITE: Record<string, string> = { zh: '充电站', 'zh-TW': '充電站' };

function flatten(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (node == null || typeof node !== 'object') return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
    flatten(v, prefix === '' ? k : `${prefix}.${k}`),
  );
}

const TEXTS: Record<string, Record<string, unknown>> = {
  csms: { en: csmsEn, de: csmsDe, es: csmsEs, zh: csmsZh, 'zh-TW': csmsZhTW },
  portal: Object.fromEntries(
    Object.entries(PORTAL).map(([path, texts]) => [path.replace(/^.*\/|\.json$/g, ''), texts]),
  ),
};
const read = (app: string, lang: string): [string, string][] => flatten(TEXTS[app]?.[lang]);

it('reads both apps in the same languages', () => {
  expect(Object.keys(TEXTS['portal'] ?? {}).sort()).toEqual(
    Object.keys(TEXTS['csms'] ?? {}).sort(),
  );
});

describe.each(['csms', 'portal'])('the texts of %s', (app) => {
  const en = new Map(read(app, 'en'));

  it.each(Object.keys(REJECTED))('use no rejected word in %s', (lang) => {
    expect(read(app, lang).filter(([, text]) => REJECTED[lang]?.test(text))).toEqual([]);
  });

  it.each(Object.keys(SITE))('say %s "site" only where the English text means a site', (lang) => {
    const wrong = read(app, lang).filter(([key, text]) => {
      const english = en.get(key) ?? en.get(key.replace(/_\w+$/, '_other')) ?? '';
      return text.includes(SITE[lang] ?? '') && !/\bsites?\b|location/i.test(english);
    });
    expect(wrong).toEqual([]);
  });
});

it('speaks to operators with Sie and to drivers with du in German', () => {
  const du = /(?<!\p{L})(?:du|dir|dich|dein\p{L}*)(?!\p{L})/iu;
  // A capital inside a sentence: at its start "Sie" is also "she" or "they".
  const sie = /(?<![.!?:] )(?<!\p{L})(?<!^)(?:Sie|Ihnen|Ihr(?:e[mnrs]?)?)(?!\p{L})/u;
  expect(read('csms', 'de').filter(([, text]) => du.test(text))).toEqual([]);
  expect(read('portal', 'de').filter(([, text]) => sie.test(text))).toEqual([]);
});

it('names a charging session, a connector and a token in error texts as the tables do', () => {
  // The session of a sign-in is a Sitzung, and the plug a driver plugs in again a Stecker.
  const signIn = ['SESSION_REQUIRED', 'STATUS_CHECK_TIMEOUT'];
  const errors = (lang: string): [string, string][] =>
    ['csms', 'portal'].flatMap((app) =>
      read(app, lang).filter(([key]) => /^errors\.[A-Z]/.test(key)),
    );
  expect(errors('de').length).toBeGreaterThan(1000);
  expect(
    errors('de').filter(
      ([key, text]) =>
        !signIn.includes(key.replace('errors.', '')) &&
        /\p{L}*sitzung|Stecker|Ladepunkt/iu.test(text),
    ),
  ).toEqual([]);
  expect(errors('zh-TW').filter(([, text]) => /token/i.test(text))).toEqual([]);
});

it('never calls a power in kW a money budget in Spanish and Chinese', () => {
  const power = (lang: string): string[] =>
    read('csms', lang)
      .filter(([key]) => /localControllers\.(?:no)?budget|UNIT_LOAD_BUDGET|unit_?budget/i.test(key))
      .map(([, text]) => text);
  expect(power('es')).not.toHaveLength(0);
  expect(power('es').filter((text) => /presupuesto/i.test(text))).toEqual([]);
  expect(power('zh').filter((text) => /(?<!功率)预算/.test(text))).toEqual([]);
  expect(power('zh-TW').filter((text) => /(?<!功率)預算/.test(text))).toEqual([]);
});

it('names the uptime the same way in every traditional Chinese text', () => {
  const uptime = read('csms', 'zh-TW').filter(
    ([key]) => /(?:^|\.)uptime\w*$/i.test(key) && /^(?:dashboard|charts|metrics)\./.test(key),
  );
  expect(uptime.length).toBeGreaterThan(3);
  expect(uptime.filter(([, text]) => !text.includes('正常執行時間'))).toEqual([]);
});
