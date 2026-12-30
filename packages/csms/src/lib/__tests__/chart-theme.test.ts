// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  AXIS_MAX_LABELS,
  barRowsHeight,
  barRowsResponsive,
  categoryAxis,
  categoryChartResponsive,
  donutOptions,
  heatmapRanges,
  lineMarkers,
  securitySeverityColors,
  stackedTotals,
  unitAxisLabel,
  valueAxis,
  valueLabel,
  valuesAboveBars,
  barValuesAxis,
  formatChartDateLabel,
  PHONE_AXIS_MAX_LABELS,
  PHONE_TWO_AXES_MAX_LABELS,
  PHONE_CHART_BREAKPOINT,
  phoneAxisResponsive,
  phoneCategoryAxis,
  phoneValueAxis,
} from '../chart-theme';

describe('valueLabel', () => {
  it('leaves out a value that reads as zero', () => {
    const label = valueLabel((wh) => (wh / 1000).toFixed(1));
    expect([0, 20, 60, 1500].map((wh) => label(wh))).toEqual(['', '', '0.1', '1.5']);
  });
});

describe('valuesAboveBars', () => {
  const format = (n: number) => n.toLocaleString('en-US');
  const bars = valuesAboveBars(false, [1204, 116, 0], format);
  const label = (value: number, gridWidth: number) =>
    bars.dataLabels?.formatter?.(value, { w: { globals: { gridWidth, dataPoints: 14 } } });

  it('stands above the bar in the ink of text, so a low bar never cuts its value', () => {
    expect(bars.plotOptions?.bar?.dataLabels?.position).toBe('top');
    expect(bars.dataLabels?.offsetY).toBeLessThan(0);
    expect(bars.dataLabels?.style?.colors).toEqual(['#334155']);
    expect(valuesAboveBars(true, [1], format).dataLabels?.style?.colors).toEqual(['#cbd5e1']);
  });

  it('writes every value or none, by the longest and the place of a day', () => {
    // Places of 56 px and of 20 px: "1,204" needs about 35 px, "116" about 21 px.
    expect([1204, 116, 0].map((n) => label(n, 784))).toEqual(['1,204', '116', '']);
    expect([1204, 116, 0].map((n) => label(n, 420))).toEqual(['', '', '']);
  });

  it('leaves room for the value above the highest bar', () => {
    for (const max of [1, 2, 5, 100, 1000, 1412, 1990]) {
      expect(barValuesAxis([3, max]).max).toBeGreaterThanOrEqual(max * 1.15);
    }
    expect(barValuesAxis([]).max).toBe(1);
  });
});

describe('phoneCategoryAxis', () => {
  // ApexCharts shows label i when i % round(count / (tickAmount + 1)) === 0.
  function shownLabels(count: number): number {
    const axis = phoneCategoryAxis(count);
    if (axis.tickAmount == null) return count;
    const multiple = Math.round(count / (Number(axis.tickAmount) + 1));
    return Array.from({ length: count }, (_, i) => i).filter((i) => i % multiple === 0).length;
  }

  it('rotates the labels by 45 degrees and hides overlapping ones', () => {
    expect(phoneCategoryAxis(5).labels).toEqual({
      rotate: -45,
      rotateAlways: true,
      hideOverlappingLabels: true,
    });
  });

  it('keeps every label up to the phone maximum', () => {
    expect(phoneCategoryAxis(PHONE_AXIS_MAX_LABELS).tickAmount).toBeUndefined();
    expect(shownLabels(8)).toBe(8);
  });

  it('shows at most the phone maximum of labels for every range up to a year', () => {
    for (let count = 1; count <= 366; count++) {
      const shown = shownLabels(count);
      expect(shown, `count ${String(count)}`).toBeLessThanOrEqual(PHONE_AXIS_MAX_LABELS);
      expect(shown, `count ${String(count)}`).toBeGreaterThanOrEqual(
        Math.min(count, Math.floor(PHONE_AXIS_MAX_LABELS / 2)),
      );
    }
  });
});

describe('categoryChartResponsive', () => {
  it('keeps the compact height below 768 px and adds the phone axis below 640 px', () => {
    const [compact, phone] = categoryChartResponsive(30);
    expect(compact).toEqual({ breakpoint: 768, options: { chart: { height: 250 } } });
    expect(phone?.breakpoint).toBe(PHONE_CHART_BREAKPOINT);
    expect(phone?.options).toMatchObject({
      chart: { height: 250 },
      xaxis: { tickAmount: 9, labels: { rotate: -45, rotateAlways: true } },
    });
  });

  it('passes other phone options through phoneAxisResponsive', () => {
    const entry = phoneAxisResponsive(12, { options: { dataLabels: { enabled: false } } });
    expect(entry.options).toMatchObject({
      dataLabels: { enabled: false },
      xaxis: { tickAmount: 5 },
    });
    expect(entry.options).not.toHaveProperty('chart');
  });

  it('shows fewer days beside two value axes', () => {
    const phone = categoryChartResponsive(8, 250, PHONE_TWO_AXES_MAX_LABELS)[1];
    expect(phone?.options).toMatchObject({ chart: { height: 250 }, xaxis: { tickAmount: 3 } });
  });
});

describe('formatChartDateLabel', () => {
  it('formats YYYY-MM-DD strings as day and month in the UI language without timezone shift', () => {
    expect(formatChartDateLabel('2026-05-30')).toBe('5/30');
    expect(formatChartDateLabel('2026-12-01')).toBe('12/1');
  });

  it('follows the UI language', async () => {
    const i18next = (await import('i18next')).default;
    await i18next.init({ lng: 'de', resources: {} });
    try {
      expect(formatChartDateLabel('2026-05-30')).toBe('30.5.');
    } finally {
      await i18next.changeLanguage('en');
    }
  });

  it('passes through non-date strings', () => {
    expect(formatChartDateLabel('Mon')).toBe('Mon');
  });

  it('does not crash when ApexCharts passes a number', () => {
    // Line charts convert date-like categories to a numeric axis and call
    // the formatter with numbers; a throw here blanks the whole chart.
    expect(formatChartDateLabel(3)).toBe('3');
  });

  it('does not crash when ApexCharts passes undefined', () => {
    expect(formatChartDateLabel(undefined)).toBe('');
  });
});

describe('valueAxis', () => {
  /** The numbers under or beside the axis. */
  function labels(axis: ReturnType<typeof valueAxis>): number[] {
    const step = (axis.max - axis.min) / axis.tickAmount;
    return Array.from({ length: axis.tickAmount + 1 }, (_, i) =>
      Number((axis.min + i * step).toPrecision(12)),
    );
  }

  it('starts at 0 and never repeats a whole number', () => {
    expect(labels(valueAxis([]))).toEqual([0, 1]);
    expect(labels(valueAxis([0, 0]))).toEqual([0, 1]);
    expect(labels(valueAxis([1]))).toEqual([0, 1]);
    expect(labels(valueAxis([1, 3, null]))).toEqual([0, 1, 2, 3]);
    expect(labels(valueAxis([4, 7]))).toEqual([0, 2, 4, 6, 8]);
    expect(labels(valueAxis([4000, 8700]))).toEqual([0, 2000, 4000, 6000, 8000, 10000]);
  });

  it('uses steps of 1, 2 or 5 and holds every value for any size of numbers', () => {
    for (const high of [1, 2, 9, 11, 33, 99, 101, 1234, 38_100_000, 5.5e9]) {
      const axis = valueAxis([high]);
      const step = axis.max / axis.tickAmount;
      expect(axis.min).toBe(0);
      expect(axis.max, String(high)).toBeGreaterThanOrEqual(high);
      expect(axis.tickAmount, String(high)).toBeLessThanOrEqual(5);
      expect(['1', '2', '5'], String(high)).toContain(String(step).replace(/[.0]|e.*/g, ''));
    }
  });

  it('never goes below the smallest difference the labels show', () => {
    // 100 Wh is 0.1 kWh, the smallest label with one decimal.
    expect(labels(valueAxis([40], { smallestStep: 100 }))).toEqual([0, 100]);
    expect(labels(valueAxis([0.25], { smallestStep: 0.1 }))).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it('keeps 0 on the axis for negative values', () => {
    expect(labels(valueAxis([-30, 50]))).toEqual([-40, -20, 0, 20, 40, 60]);
    expect(labels(valueAxis([-2]))).toEqual([-2, -1, 0]);
  });

  it('gives the second axis the number of steps of the first', () => {
    expect(valueAxis([87], { ticks: 4 })).toEqual({ min: 0, max: 200, tickAmount: 4 });
    expect(valueAxis([0], { ticks: 4 }).tickAmount).toBe(4);
  });

  it('counts a stacked bar as its sum', () => {
    expect(stackedTotals([{ data: [1, 2] }, { data: [3, 0] }])).toEqual([4, 2]);
    expect(stackedTotals([])).toEqual([]);
  });
});

describe('category and bar charts', () => {
  it('shows every n-th day once there are more than the labels that fit', () => {
    const days = (count: number) => Array.from({ length: count }, (_, i) => String(i));
    expect(categoryAxis(days(8)).tickAmount).toBeUndefined();
    for (const count of [16, 24, 31, 92, 366]) {
      const axis = categoryAxis(days(count));
      const multiple = Math.round(count / (Number(axis.tickAmount) + 1));
      expect(Math.ceil(count / multiple), String(count)).toBeLessThanOrEqual(AXIS_MAX_LABELS);
    }
    expect(categoryAxis(days(3)).type).toBe('category');
  });

  it('draws a dot for a single value and none for a line', () => {
    expect(lineMarkers(1).size).toBeGreaterThan(0);
    expect(lineMarkers(2).size).toBe(0);
  });

  it('gives every row of a bar chart its height, on a phone too', () => {
    expect(barRowsHeight(3)).toBe(300);
    expect(barRowsHeight(20)).toBe(20 * 26 + 90);
    const [compact, phone] = barRowsResponsive(20, [1060]);
    expect(compact?.options).toEqual({ chart: { height: 20 * 26 + 90 } });
    expect(phone?.options).toMatchObject({
      xaxis: { min: 0, max: 1500, tickAmount: 3 },
      tooltip: { fixed: { enabled: true } },
    });
    expect(barRowsResponsive(3, [1])[0]?.options).toEqual({ chart: { height: 250 } });
  });

  it('writes the 0 of an axis with a unit alone, which ApexCharts otherwise drops', () => {
    const label = unitAxisLabel((n) => `${n.toFixed(1)} kW`);
    expect(['0', '50'].map((v) => label(v))).toEqual(['0', '50.0 kW']);
  });

  it('takes fewer steps on a phone the longer the labels of the axis are', () => {
    const plain = (n: number) => n.toLocaleString('en-US');
    const kw = (n: number) => `${n.toFixed(1)} kW`;
    const steps = (high: number, label: (n: number) => string) =>
      phoneValueAxis([high], 0.1, label).tickAmount;
    expect([steps(300, plain), steps(600_000, plain), steps(500_000_000, plain)]).toEqual([
      3, 2, 1,
    ]);
    expect(phoneValueAxis([110], 0.1, kw)).toEqual({ min: 0, max: 200, tickAmount: 2 });
    expect(barRowsResponsive(2, [110], { smallestStep: 0.1, label: kw })[1]?.options).toMatchObject(
      {
        xaxis: { max: 200, tickAmount: 2 },
      },
    );
  });
});

describe('colors that carry a meaning', () => {
  it('names each slice with its count in the legend', () => {
    const legend = donutOptions(false, ['Available'], ['#fff']).legend;
    const opts = { seriesIndex: 0, w: { globals: { series: [1200, 50] } } };
    expect(legend?.formatter?.('Available', opts)).toBe('Available: 1,200 (96.0%)');
    expect(legend?.formatter?.('Faulted', { ...opts, seriesIndex: 1 })).toBe('Faulted: 50 (4.0%)');
    const none = { seriesIndex: 0, w: { globals: { series: [0] } } };
    expect(legend?.formatter?.('Available', none)).toBe('Available: 0');
  });

  it('writes the count of the tooltip like the legend', () => {
    const y = donutOptions(false, ['Available'], ['#fff']).tooltip?.y as {
      formatter: (count: number) => string;
    };
    expect(y.formatter(8657)).toBe('8,657');
  });

  it('keeps the tooltip off the color of its slice, where its text is hard to read', () => {
    expect(donutOptions(false, ['Available'], ['#fff']).tooltip?.fillSeriesColor).toBe(false);
  });

  it('writes no percent on the ring, which is thinner than a percent is wide', () => {
    expect(donutOptions(false, ['Available'], ['#fff']).dataLabels?.enabled).toBe(false);
  });

  it('parts the slices with the color of the card, not with white on dark', () => {
    expect(donutOptions(true, [], []).stroke?.colors).toEqual(['#131a25']);
    expect(donutOptions(false, [], []).stroke?.colors).toEqual(['#ffffff']);
  });

  it('gives a square with one session another color than an empty one', () => {
    for (const dark of [false, true]) {
      for (const max of [0, 1, 3, 4, 50]) {
        const ranges = heatmapRanges(max, dark);
        const colorOf = (n: number) => ranges.find((r) => n >= r.from && n <= r.to)?.color;
        for (let n = 1; n <= max; n++) {
          expect(colorOf(n), `${String(n)} of ${String(max)}`).toBeDefined();
          expect(colorOf(n)).not.toBe(colorOf(0));
        }
      }
    }
  });

  it('keeps red for critical alone', () => {
    const red = (hex: string) => {
      const [r, g] = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16)];
      return r > 150 && g < 80;
    };
    for (const dark of [false, true]) {
      const { critical, ...others } = securitySeverityColors(dark);
      expect(red(critical)).toBe(true);
      expect(Object.values(others).some(red)).toBe(false);
    }
  });
});
