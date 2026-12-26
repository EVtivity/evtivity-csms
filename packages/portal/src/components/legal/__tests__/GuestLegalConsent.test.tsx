// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zh from '@/i18n/locales/zh.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import type { NamedOwedLegalDocument } from '@/lib/legal';
import { GuestLegalConsent } from '../GuestLegalConsent';

await i18n.use(initReactI18next).init({
  lng: 'en',
  interpolation: { escapeValue: false },
  resources: Object.fromEntries(
    Object.entries({ en, de, es, zh, 'zh-TW': zhTW }).map(([k, v]) => [k, { translation: v }]),
  ),
});

const doc = (name: string, requirement: 'accept' | 'acknowledge') =>
  ({ key: name, versionId: name, name, requirement }) as unknown as NamedOwedLegalDocument;
const terms = doc('Terms of Service', 'accept');
const rules = doc('Charging Rules', 'accept');
const privacy = doc('Privacy Policy', 'acknowledge');

async function label(language: string, owed: NamedOwedLegalDocument[]): Promise<string> {
  await i18n.changeLanguage(language);
  render(
    <GuestLegalConsent
      legal={{
        owed,
        accepted: false,
        showError: false,
        setAccepted: () => undefined,
        setShowError: () => undefined,
      }}
    />,
  );
  const text = screen.getByText((_, element) => element?.tagName === 'LABEL').textContent;
  cleanup();
  return text;
}
afterEach(cleanup);

describe('the text of the legal checkbox of a guest', () => {
  it('says of each document only what is asked: accepted or read', async () => {
    expect(await label('en', [terms, privacy])).toBe(
      'I accept the Terms of Service and have read the Privacy Policy.',
    );
    expect(await label('en', [terms, rules])).toBe(
      'I accept the Terms of Service and Charging Rules.',
    );
    expect(await label('en', [privacy])).toBe('I have read the Privacy Policy.');
  });

  it.each([
    ['de', 'Ich akzeptiere: Terms of Service. Ich habe gelesen: Privacy Policy.'],
    ['es', 'Acepto: Terms of Service. He leído: Privacy Policy.'],
    ['zh', '我接受Terms of Service，并已阅读Privacy Policy。'],
    ['zh-TW', '我接受Terms of Service，並已閱讀Privacy Policy。'],
  ])('in %s, also with one of the lists empty', async (language, both) => {
    expect(await label(language, [terms, privacy])).toBe(both);
    const accept = await label(language, [terms]);
    expect(accept).toContain('Terms of Service');
    const read = await label(language, [privacy]);
    expect(read).toContain('Privacy Policy');
    expect(`${accept}${read}`).not.toMatch(/\{\{|: \.|legal\./);
  });
});
