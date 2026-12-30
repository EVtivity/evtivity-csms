// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A PDF report names a stop reason or a payment status as the pages do.

import { describe, expect, it } from 'vitest';
import { UI_LANGUAGES } from '@evtivity/lib/languages';
import { getReportLabels } from '@evtivity/lib/report-labels';
import de from '../locales/de.json';
import en from '../locales/en.json';
import es from '../locales/es.json';
import zh from '../locales/zh.json';
import zhTw from '../locales/zh-TW.json';

const LOCALES = { en, de, es, zh, 'zh-TW': zhTw };

describe.each(UI_LANGUAGES)('names in reports and pages in %s', (language) => {
  it('are the same', () => {
    const { values } = getReportLabels(language);
    const page = LOCALES[language];
    expect(values.stopReasons).toEqual(page.sessions.stopReasons);
    expect(values.paymentStatuses).toEqual(page.payments.statuses);
  });
});
