// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the charts hand to ApexCharts: a dot for a single day, axes of small numbers without
// repeated or missing labels, and series named after what they show.

import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ApexOptions } from 'apexcharts';

const drawn = vi.hoisted(
  (): { options: ApexOptions; series: { name: string }[]; height: unknown } => ({
    options: {},
    series: [],
    height: null,
  }),
);
vi.mock('@/components/ui/apex-chart', () => ({
  ApexChart: (props: typeof drawn) => {
    Object.assign(drawn, props);
    return null;
  },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // The texts put into a text show in brackets behind its key.
    t: (key: string, values?: Record<string, unknown>) => {
      const texts = Object.values(values ?? {}).filter((v) => String(v).startsWith('dashboard.'));
      return texts.length === 0 ? key : `${key}(${texts.join(',')})`;
    },
    i18n: { language: 'en' },
  }),
}));
const theme = vi.hoisted(() => ({ value: 'light' }));
vi.mock('@/lib/auth', () => ({
  // Holds a React hook like the real one, so React notices a changed hook order.
  useAuth: (selector: (s: { theme: string; user: { timezone: string } }) => unknown) =>
    useState(selector({ theme: theme.value, user: { timezone: 'UTC' } }))[0],
}));

import { CHART_SURFACE_COLOR } from '@/lib/chart-theme';
import { EnergyChart } from '../EnergyChart';
import { EvsesByConnectorTypeChart } from '../EvsesByConnectorTypeChart';
import { FinanceRevenueChart } from '../FinanceRevenueChart';
import { FreeVendChart } from '../FreeVendChart';
import { LocationsByCityChart } from '../LocationsByCityChart';
import { PeakUsageChart } from '../PeakUsageChart';
import { PopularTimesChart } from '../PopularTimesChart';
import { RevenueChart } from '../RevenueChart';
import { SessionsChart } from '../SessionsChart';
import { SimDataUsageChart } from '../SimDataUsageChart';
import { StationEnergyChart } from '../StationEnergyChart';
import { StationUptimeChart } from '../StationUptimeChart';

afterEach(cleanup);

type Axis = {
  min: number;
  max: number;
  tickAmount: number;
  labels: { formatter: (v: number) => string; minWidth?: number };
};

function axisLabels(axis: Axis): string[] {
  const step = (axis.max - axis.min) / axis.tickAmount;
  return Array.from({ length: axis.tickAmount + 1 }, (_, i) =>
    axis.labels.formatter(axis.min + i * step),
  );
}

describe('line charts of one day', () => {
  const day = '2026-12-28';
  it.each([
    ['energy', <EnergyChart key="e" data={[{ date: day, energyWh: 5000 }]} />],
    [
      'revenue',
      <RevenueChart
        key="r"
        currency="USD"
        data={[{ date: day, revenueCents: 450, sessionCount: 1 }]}
      />,
    ],
    ['uptime', <StationUptimeChart key="u" data={[{ date: day, uptimePercent: 98 }]} />],
    [
      'free vend',
      <FreeVendChart
        key="f"
        data={{
          days: [{ date: day, sessionCount: 1, energyWh: 5000 }],
          totals: { sessionCount: 1, energyWh: 5000 },
          freeVendSiteCount: 1,
        }}
      />,
    ],
  ])('%s shows a dot, as there is no line to draw', (_name, chart) => {
    render(chart);
    expect(drawn.options.markers?.size).toBeGreaterThan(0);
  });

  it('shows no dots on a line', () => {
    render(
      <EnergyChart
        data={[
          { date: '2026-12-27', energyWh: 1 },
          { date: day, energyWh: 2 },
        ]}
      />,
    );
    expect(drawn.options.markers?.size).toBe(0);
  });
});

describe('axes of small numbers', () => {
  it('counts sessions in whole steps from 0 and leaves the title its room', () => {
    render(<SessionsChart data={[{ date: '2026-12-28', count: 2 }]} />);
    const axis = drawn.options.yaxis as Axis;
    // The step above the highest bar holds its value.
    expect(axisLabels(axis)).toEqual(['0', '1', '2', '3']);
    expect(axis.labels.minWidth).toBeGreaterThanOrEqual(40);
  });

  it('never shows the same energy twice', () => {
    render(<EnergyChart data={[{ date: '2026-12-28', energyWh: 40 }]} />);
    const labels = axisLabels(drawn.options.yaxis as Axis);
    expect(labels).toEqual(['0.0', '0.1']);
  });

  it('steps through SIM data in round megabytes', () => {
    render(
      <SimDataUsageChart
        data={
          {
            usage: {
              totalBytes: 38_000_000,
              sessions: 3,
              days: [{ date: '2026-12-28', bytes: 38_000_000 }],
            },
          } as never
        }
      />,
    );
    expect(axisLabels(drawn.options.yaxis as Axis)).toEqual([
      '0 B',
      '10 MB',
      '20 MB',
      '30 MB',
      '40 MB',
    ]);
  });

  it('gives each of 20 cities its own row', () => {
    render(
      <LocationsByCityChart
        data={{
          cities: Array.from({ length: 20 }, (_, i) => ({
            city: `City ${String(i)}`,
            siteCount: 1,
            stationCount: 1,
          })),
          other: { siteCount: 0, stationCount: 0 },
        }}
      />,
    );
    expect(Number(drawn.height)).toBeGreaterThanOrEqual(20 * 26);
  });
});

describe('charts on the dark theme and beside a taller card', () => {
  /** The contrast of two colors (WCAG 2.2, 1.4.11 asks 3:1 of a line). */
  const contrast = (a: string, b: string): number => {
    const light = (hex: string): number => {
      const [r = 0, g = 0, blue = 0] = [1, 3, 5].map((i) => {
        const v = parseInt(hex.slice(i, i + 2), 16) / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
    };
    const [low = 0, high = 0] = [light(a), light(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
  };

  afterEach(() => {
    theme.value = 'light';
    vi.unstubAllGlobals();
  });

  it.each(['light', 'dark'] as const)('draws the energy line clear of the %s card', (mode) => {
    theme.value = mode;
    render(<EnergyChart data={[{ date: '2026-12-28', energyWh: 5000 }]} />);
    const color = String((drawn.options.colors as string[])[0]);
    expect(contrast(color, CHART_SURFACE_COLOR[mode])).toBeGreaterThan(4);
  });

  it('writes no 0 over the axis on a day without a session', () => {
    render(<SessionsChart data={[{ date: '2026-12-28', count: 2 }]} />);
    const { formatter: label } = drawn.options.dataLabels as unknown as {
      formatter: (v: number) => string;
    };
    expect([label(0), label(2), label(1644)]).toEqual(['', '2', '1,644']);
  });

  it('fills the card with the invoiced and received money, never below the usual height', () => {
    let measure: (height: number) => void = () => undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: (entries: { contentRect: { height: number } }[]) => void) {
          measure = (height) => {
            callback([{ contentRect: { height } }]);
          };
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    render(
      <FinanceRevenueChart
        currency="USD"
        months={[{ key: '2026-12', grossCents: 100, receivedCents: 50 }]}
      />,
    );
    expect(drawn.height).toBe(300);
    act(() => {
      measure(536.4);
    });
    expect(drawn.height).toBe(536);
    act(() => {
      measure(120);
    });
    expect(drawn.height).toBe(300);
  });
});

describe('the name of the amounts', () => {
  const data = [{ date: '2026-12-28', revenueCents: 1, sessionCount: 1 }];
  it('is Revenue, or what the caller shows, such as a fleet cost', () => {
    render(<RevenueChart currency="USD" data={data} />);
    expect(drawn.series[0]?.name).toBe('charts.revenue');
    cleanup();
    render(
      <RevenueChart currency="USD" data={data} title="Fleet Cost per Day" seriesName="Cost" />,
    );
    expect(drawn.series[0]?.name).toBe('Cost');
  });
});

describe('a tooltip with two counts', () => {
  const tooltip = (): string => {
    const y = drawn.options.tooltip?.y as {
      formatter: (value: number, opts: { dataPointIndex: number }) => string;
    };
    return y.formatter(1, { dataPointIndex: 0 });
  };

  it('counts the stations and the sites of a city one by one', () => {
    render(
      <LocationsByCityChart
        data={{
          cities: [{ city: 'Berlin', siteCount: 1, stationCount: 1 }],
          other: { siteCount: 0, stationCount: 0 },
        }}
      />,
    );
    expect(tooltip()).toBe(
      'dashboard.cityTooltip(dashboard.counts.stations,dashboard.counts.sites)',
    );
  });

  it('counts the EVSEs and the connectors of a type one by one', () => {
    render(
      <EvsesByConnectorTypeChart
        data={[{ connectorType: 'cCCS1', evseCount: 1, connectorCount: 1 }]}
      />,
    );
    expect(tooltip()).toBe(
      'dashboard.connectorTypeTooltip(dashboard.counts.evses,dashboard.counts.connectors)',
    );
  });
});

describe('uptime chart', () => {
  it('goes from no data to data and back without a break', () => {
    const { rerender } = render(<StationUptimeChart data={[]} />);
    expect(screen.getByText('charts.noUptimeData')).toBeTruthy();
    rerender(<StationUptimeChart data={[{ date: '2026-12-28', uptimePercent: 98 }]} />);
    expect(screen.queryByText('charts.noUptimeData')).toBeNull();
    rerender(<StationUptimeChart data={[]} />);
    expect(screen.getByText('charts.noUptimeData')).toBeTruthy();
  });
});

describe('Peak Usage', () => {
  it('has Monday on top, first in the table, and writes its counts like the page', () => {
    render(<PeakUsageChart data={[{ hour: 9, dayOfWeek: 1, count: 8657 }]} />);
    const { yaxis, tooltip } = drawn.options as {
      yaxis: { reversed?: boolean };
      tooltip: { y: { formatter: (count: number) => string } };
    };
    // ApexCharts draws the first series at the foot, unless the axis is reversed.
    expect(yaxis.reversed).toBe(true);
    expect(drawn.series.map((s) => s.name)).toEqual(
      ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => `charts.${day}`),
    );
    expect(tooltip.y.formatter(8657)).toBe('8,657');
  });
});

describe('charts with a value on each bar', () => {
  it.each([
    ['sessions', <SessionsChart key="s" data={[{ date: '2026-12-28', count: 116 }]} />, 116, '116'],
    [
      'energy',
      <StationEnergyChart key="e" data={[{ date: '2026-12-28', energyWh: 116000 }]} />,
      116000,
      '116.0',
    ],
  ])('writes it above the bar: %s', (_name, chart, value, text) => {
    render(chart);
    const { plotOptions, dataLabels } = drawn.options;
    expect(plotOptions?.bar?.dataLabels?.position).toBe('top');
    expect(dataLabels?.formatter?.(value)).toBe(text);
  });
});

describe('Popular Times', () => {
  it('writes the average of the tooltip like the page', () => {
    render(<PopularTimesChart data={[{ dow: 1, hour: 9, avgSessions: 1234.5 }]} timezone="UTC" />);
    const { y } = drawn.options.tooltip as { y: { formatter: (average: number) => string } };
    expect(y.formatter(1234.5)).toBe('1,234.5 charts.avgSessions');
  });
});
