// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import i18n from 'i18next';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zh from '@/i18n/locales/zh.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import type { ReportItem } from '@evtivity/lib/site-layout-design';
import { drawingNotes } from '../drawing-notes';

const LOCALES = { en, de, es, zh, 'zh-TW': zhTW };
const stations = Array.from({ length: 8 }, (_, i) => ({
  id: `sta_${String(i)}`,
  stationId: `CS-${String(i)}`,
}));
const off = (id: string): ReportItem => ({ code: 'station_off_lot', refId: id, detail: 'x' });

describe('drawingNotes', () => {
  const notes = async (lng: keyof typeof LOCALES, report: ReportItem[]) => {
    const instance = i18n.createInstance();
    await instance.init({ lng, resources: { [lng]: { translation: LOCALES[lng] } } });
    return drawingNotes(report, stations, instance.t);
  };

  it('names each station once, with its reason', async () => {
    expect(await notes('en', [off('sta_1')])).toEqual(['CS-1 stands outside the spots.']);
    expect(
      await notes('en', [
        off('sta_1'),
        off('sta_2'),
        { code: 'evse_without_space', refId: 'sta_3', detail: 'EVSE 1' },
        { code: 'evse_without_space', refId: 'sta_3#u2', detail: 'EVSE 2' },
      ]),
    ).toEqual(['CS-1, CS-2 stand outside the spots.', 'CS-3 has an EVSE without a space.']);
  });

  it('counts the stations past the first five', async () => {
    expect(
      await notes(
        'en',
        stations.map((s) => off(s.id)),
      ),
    ).toEqual(['CS-0, CS-1, CS-2, CS-3, CS-4, 3 more stand outside the spots.']);
  });

  it.each(['de', 'es', 'zh', 'zh-TW'] as const)(
    'speaks the language of the user: %s',
    async (l) => {
      const [text] = await notes(l, [off('sta_1')]);
      expect(text).toContain('CS-1');
      expect(text).not.toContain('outside');
    },
  );
});
