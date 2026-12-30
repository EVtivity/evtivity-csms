// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Texts the review of 2026-12-24 found wrong, held in every language.

import { describe, expect, it } from 'vitest';
import de from '../locales/de.json';
import en from '../locales/en.json';
import es from '../locales/es.json';
import zh from '../locales/zh.json';
import zhTw from '../locales/zh-TW.json';

const LOCALES = { en, de, es, zh, 'zh-TW': zhTw };

describe.each(Object.entries(LOCALES))('reviewed texts in %s', (_language, texts) => {
  it('names the RFID card in the monthly limit help, never a bare card (L8)', () => {
    expect(texts.fleets.cards.monthlyLimit.hint).toMatch(/RFID/);
  });

  // Whether a run goes out by email stands below the title (runNowEmailed, notEmailed).
  it('says only that the report run started, nothing about email (L1)', () => {
    expect(texts.reports.runNowQueued).not.toMatch(/mail|correo|邮件|郵件/i);
  });

  // A driver leaves the fleet and stays in the system: the icon and the question say the same.
  it('calls taking something off a list Remove, as its question does, never Delete', () => {
    expect(texts.common.remove).not.toBe(texts.common.delete);
    const word = texts.common.remove.toLowerCase();
    expect(texts.fleets.removeDriver.toLowerCase()).toContain(word);
    expect(texts.fleets.confirmRemoveDriver.toLowerCase()).toContain(word);
  });
});
