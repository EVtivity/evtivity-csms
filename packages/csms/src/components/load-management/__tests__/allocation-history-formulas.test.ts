// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  historyAvailableFormula,
  historyDrawFormula,
  historyLimitFormula,
  historySiteLimitFormula,
  historyStationTotalFormula,
} from '../allocation-history-formulas';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts == null ? key : `${key}:${JSON.stringify(opts)}`) as unknown as TFunction;

const entry = { siteLimitKw: 120, availableKw: 95.5, totalDrawKw: 40.2 };

describe('allocation history formulas', () => {
  it('shows Available as the site limit less the fixed loads', () => {
    const f = historyAvailableFormula(t, entry);
    expect(f.value).toBe(entry.availableKw);
    expect(f.calculation).toBe('120.0 kW - 24.5 kW = 95.5 kW');
  });

  it('shows the logged Draw and Site Limit', () => {
    expect(historyDrawFormula(t, entry).calculation).toBe('= 40.2 kW');
    expect(historySiteLimitFormula(t, entry).value).toBe(120);
  });

  it('adds a station total from its EVSE rows as the list shows it', () => {
    const f = historyStationTotalFormula(t, [7.4, 3.7]);
    expect(f.value).toBeCloseTo(11.1, 9);
    expect(f.calculation).toBe('7.4 kW + 3.7 kW = 11.1 kW');
  });

  it('names the reason of a logged limit, none without one', () => {
    const f = historyLimitFormula(t, { allocatedKw: 11.04, limitA: 16, reason: 'unit_budget' });
    expect(f?.value).toBe(16);
    expect(f?.formula).toContain('loadManagement.reasons.unit_budget');
    expect(f?.calculation).toContain('16.0 A (11.0 kW)');
    expect(historyLimitFormula(t, { allocatedKw: 5, limitA: null, reason: null })).toBeNull();
  });
});
