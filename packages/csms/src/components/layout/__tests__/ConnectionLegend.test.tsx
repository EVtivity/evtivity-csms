// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { signalBars } from '@evtivity/lib/signal-grade';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import zh from '@/i18n/locales/zh.json';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { ConnectionLegend } from '../StationStateIcon';

afterEach(cleanup);

describe('ConnectionLegend signal bars', () => {
  it('explains the bars beside Cellular once a station reported a signal', () => {
    render(<ConnectionLegend types={['wifi', 'cellular']} signal />);
    const entry = screen.getByTestId('connection-legend-signal');
    expect(entry.textContent).toContain('sites.layoutView.signalLegend');
    expect(entry.getAttribute('title')).toBe('sites.layoutView.signalLegendHint');
  });

  it.each([
    ['no station reported a signal', ['cellular'] as const, false],
    ['the site has no cellular station', ['wifi'] as const, true],
  ])('has no entry when %s', (_when, types, signal) => {
    render(<ConnectionLegend types={types} signal={signal} />);
    expect(screen.queryByTestId('connection-legend-signal')).toBeNull();
  });

  it('has the limits the bars are drawn with', () => {
    const drawn = [-69, -70, -85, -86, -100, -101, -109, -110].map((dbm) => signalBars(dbm));
    expect(drawn).toEqual([4, 3, 3, 2, 2, 1, 1, 0]);
  });

  it.each(Object.entries({ en, de, es, zh, 'zh-TW': zhTW }))(
    'the hint names the limits of every number of bars (%s)',
    (_language, locale) => {
      const numbers = locale.sites.layoutView.signalLegendHint.match(/-?\d+/g)?.map(Number) ?? [];
      const limits = numbers.filter((n) => n < 0);
      expect(limits).toEqual([-70, -70, -85, -86, -100, -101, -109, -110]);
      expect(numbers.filter((n) => n >= 0).sort()).toEqual([0, 1, 2, 3, 4]);
    },
  );
});
