// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { CHART_TABLE_MAX_COLUMNS, CHART_TABLE_MAX_ROWS, chartTable } from '../chart-table.js';

const number = (value: number) => value.toFixed(1);

describe('chartTable', () => {
  it('names each row by its category and each column by its series, as the chart writes them', () => {
    const table = chartTable(
      {
        xaxis: {
          categories: ['2026-12-01', '2026-12-02'],
          labels: { formatter: (x: string) => x.slice(5) },
        },
        tooltip: { y: [{ formatter: (y: number) => `${String(y)} kWh` }] },
      },
      [
        { name: 'Energy', data: [1, 2] },
        { name: 'A &amp; &lt;b&gt;', data: [3, null] },
      ],
      number,
    );
    expect(table).toEqual({
      columns: ['Energy', 'A & <b>'],
      rows: [
        { label: '12-01', values: ['1 kWh', '3 kWh'] },
        { label: '12-02', values: ['2 kWh', null] },
      ],
      hiddenRows: 0,
      hiddenColumns: 0,
    });
  });

  it('keeps the value formatter of a horizontal bar chart away from its names', () => {
    const table = chartTable(
      {
        plotOptions: { bar: { horizontal: true } },
        xaxis: { categories: ['CCS1'], labels: { formatter: () => 'NaN' } },
        tooltip: {
          y: {
            formatter: (y: number, at: { dataPointIndex: number }) =>
              `${String(y)} at ${String(at.dataPointIndex)}`,
          },
        },
      },
      [{ name: 'EVSEs', data: [7] }],
      number,
    );
    expect(table.rows).toEqual([{ label: 'CCS1', values: ['7 at 0'] }]);
  });

  it('reads a donut, points with their own time, and heatmap cells', () => {
    expect(chartTable({ labels: ['Online'] }, [4], number)).toMatchObject({
      columns: null,
      rows: [{ label: 'Online', values: ['4.0'] }],
    });
    const curves = chartTable(
      { tooltip: { x: { formatter: (x: number) => `t${String(x)}` } } },
      [
        { name: 'a', data: [[10, 1], { x: 20, y: 2 }] },
        { name: 'b', data: [{ x: 20, y: 3 }] },
      ],
      number,
    );
    expect(curves.rows).toEqual([
      { label: 't10', values: ['1.0', null] },
      { label: 't20', values: ['2.0', '3.0'] },
    ]);
  });

  it('stops at a page of rows and columns and says how many are left out', () => {
    const data = Array.from({ length: 5000 }, (_, x) => ({ x, y: x }));
    const table = chartTable(
      {},
      Array.from({ length: 12 }, (_, i) => ({ name: String(i), data })),
      number,
    );
    expect(table.rows).toHaveLength(CHART_TABLE_MAX_ROWS);
    expect(table.columns).toHaveLength(CHART_TABLE_MAX_COLUMNS);
    expect(table).toMatchObject({ hiddenRows: 4950, hiddenColumns: 2 });
  });
});
