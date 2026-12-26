// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import csmsEn from '../locales/en.json';
import csmsDe from '../locales/de.json';
import csmsEs from '../locales/es.json';
import csmsZh from '../locales/zh.json';
import csmsZhTW from '../locales/zh-TW.json';

// By glob, not by import: the image build of the dashboard type checks this file without the portal.
const PORTAL = import.meta.glob<Record<string, unknown>>(
  '../../../../portal/src/i18n/locales/*.json',
  { eager: true, import: 'default' },
);

// Words `frontend/i18n.md` replaces, and forms of address it does not use, stay out.
const REJECTED: Record<string, RegExp> = {
  de: /Flottenverwalter/,
  // usted, never tú.
  es: /(?<!\p{L})(?:tus?|tuy[oa]s?|tú|ti|te|contigo|puedes|quieres|tienes|estás|necesitas|inténtalo|déjalo)(?!\p{L})/iu,
  zh: /(?<!停)车场(?!站)/,
  'zh-TW': /(?<!停)車場(?!站)|(?:價格|定價)群組|通行金鑰|韌體/,
};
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
