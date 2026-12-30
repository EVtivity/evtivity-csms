// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ApexOptions } from 'apexcharts';

const { charts } = vi.hoisted(() => ({ charts: [] as unknown[] }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => 'light' }));
vi.mock('@/components/ui/apex-chart', () => ({
  ApexChart: ({ options }: { options: unknown }) => {
    charts.push(options);
    return null;
  },
}));

import { StationUptimeChart } from '../StationUptimeChart';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it('names the day the uptime is of, also west of UTC', () => {
  vi.stubEnv('TZ', 'America/Los_Angeles');
  render(<StationUptimeChart data={[{ date: '2026-12-28', uptimePercent: 99 }]} />);
  const labels = ((charts[0] as ApexOptions).xaxis as ApexXAxis).labels;
  expect(labels?.formatter?.('2026-12-28')).toBe('12/28');
});
