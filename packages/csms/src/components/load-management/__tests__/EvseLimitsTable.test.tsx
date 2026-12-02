// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
});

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
      profileId: 1000000002,
      profile: { evseId: 1, chargingProfile: { id: 1000000002 } },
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
      profileId: 1000000003,
      profile: {
        evseId: 2,
        chargingProfile: {
          id: 1000000003,
          chargingProfilePurpose: 'TxProfile',
        },
      },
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

describe('the EVSE limits table of a station without units', () => {
  it('shows the phase each single-phase car is sent to and which EVSEs switch phases', () => {
    renderTable(STATION);
    expect(
      screen.getByText('loadManagement.evseLimitPhaseToUse:{"text":"16 A","phase":2}'),
    ).toBeTruthy();
    expect(
      screen.getByText('loadManagement.evseLimitPhaseToUse:{"text":"16 A","phase":2}'),
    ).toBeTruthy();
    expect(screen.getByText('50 kW')).toBeTruthy();
    expect(screen.getByText('loadManagement.limit')).toBeTruthy();
    expect(screen.getByText('loadManagement.lastSent')).toBeTruthy();
    expect(screen.queryByText(/evseLimitsFootnote/)).toBeNull();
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
    // The idle EVSE rows: the reserved 6 A and the free 0 A.
    expect(screen.getByText('6 A')).toBeTruthy();
    expect(screen.getByText('0 A')).toBeTruthy();
    expect(
      screen.getByText('loadManagement.evseLimitPhaseToUse:{"text":"16 A","phase":2}'),
    ).toBeTruthy();
  });

  it('shows the profile id with a view button only where a profile is stored', () => {
    renderTable(STATION);
    expect(screen.getByText('1000000002')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /loadManagement\.viewProfileFor/ })).toHaveLength(
      2,
    );
    expect(
      screen.getByRole('button', {
        name: 'loadManagement.viewProfileFor:{"target":"loadManagement.evse 1"}',
      }),
    ).toBeTruthy();
    cleanup();
    renderTable({
      ...STATION,
      evseLimits:
        STATION.evseLimits?.map((l) => ({
          evseNumber: l.evseNumber,
          unitId: l.unitId,
          kind: l.kind,
          limitA: l.limitA,
          limitKw: l.limitKw,
          paused: l.paused,
          profileId: null,
          profile: null,
        })) ?? [],
    });
    expect(screen.queryByRole('button', { name: /loadManagement\.viewProfileFor/ })).toBeNull();
    expect(screen.getAllByText('common.na').length).toBeGreaterThan(0);
  });

  it('opens the charging profile dialog with the profile JSON', () => {
    renderTable(STATION);
    fireEvent.click(
      screen.getAllByRole('button', { name: /loadManagement\.viewProfileFor/ })[1] as HTMLElement,
    );
    expect(screen.getByRole('heading', { name: 'stations.chargingProfileDetails' })).toBeTruthy();
    expect(screen.getByText(/chargingProfilePurpose/)).toBeTruthy();
  });

  it('shows the Total / Max card above the table', () => {
    renderTable(STATION);
    expect(screen.getByTestId('evse-limits-summary').textContent).toBe(
      'loadManagement.evseLimitsSummary:{"total":"64.7","max":"22","unit":"kW"}' +
        'loadManagement.evseLimitsSummaryUsed:{"percent":294}',
    );
  });

  it('shows the no-limits note instead of a table without EVSE limits', () => {
    renderTable({ ...STATION, evseLimits: [] });
    expect(screen.queryByText('loadManagement.limit')).toBeNull();
    expect(screen.getByText('loadManagement.evseLimitsNoneYet')).toBeTruthy();
  });
});

describe('a station on EVSE Default Limits (discussion 64 item 4)', () => {
  const onDefaults: CircuitStationStatus = {
    ...STATION,
    balancingMode: 'station',
    allocatedLimitKw: 18.4,
    maxPowerKw: 88,
    stationMaxKw: 61.44,
    evseLimits: [
      {
        evseNumber: 1,
        unitId: null,
        kind: 'ac',
        limitA: 16,
        limitKw: 11.04,
        paused: false,
        idle: false,
        reason: 'tariff_limit',
      },
      {
        evseNumber: 2,
        unitId: null,
        kind: 'ac',
        limitA: 6,
        limitKw: 4.14,
        paused: false,
        idle: true,
        reason: 'evse_default',
      },
    ],
  };

  it('shows a charging EVSE as charging with the reason that held it, an idle one as idle', () => {
    renderTable(onDefaults);
    expect(screen.getByText('loadManagement.evseLimitReason')).toBeTruthy();
    expect(
      screen.getByText('loadManagement.reasons.tariff_limit:{"defaultValue":"tariff_limit"}'),
    ).toBeTruthy();
    expect(screen.getAllByText('loadManagement.evseLimitIdleReason')).toHaveLength(1);
    // The charging EVSE's limit is not greyed out as an idle default.
    expect(screen.getByText('16 A').className).not.toContain('text-muted-foreground');
    expect(screen.getByText('6 A').className).toContain('text-muted-foreground');
  });

  it('shows the station Max Power and the Allocated row with its draw', () => {
    renderTable(onDefaults);
    expect(screen.getByText('loadManagement.stationMaxPower')).toBeTruthy();
    expect(screen.getByText('61.4 kW')).toBeTruthy();
    expect(screen.getByText('loadManagement.allocated')).toBeTruthy();
  });

  it('shows Max Power with the draw and no Allocated row while nothing is allocated', () => {
    const unrated: CircuitStationStatus = { ...onDefaults, allocatedLimitKw: null };
    delete unrated.stationMaxKw;
    renderTable(unrated);
    expect(screen.getByText('loadManagement.stationMaxPower')).toBeTruthy();
    expect(screen.queryByText('loadManagement.allocated')).toBeNull();
    // Falls back to the rated sum of the EVSEs.
    expect(screen.queryByText('61.4 kW')).toBeNull();
  });
});
