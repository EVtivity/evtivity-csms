// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DASHBOARD_REPORT_FILTERS,
  readFinanceFilterValues,
  reportFiltersFor,
} from '../FinanceReportFilters';

describe('reportFiltersFor', () => {
  it('drops the dashboard filters the type does not take and keeps the others', () => {
    expect(
      reportFiltersFor(
        { siteId: 'sit_1', dateFrom: '2026-01-01', quarter: '1', status: 'paid' },
        ['periodBasis', 'recipientType'],
        { periodBasis: 'billing', recipientType: '', status: 'issued' },
        DASHBOARD_REPORT_FILTERS,
      ),
    ).toEqual({ dateFrom: '2026-01-01', quarter: '1', periodBasis: 'billing' });
  });

  it('keeps the site and station of a station report and adds no finance filter', () => {
    expect(
      reportFiltersFor(
        { siteId: 'sit_1', stationId: 'sta_1' },
        ['siteId', 'stationId'],
        { status: 'paid' },
        DASHBOARD_REPORT_FILTERS,
      ),
    ).toEqual({ siteId: 'sit_1', stationId: 'sta_1' });
  });
});

describe('readFinanceFilterValues', () => {
  it('reads only the finance filters of stored filters', () => {
    expect(
      readFinanceFilterValues({
        siteId: 's',
        paymentMethod: 'cash',
        status: '',
        groupBy: 'period',
      }),
    ).toEqual({ paymentMethod: 'cash', groupBy: 'period' });
    expect(readFinanceFilterValues(null)).toEqual({});
  });
});
