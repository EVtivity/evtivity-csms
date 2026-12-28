// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import type { CircuitStationStatus } from '../CircuitStationTable';
import { InfrastructureDetail } from '../InfrastructureDetail';

const STATION: CircuitStationStatus = {
  id: 'sta_units',
  stationId: 'EM4-MASTER-01',
  currentDrawKw: 0,
  allocatedLimitKw: 44,
  maxPowerKw: 88,
  loadPriority: 5,
  loadMinPowerKw: null,
  rateUnit: 'A',
  isOnline: true,
  hasActiveSession: true,
  balancingMode: 'evse',
  usesUnits: true,
  evseLimits: [
    { evseNumber: 1, unitId: 'unt_box1', kind: 'ac', limitA: 16, limitKw: 11.04, paused: false },
    { evseNumber: 2, unitId: 'unt_box1', kind: 'ac', limitA: 0, limitKw: 0, paused: true },
  ],
};

const REPLY = {
  stationId: 'sta_units',
  defaultPhases: 3,
  units: [
    {
      unitId: 'unt_box1',
      name: 'Box 1',
      evseNumbers: [1, 2],
      chargingKind: 'ac',
      budget: { kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
    },
    { unitId: 'unt_box2', name: 'Box 2', evseNumbers: [3, 4], chargingKind: 'ac', budget: null },
    {
      unitId: 'unt_box3',
      name: 'Box 3',
      evseNumbers: [5, 6],
      chargingKind: 'mixed',
      budget: null,
    },
  ],
};

function renderUnit(unitId: string, station: CircuitStationStatus, canWrite = true): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <InfrastructureDetail
          siteId="sit_units"
          selection={{ kind: 'unit', id: unitId, stationId: station.id }}
          hierarchy={[]}
          stations={[station]}
          transformers={[]}
          canWrite={canWrite}
          strategy="equal_share"
          onRefresh={() => undefined}
          onSelect={() => undefined}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

function renderStation(station: CircuitStationStatus): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <InfrastructureDetail
          siteId="sit_units"
          selection={{ kind: 'station', id: station.id }}
          hierarchy={[]}
          stations={[station]}
          transformers={[]}
          canWrite
          strategy="equal_share"
          onRefresh={() => undefined}
          onSelect={() => undefined}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CircuitStationTable unit budgets', () => {
  it('lists the units under the station row in the tree', async () => {
    apiMock.get.mockResolvedValue(REPLY);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { CircuitStationTable } = await import('../CircuitStationTable');
    const { render } = await import('@testing-library/react');
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <CircuitStationTable
            siteId="sit_units"
            stations={[STATION]}
            selectedId={null}
            onSelect={() => undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const units = await screen.findByTestId('circuit-station-units-EM4-MASTER-01');
    expect(units.textContent).toContain('Box 1');
    expect(units.textContent).toContain('Box 2');
    expect(units.textContent).toContain('Box 3');
    expect(
      within(units).getByText('Box 1').previousElementSibling?.getAttribute('data-testid'),
    ).toBe('tree-node-icon-unit');
  });

  it('shows only the budget on the unit pane, no limit profile tables', async () => {
    const [box, ...rest] = REPLY.units;
    const continuous = {
      continuousLoadPercent: 50,
      continuousLoad: { percent: 50, source: 'set' },
    };
    const budget = { ...box?.budget, ...continuous };
    apiMock.get.mockResolvedValue({ ...REPLY, units: [{ ...box, budget }, ...rest] });
    renderUnit('unt_box1', STATION);
    await screen.findByText('Box 1');
    expect(apiMock.get).toHaveBeenCalledWith('/v1/sites/sit_units/stations/sta_units/unit-budgets');
    expect(screen.getByTestId('unit-budget-value').textContent).toBe('32 A');
    expect(screen.getByTestId('unit-budget-phases').textContent).toBe('3');
    expect(screen.getByTestId('unit-budget-continuous-load').textContent).toBe(
      '50% (loadManagement.continuousLoadSourceSet)',
    );
    expect(screen.getByText('loadManagement.unitLimitsOnStation')).toBeTruthy();
    expect(screen.queryByText('16 A')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'loadManagement.evseLimitProfiles' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'common.edit' })).toBeTruthy();
  });

  it('lists every EVSE limit on the station pane, grouped by unit', async () => {
    apiMock.get.mockResolvedValue(REPLY);
    renderStation({
      ...STATION,
      evseLimits: [
        ...(STATION.evseLimits ?? []),
        { evseNumber: 3, unitId: 'unt_box2', kind: 'ac', limitA: 10, limitKw: 6.9, paused: false },
        { evseNumber: 7, unitId: null, kind: 'ac', limitA: 6, limitKw: 4.1, paused: false },
      ],
    });
    expect(
      await screen.findByRole('heading', { name: 'loadManagement.evseLimitProfiles' }),
    ).toBeTruthy();
    const box1 = await screen.findByTestId('evse-limit-unit-unt_box1');
    expect(box1.textContent).toContain('Box 1');
    expect(screen.getByTestId('evse-limit-unit-unt_box2').textContent).toContain('Box 2');
    expect(screen.getByTestId('evse-limit-unit-none').textContent).toContain(
      'loadManagement.evsesWithoutUnit',
    );
    // A unit with no EVSE limit gets no group row.
    expect(screen.queryByTestId('evse-limit-unit-unt_box3')).toBeNull();
    const rows = Array.from(document.querySelectorAll('tbody tr')).map(
      (r) => r.getAttribute('data-testid') ?? '',
    );
    expect(rows).toEqual([
      'evse-limit-unit-unt_box1',
      'evse-limit-row-1',
      'evse-limit-row-2',
      'evse-limit-unit-unt_box2',
      'evse-limit-row-3',
      'evse-limit-unit-none',
      'evse-limit-row-7',
    ]);
    expect(screen.getByTestId('evse-limit-row-1').textContent).toContain('16 A');
    // A paused EVSE shows its limit, never a paused label.
    expect(screen.getByTestId('evse-limit-row-2').textContent).toContain('0 A');
  });

  it('shows no Max Power on a box row, and the station Max Power built from its boxes', async () => {
    apiMock.get.mockResolvedValue(REPLY);
    const capKw = (32 * 0.8 * 230 * 3) / 1000;
    renderStation({
      ...STATION,
      stationMaxKw: capKw,
      maxPowerParts: {
        evses: [
          { evseNumber: 1, unitId: 'unt_box1', kw: 22 },
          { evseNumber: 2, unitId: 'unt_box1', kw: 22 },
        ],
        units: [
          {
            unitId: 'unt_box1',
            unitName: 'Box 1',
            evseKw: 44,
            capKw,
            kind: 'ac',
            ratingA: 32,
            ratingKw: null,
            continuousFactor: 0.8,
            voltageV: 230,
            phaseFactor: 3,
          },
        ],
      },
    });
    const box1 = await screen.findByTestId('evse-limit-unit-unt_box1');
    expect(box1.textContent).not.toContain('loadManagement.stationMaxPower');
    expect(box1.textContent).not.toContain('17.66');
    // The station Max Power is the box's usable power: "Box 1 17.66 kW = 17.7 kW".
    const powerRow = screen.getByTestId('station-allocation-row').parentElement as HTMLElement;
    fireEvent.focus(
      within(powerRow).getByRole('img', {
        name: 'loadManagement.formulaHelp:{"label":"loadManagement.stationMaxPower"}',
      }),
    );
    const tooltip = screen.getByRole('tooltip').textContent;
    expect(tooltip).toContain('loadManagement.formula.maxPowerBoxes');
    expect(tooltip).toContain('Box 1 17.66 kW = 17.7 kW');
  });

  it('shows the station limit profile on the station pane of a station with units', async () => {
    apiMock.get.mockResolvedValue(REPLY);
    renderStation({
      ...STATION,
      balancingMode: 'station',
      evseLimits: [],
      stationLimit: {
        allocatedKw: 22,
        limitA: 32,
        rateUnit: 'A',
        status: 'accepted',
        profileId: 1000000000,
        profile: { evseId: 0 },
        limitAt: null,
      },
    });
    expect(
      await screen.findByRole('heading', { name: 'loadManagement.stationLimitProfiles' }),
    ).toBeTruthy();
    cleanup();
    renderUnit('unt_box1', { ...STATION, stationLimit: null });
    await screen.findByText('Box 1');
    expect(
      screen.queryByRole('heading', { name: 'loadManagement.stationLimitProfiles' }),
    ).toBeNull();
  });

  it('shows loading, then an error with Retry on the unit pane, never the empty selection text', async () => {
    let reject: (err: Error) => void = () => undefined;
    apiMock.get.mockReturnValueOnce(
      new Promise((_resolve, rej) => {
        reject = rej;
      }),
    );
    renderUnit('unt_box1', STATION);
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByText('loadManagement.selectItem')).toBeNull();
    reject(new Error('down'));
    expect(await screen.findByTestId('error-state')).toBeTruthy();
    expect(screen.queryByText('loadManagement.selectItem')).toBeNull();
    apiMock.get.mockResolvedValue(REPLY);
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(await screen.findByText('Box 1')).toBeTruthy();
  });

  it('shows no budget for a unit without one and none for a mixed unit', async () => {
    apiMock.get.mockResolvedValue(REPLY);
    renderUnit('unt_box2', STATION);
    await screen.findByText('Box 2');
    expect(screen.getByTestId('unit-budget-value').textContent).toBe(
      'loadManagement.unitBudgetNone',
    );
    cleanup();
    renderUnit('unt_box3', STATION);
    await screen.findByText('Box 3');
    expect(screen.getByText('loadManagement.unitBudgetMixed')).toBeTruthy();
  });

  const DEFAULTS_STATION: CircuitStationStatus = {
    ...STATION,
    loadLimitMethod: 'evse_defaults_l1',
    evseLimits: [
      { evseNumber: 1, unitId: 'unt_box1', kind: 'ac', limitA: 12.8, limitKw: 8.83, paused: false },
      {
        evseNumber: 2,
        unitId: 'unt_box1',
        kind: 'ac',
        limitA: 12.8,
        limitKw: 8.83,
        paused: false,
        idle: true,
      },
      {
        evseNumber: 4,
        unitId: 'unt_box2',
        kind: 'ac',
        limitA: 0,
        limitKw: 0,
        paused: false,
        idle: true,
      },
    ],
  };

  it('shows a muted line per idle EVSE and the unit total against the budget on EVSE Default Limits', async () => {
    apiMock.get.mockResolvedValue(REPLY);
    renderStation(DEFAULTS_STATION);
    const box1 = await screen.findByTestId('evse-limit-unit-unt_box1');
    expect(screen.getAllByText('12.8 A').length).toBe(2);
    expect(box1.textContent).toContain(
      'loadManagement.evseLimitsSummary:{"total":"25.6","max":"25.6","unit":"A"}',
    );
    // The same shared summary as the station card: the Used line, in A.
    const summary = within(box1).getByTestId('evse-limits-summary-row');
    expect(summary.textContent).toContain('loadManagement.evseLimitsSummaryUsed:{"percent":100}');
    // A unit box row shows no bar.
    expect(within(summary).queryByTestId('allocation-bar')).toBeNull();
    // The unit row, its figures and its bar carry no calculation help icons.
    expect(
      within(box1).queryAllByRole('img', { name: /loadManagement\.formulaHelp/ }),
    ).toHaveLength(0);
    // Box 2 has no budget, so its group shows no Total / Max.
    const box2 = screen.getByTestId('evse-limit-unit-unt_box2');
    expect(box2.textContent).not.toContain('loadManagement.evseLimitsSummary');
    expect(screen.getByText('0 A')).toBeTruthy();
  });

  it('shows no unit total on the whole-station limit', async () => {
    apiMock.get.mockResolvedValue(REPLY);
    renderUnit('unt_box1', { ...DEFAULTS_STATION, loadLimitMethod: 'station_max' });
    await screen.findByText('Box 1');
    expect(screen.queryByTestId('evse-limits-summary')).toBeNull();
  });

  it('opens the unit budget dialog from Edit', async () => {
    apiMock.get.mockResolvedValue(REPLY);
    renderUnit('unt_box2', STATION);
    await screen.findByText('Box 2');
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    expect(
      screen.getByRole('dialog', { name: 'loadManagement.unitBudgetTitle:{"unit":"Box 2"}' }),
    ).toBeTruthy();
  });

  it('shows the unit read only without loadManagement:write', async () => {
    apiMock.get.mockResolvedValue(REPLY);
    renderUnit('unt_box1', STATION, false);
    await screen.findByText('Box 1');
    expect(screen.queryByRole('button', { name: 'common.edit' })).toBeNull();
  });
});
