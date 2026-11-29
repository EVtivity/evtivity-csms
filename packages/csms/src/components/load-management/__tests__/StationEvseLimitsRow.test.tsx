// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));

import type { CircuitStationStatus } from '../CircuitStationTable';
import { InfrastructureDetail } from '../InfrastructureDetail';

const STATION: CircuitStationStatus = {
  id: 'sta_phase',
  stationId: 'CS-PHASE',
  currentDrawKw: 0,
  allocatedLimitKw: 22,
  maxPowerKw: 44,
  loadPriority: 5,
  loadMinPowerKw: null,
  rateUnit: 'A',
  isOnline: true,
  hasActiveSession: true,
  balancingMode: 'evse',
  evseLimitsRefusedAt: null,
  usesUnits: false,
  evseLimits: [
    {
      evseNumber: 1,
      unitId: null,
      kind: 'ac',
      limitA: 16,
      limitKw: 3.68,
      paused: false,
      phaseSwitchingSupported: true,
      phaseToUse: 2,
    },
    {
      evseNumber: 2,
      unitId: null,
      kind: 'ac',
      limitA: 16,
      limitKw: 11.04,
      paused: false,
      phaseSwitchingSupported: true,
      phaseToUse: null,
    },
    { evseNumber: 3, unitId: null, kind: 'dc', limitA: null, limitKw: 50, paused: false },
  ],
};

function renderTable(station: CircuitStationStatus): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <InfrastructureDetail
          siteId="sit_phase"
          selection={{ kind: 'station', id: station.id }}
          hierarchy={[]}
          stations={[station]}
          transformers={[]}
          canWrite={false}
          strategy="equal_share"
          onRefresh={() => undefined}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
});

describe('EVSE limits of a station without units', () => {
  it('shows the phase each single-phase car is sent to and which EVSEs switch phases', () => {
    renderTable(STATION);
    const text = screen.getByTestId('evse-limits-row-sta_phase').textContent;
    expect(text).toContain('loadManagement.evseLimitPhaseToUse');
    expect(text).toContain('"phase":2');
    expect(text).toContain('loadManagement.evseLimitPhaseSwitching');
    expect(text).toContain('"evse":3,"limit":"50 kW"');
    expect(text.match(/evseLimitPhase/g)).toHaveLength(2);
  });

  it('shows each idle EVSE default on its own line, reserved or at 0 A', () => {
    renderTable({
      ...STATION,
      evseLimits: [
        STATION.evseLimits?.[0] ?? {
          evseNumber: 1,
          unitId: null,
          kind: 'ac',
          limitA: 16,
          limitKw: 3.68,
          paused: false,
        },
        {
          evseNumber: 4,
          unitId: null,
          kind: 'ac',
          limitA: 6,
          limitKw: 4.14,
          paused: false,
          idle: true,
        },
        {
          evseNumber: 5,
          unitId: null,
          kind: 'ac',
          limitA: 0,
          limitKw: 0,
          paused: false,
          idle: true,
        },
      ],
    });
    const idle = screen.getAllByTestId('evse-limit-idle').map((e) => e.textContent);
    expect(idle).toHaveLength(2);
    expect(idle[0]).toContain('loadManagement.evseLimitIdleReserved:');
    expect(idle[0]).toContain('6 A');
    expect(idle[1]).toContain('loadManagement.evseLimitIdle:');
    expect(idle[1]).toContain('0 A');
    const row = screen.getByTestId('evse-limits-row-sta_phase').textContent;
    expect(row).toContain('16 A');
    expect(row).toContain('loadManagement.evseLimitPhaseToUse');
  });

  it('shows no idle line on the whole-station limit', () => {
    renderTable(STATION);
    expect(screen.queryByTestId('evse-limit-idle')).toBeNull();
  });

  it('shows no row without EVSE limits', () => {
    renderTable({ ...STATION, evseLimits: [] });
    expect(screen.queryByTestId('evse-limits-row-sta_phase')).toBeNull();
  });
});
