// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Dashboard SIM charts: loading, load error with Retry, empty, and the
// series each draws from the SIM dashboard reply.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import type { ApexOptions } from 'apexcharts';

const captured = vi.hoisted(
  (): { options: ApexOptions | null; series: unknown; texts: Map<string, unknown> } => ({
    options: null,
    series: null,
    // The values a text was last filled with, by its key.
    texts: new Map(),
  }),
);

vi.mock('@/components/ui/apex-chart', () => ({
  ApexChart: (props: { options: ApexOptions; series: unknown }) => {
    captured.options = props.options;
    captured.series = props.series;
    return <div data-testid="apex" />;
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: unknown) => {
      captured.texts.set(key, values);
      return key;
    },
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: { theme: string }) => unknown) => selector({ theme: 'light' }),
}));

import { CHART_COLORS } from '@/lib/chart-theme';
import { SimStatesChart } from '../SimStatesChart';
import { SimDataLimitChart, simBarLabel, simLimitColor } from '../SimDataLimitChart';
import { SimDataUsageChart } from '../SimDataUsageChart';
import { SimAlertsChart } from '../SimAlertsChart';
import type { SimDashboardData } from '../sim-dashboard-data';

afterEach(() => {
  cleanup();
  captured.options = null;
  captured.series = null;
});

const reply = (over: Partial<SimDashboardData> = {}): SimDashboardData => ({
  states: {
    total: 0,
    active: 0,
    suspended: 0,
    pending: 0,
    inactive: 0,
    other: 0,
    notFetched: 0,
    deactivated: 0,
  },
  dataLimit: { withLimit: 0, overLimit: 0, nearLimit: 0, sims: [] },
  usage: { totalBytes: 0, sessions: 0, days: [] },
  alerts: {
    total: 0,
    byKind: {
      data_limit: 0,
      data_warning: 0,
      device_changed: 0,
      device_model_changed: 0,
      first_device: 0,
    },
  },
  since: '2026-12-10T00:00:00.000Z',
  until: '2026-12-18T00:00:00.000Z',
  ...over,
});

type Series = Array<{ name: string; data: number[] }>;

describe('SIM charts', () => {
  it('shows the loading mark and the load error with Retry', () => {
    const { unmount } = render(
      <SimStatesChart
        data={undefined}
        state={{ isLoading: true, isError: false, onRetry: () => undefined }}
      />,
    );
    expect(screen.getByRole('status')).toBeTruthy();
    unmount();
    const onRetry = vi.fn();
    render(
      <SimAlertsChart data={undefined} state={{ isLoading: false, isError: true, onRetry }} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('says when there is nothing to show', () => {
    render(<SimStatesChart data={reply()} />);
    expect(screen.getByText('dashboard.sims.noSims')).toBeTruthy();
    cleanup();
    render(<SimDataLimitChart data={reply()} />);
    expect(screen.getByText('dashboard.sims.noLimits')).toBeTruthy();
    cleanup();
    render(<SimDataUsageChart data={reply()} />);
    expect(screen.getByText('dashboard.sims.noSessions')).toBeTruthy();
    cleanup();
    render(<SimAlertsChart data={reply()} />);
    expect(screen.getByText('dashboard.sims.noAlerts')).toBeTruthy();
  });

  it('draws one bar per state, CSMS-deactivated SIMs last', () => {
    render(
      <SimStatesChart
        data={reply({
          states: {
            total: 12,
            active: 5,
            suspended: 2,
            pending: 1,
            inactive: 1,
            other: 0,
            notFetched: 2,
            deactivated: 1,
          },
        })}
      />,
    );
    expect(captured.series).toEqual([{ name: 'dashboard.sims.sims', data: [5, 2, 1, 1, 0, 2, 1] }]);
    expect((captured.options?.xaxis as { categories: string[] }).categories).toEqual([
      'stations.sim.state.active',
      'stations.sim.state.suspended',
      'stations.sim.state.pending',
      'stations.sim.state.inactive',
      'dashboard.sims.stateOther',
      'dashboard.sims.notFetched',
      'dashboard.sims.deactivated',
    ]);
  });

  it('draws the used share per SIM, colored by how close it is to the limit', () => {
    render(
      <SimDataLimitChart
        data={reply({
          dataLimit: {
            withLimit: 3,
            overLimit: 1,
            nearLimit: 1,
            sims: [
              {
                id: 'sim_1',
                iccid: '89440000000000001234',
                label: null,
                stationOcppId: null,
                provider: 'hologram',
                usedBytes: 1200,
                limitBytes: 1000,
                usedPercent: 120,
              },
              {
                id: 'sim_2',
                iccid: '8944',
                label: null,
                stationOcppId: 'CS-1',
                provider: '1nce',
                usedBytes: 425 * 1024 ** 2,
                limitBytes: 500 * 1024 ** 2,
                usedPercent: 85,
              },
              {
                id: 'sim_3',
                iccid: '8945',
                label: 'Spare',
                stationOcppId: 'CS-2',
                provider: null,
                usedBytes: 100,
                limitBytes: 1000,
                usedPercent: 10,
              },
            ],
          },
        })}
      />,
    );
    expect(captured.series as Series).toEqual([
      { name: 'dashboard.sims.usedShare', data: [120, 85, 10] },
    ]);
    expect((captured.options?.xaxis as { categories: string[] }).categories).toEqual([
      '894400…1234',
      'CS-1',
      'Spare',
    ]);
    expect(captured.options?.colors).toEqual([
      CHART_COLORS.destructive,
      CHART_COLORS.warning,
      CHART_COLORS.primary,
    ]);
    expect(screen.getByText('dashboard.sims.limitSummary')).toBeTruthy();
  });

  it('writes used and limit of a SIM in the unit of its provider', () => {
    const plan = (id: string, provider: string, limitBytes: number) => ({
      id,
      iccid: id,
      label: id,
      stationOcppId: null,
      provider,
      usedBytes: limitBytes / 2,
      limitBytes,
      usedPercent: 50,
    });
    render(
      <SimDataLimitChart
        data={reply({
          dataLimit: {
            withLimit: 2,
            overLimit: 0,
            nearLimit: 0,
            sims: [plan('a', 'hologram', 500_000_000), plan('b', '1nce', 500 * 1024 ** 2)],
          },
        })}
      />,
    );
    const { formatter } = (
      captured.options?.tooltip as {
        y: { formatter: (value: number, opts: { dataPointIndex: number }) => string };
      }
    ).y;
    for (const dataPointIndex of [0, 1]) {
      formatter(50, { dataPointIndex });
      expect(captured.texts.get('dashboard.sims.usedOfLimit')).toMatchObject({
        used: '250 MB',
        limit: '500 MB',
      });
    }
  });

  it('labels a SIM by its label, then its station, then its masked ICCID; 80 percent is near', () => {
    const sim = {
      id: 's',
      iccid: '89440000000000005678',
      label: null,
      stationOcppId: null,
      provider: null,
      usedBytes: 0,
      limitBytes: 1,
      usedPercent: 0,
    };
    expect(simBarLabel(sim)).toBe('894400…5678');
    expect(simBarLabel({ ...sim, stationOcppId: 'CS-9' })).toBe('CS-9');
    expect(simBarLabel({ ...sim, label: 'Lot 3', stationOcppId: 'CS-9' })).toBe('Lot 3');
    expect(simLimitColor(79.99)).toBe(CHART_COLORS.primary);
    expect(simLimitColor(80)).toBe(CHART_COLORS.warning);
    expect(simLimitColor(100)).toBe(CHART_COLORS.destructive);
  });

  it('draws the data per day with the period control', () => {
    render(
      <SimDataUsageChart
        data={reply({
          usage: {
            totalBytes: 3072,
            sessions: 2,
            days: [
              { date: '2026-12-16', bytes: 1024, sessions: 1 },
              { date: '2026-12-17', bytes: 2048, sessions: 1 },
            ],
          },
        })}
        actions={<button type="button">period</button>}
      />,
    );
    expect(captured.series as Series).toEqual([
      { name: 'dashboard.sims.dataUsed', data: [1024, 2048] },
    ]);
    // The days can hold several providers: decimal units.
    expect(captured.texts.get('dashboard.sims.usageSummary')).toMatchObject({ amount: '3.1 KB' });
    expect(screen.getByRole('button', { name: 'period' })).toBeTruthy();
  });

  it('draws the alerts by kind', () => {
    render(
      <SimAlertsChart
        data={reply({
          alerts: {
            total: 4,
            byKind: {
              data_limit: 1,
              data_warning: 2,
              device_changed: 1,
              device_model_changed: 0,
              first_device: 0,
            },
          },
        })}
      />,
    );
    expect(captured.series as Series).toEqual([
      { name: 'dashboard.sims.alerts', data: [1, 2, 1, 0, 0] },
    ]);
  });
});
