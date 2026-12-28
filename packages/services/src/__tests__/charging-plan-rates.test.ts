// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The API saves electricity rates, the worker plans with them and the OCPP server prices sessions
// with them. Nobody can clear a copy another process keeps: a plan made after a rate was saved
// would charge in hours that are dear now, and a session would cost what a kWh cost before.
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

describe('charging plan', () => {
  it('reads the electricity rates without the cache of the process', () => {
    const source = readFileSync(new URL('../charging-plan.service.ts', import.meta.url), 'utf8');
    expect(source).toContain('await loadElectricityRatePeriodsForSite(ctx.siteId)');
    expect(source).not.toContain('getElectricityRatePeriodsForSite');
  });

  it('and the session end read them from the database each time', () => {
    const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
    const reader = read('../../../database/src/lib/electricity-rate.ts');
    expect(reader).not.toMatch(/new Map|TTL/);
    const projector = read('../../../ocpp/src/server/session-lifecycle/transaction-projector.ts');
    expect(projector).toContain('await loadElectricityRatePeriodsForSite(siteId)');
  });
});
