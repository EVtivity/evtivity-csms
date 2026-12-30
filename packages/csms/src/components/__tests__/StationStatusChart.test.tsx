// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import type { ApexOptions } from 'apexcharts';
import i18next from 'i18next';

const captured: { options: ApexOptions | null } = { options: null };

vi.mock('@/components/ui/apex-chart', () => ({
  ApexChart: (props: { options: ApexOptions }) => {
    captured.options = props.options;
    return null;
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
    i18n: { language: i18next.language },
  }),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: { theme: string }) => unknown) => selector({ theme: 'light' }),
}));

import { StationStatusChart } from '../charts/StationStatusChart';

/** The legend of 1900 of 12000 connectors: count and percent. */
function legendText(): string {
  const w = { globals: { series: [1900, 10100] } };
  return captured.options?.legend?.formatter?.('Available', { seriesIndex: 0, w }) ?? '';
}

describe('StationStatusChart', () => {
  beforeAll(async () => {
    await i18next.init({ lng: 'en', resources: {} });
  });

  afterEach(async () => {
    cleanup();
    await i18next.changeLanguage('en');
  });

  it('writes counts and percentages in the UI language', async () => {
    await i18next.changeLanguage('de');
    render(<StationStatusChart data={[{ status: 'available', count: 3 }]} />);

    expect(legendText()).toBe('Available: 1.900 (15,8\u00a0%)');
  });

  it('keeps English formatting for English', () => {
    render(<StationStatusChart data={[{ status: 'available', count: 3 }]} />);

    expect(legendText()).toBe('Available: 1,900 (15.8%)');
  });

  it('names the connectors of offline stations and gives them their gray', () => {
    render(
      <StationStatusChart
        data={[
          { status: 'offline', count: 1 },
          { status: 'unavailable', count: 1 },
        ]}
      />,
    );
    expect(captured.options?.labels?.[0]).toBe('offline');
    expect(captured.options?.colors).toEqual(['#94a3b8', '#475569']);
  });
});
