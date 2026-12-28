// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  // The Load Management tab is shown only with loadManagement:read; writes come from canWrite.
  const mocked = { useHasPermission: (p: string) => p === 'loadManagement:read' };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (v: string) => v,
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import type { CircuitStationStatus } from '../CircuitStationTable';
import { InfrastructureDetail } from '../InfrastructureDetail';
import { hierarchyWithStation } from '@/__tests__/helpers/load-management-tree';

const STATION: CircuitStationStatus = {
  id: 'sta_one',
  stationId: 'CS-ONE',
  currentDrawKw: 0,
  allocatedLimitKw: 11,
  maxPowerKw: 22,
  loadPriority: 5,
  loadMinPowerKw: null,
  rateUnit: 'A',
  isOnline: true,
  hasActiveSession: false,
  balancingMode: 'station',
};

function renderTable(station: CircuitStationStatus, canWrite: boolean): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <InfrastructureDetail
          siteId="sit_one"
          selection={{ kind: 'station', id: station.id }}
          hierarchy={hierarchyWithStation(station)}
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CircuitStationTable limit method', () => {
  // The Charging Limit Check dialog loads lazily: import its module graph once here, so the
  // click in the test only renders it (a first import under a busy run outlasted findBy's wait).
  beforeAll(async () => {
    await import('@/components/station/limit-check/LimitCheckDialog');
  }, 30_000);

  function optionsOf(select: HTMLElement): Array<{
    value: string;
    label: string;
    textContent: string;
    title: string;
    disabled: boolean;
  }> {
    return Array.from((select as HTMLSelectElement).options).map((o) => ({
      value: o.value,
      label: o.textContent,
      textContent: o.textContent,
      title: o.title,
      disabled: o.disabled,
    }));
  }

  it('offers only the Whole-Station Limit on station balancing', () => {
    apiMock.put.mockResolvedValue({});
    renderTable(STATION, true);
    const cell = screen.getByTestId('circuit-station-limit-method');
    const select = within(cell).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('station_max');
    expect(optionsOf(select).map((o) => o.value)).toEqual(['station_max']);
  });

  it('saves a chosen method on per-EVSE balancing', async () => {
    apiMock.put.mockResolvedValue({});
    renderTable({ ...STATION, balancingMode: 'evse' }, true);
    const cell = screen.getByTestId('circuit-station-limit-method');
    const select = within(cell).getByRole('combobox');
    expect(optionsOf(select).map((o) => o.value)).toEqual([
      'station_max',
      'evse_defaults_l1',
      'evse_defaults_l0',
    ]);
    fireEvent.change(select, { target: { value: 'evse_defaults_l0' } });
    expect(apiMock.put).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(
        '/v1/sites/sit_one/stations/sta_one/load-limit-settings',
        { mode: 'evse', method: 'evse_defaults_l0' },
      );
    });
  });

  it('offers the Whole-Station Limit on per-EVSE balancing with a stored level method', async () => {
    apiMock.put.mockResolvedValue({});
    renderTable({ ...STATION, balancingMode: 'evse', loadLimitMethod: 'evse_defaults_l0' }, true);
    const select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect(optionsOf(select).map((o) => o.value)).toEqual([
      'station_max',
      'evse_defaults_l1',
      'evse_defaults_l0',
    ]);
    fireEvent.change(select, { target: { value: 'station_max' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(
        '/v1/sites/sit_one/stations/sta_one/load-limit-settings',
        { method: 'station_max' },
      );
    });
  });

  it('never puts back the mode or a method another person changed while the page is open', async () => {
    apiMock.put.mockResolvedValue({});
    const stored = { ...STATION, balancingMode: 'evse' as const };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pane = (station: CircuitStationStatus): React.JSX.Element => (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <InfrastructureDetail
            siteId="sit_one"
            selection={{ kind: 'station', id: station.id }}
            hierarchy={hierarchyWithStation(station)}
            stations={[station]}
            transformers={[]}
            canWrite
            strategy="equal_share"
            onRefresh={() => undefined}
            onSelect={() => undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>
    );
    const view = render(pane(stored));
    const method = (): HTMLSelectElement =>
      within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    fireEvent.change(method(), { target: { value: 'evse_defaults_l0' } });
    // Read again with the same values: the pick stays.
    view.rerender(pane({ ...stored, allocatedLimitKw: 7 }));
    expect(method().value).toBe('evse_defaults_l0');
    // Another person switched the station to Station balancing: the pick no longer counts.
    view.rerender(pane({ ...stored, balancingMode: 'station' }));
    expect(method().value).toBe('station_max');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(
        '/v1/sites/sit_one/stations/sta_one/load-limit-settings',
        {},
      );
    });
  });

  it('keeps a minimum power that is being typed when another person changes it', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pane = (station: CircuitStationStatus): React.JSX.Element => (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <InfrastructureDetail
            siteId="sit_one"
            selection={{ kind: 'station', id: station.id }}
            hierarchy={hierarchyWithStation(station)}
            stations={[station]}
            transformers={[]}
            canWrite
            strategy="equal_share"
            onRefresh={() => undefined}
            onSelect={() => undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>
    );
    const stored = { ...STATION, minPowerApplies: true, loadMinPowerKw: 10 };
    const view = render(pane(stored));
    const field = (): HTMLInputElement => screen.getByLabelText(/minPowerFor/);
    view.rerender(pane({ ...stored, loadMinPowerKw: 12 }));
    expect(field().value).toBe('12');
    fireEvent.change(field(), { target: { value: '30' } });
    view.rerender(pane({ ...stored, loadMinPowerKw: 15 }));
    expect(field().value).toBe('30');
  });

  it('says a change is refused while charging and shows the refusal', async () => {
    const { ApiError } = await import('@/lib/api');
    apiMock.put.mockRejectedValue(
      new ApiError(409, { error: 'active session', code: 'STATION_HAS_ACTIVE_SESSION' }),
    );
    renderTable({ ...STATION, hasActiveSession: true, balancingMode: 'evse' }, true);
    const cell = screen.getByTestId('circuit-station-limit-method');
    fireEvent.change(within(cell).getByRole('combobox'), {
      target: { value: 'evse_defaults_l1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(await screen.findByText(/STATION_HAS_ACTIVE_SESSION|active session/)).toBeDefined();
  });

  it('marks the method the check passed on its option, whatever is selected', () => {
    renderTable(
      {
        ...STATION,
        balancingMode: 'evse',
        loadLimitMethod: 'evse_defaults_l1',
        limitCheckPassedMethod: 'evse_defaults_l1',
      },
      true,
    );
    const select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    const l1 = Array.from((select as HTMLSelectElement).options).find(
      (o) => o.value === 'evse_defaults_l1',
    );
    expect(l1?.textContent).toBe(
      'loadManagement.limitMethodConfirmed:{"method":"loadManagement.limitMethodTxDefault:{\\"level\\":1}"}',
    );
    expect(screen.queryByTestId('circuit-station-limit-check')).toBeNull();
    fireEvent.change(select, { target: { value: 'evse_defaults_l0' } });
    const afterPick = Array.from((select as HTMLSelectElement).options).find(
      (o) => o.value === 'evse_defaults_l1',
    );
    expect(afterPick?.textContent).toBe(
      'loadManagement.limitMethodConfirmed:{"method":"loadManagement.limitMethodTxDefault:{\\"level\\":1}"}',
    );
    cleanup();
    renderTable({ ...STATION, balancingMode: 'evse' }, true);
    expect(screen.queryByTestId('circuit-station-limit-check')).toBeNull();
  });

  it('marks the Whole-Station Limit option when the check passed it', () => {
    renderTable({ ...STATION, limitCheckPassedMethod: 'station_max' }, true);
    const select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    const pick = Array.from((select as HTMLSelectElement).options).find(
      (o) => o.value === 'station_max',
    );
    expect(pick?.textContent).toBe(
      'loadManagement.limitMethodConfirmed:{"method":"ChargingStationMaxProfile"}',
    );
  });

  it('names the methods by the OCPP profiles they send, by protocol and balancing', () => {
    renderTable({ ...STATION, balancingMode: 'evse' }, true);
    let select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect(optionsOf(select).map((o) => o.textContent)).toEqual([
      'loadManagement.limitMethodPerEvse:{"profile":"ChargingStationMaxProfile"}',
      'loadManagement.limitMethodTxDefault:{"level":1}',
      'loadManagement.limitMethodTxDefault:{"level":0}',
    ]);
    // The schedule kind is helper text under the select, named by aria-describedby.
    const hintId = select.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(hintId)?.textContent).toBe(
      'loadManagement.limitMethodStationPerEvseHint',
    );
    fireEvent.change(select, { target: { value: 'evse_defaults_l0' } });
    expect(document.getElementById(hintId)?.textContent).toBe(
      'loadManagement.limitMethodRelativeHint',
    );
    cleanup();
    // An unknown protocol reads the 2.x name, not the 1.6 one.
    renderTable({ ...STATION, ocppProtocol: null }, true);
    select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect(optionsOf(select).map((o) => o.textContent)).toEqual(['ChargingStationMaxProfile']);
    cleanup();
    renderTable({ ...STATION, ocppProtocol: 'ocpp1.6' }, true);
    select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect(optionsOf(select).map((o) => o.textContent)).toEqual(['ChargePointMaxProfile']);
    // A pending switch to per-EVSE balancing renames the whole-station option at once.
    fireEvent.change(
      screen.getByLabelText('loadManagement.balancingModeFor:{"stationId":"CS-ONE"}'),
      { target: { value: 'evse' } },
    );
    expect(optionsOf(select)[0]?.textContent).toBe(
      'loadManagement.limitMethodPerEvse:{"profile":"ChargePointMaxProfile"}',
    );
  });

  it('shows every check status of the method as a badge', () => {
    for (const status of [
      'confirmed',
      'not_confirmed',
      'not_checked',
      'out_of_date',
      'failed',
    ] as const) {
      renderTable({ ...STATION, limitCheckStatus: status }, true);
      const badge = screen.getByTestId('circuit-station-limit-check');
      expect(badge.textContent).toBe(`limitCheck.methodStatuses.${status}`);
      // D1: confirmed is the only success tone, failed the only destructive one; a station
      // never checked warns like one not confirmed.
      const tone =
        status === 'confirmed'
          ? 'bg-success'
          : status === 'failed'
            ? 'bg-destructive'
            : 'bg-warning';
      expect(badge.className).toContain(tone);
      cleanup();
    }
  });

  it('shows the Whole-Station Limit on station balancing, not the stored method', () => {
    renderTable({ ...STATION, loadLimitMethod: 'evse_defaults_l1' }, true);
    const select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('station_max');
  });

  it('offers only the two EVSE Default Limits levels on per-EVSE balancing to a station with unit box budgets', () => {
    const box = { ...STATION, unitBoxBudgets: true, balancingMode: 'evse' as const };
    renderTable({ ...box, loadLimitMethod: 'evse_defaults_l1' }, true);
    let select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('evse_defaults_l1');
    // A box station balanced per EVSE takes EVSE Default Limits only (evseDefaultsOnly).
    expect(optionsOf(select).map((o) => o.value)).toEqual(['evse_defaults_l1', 'evse_defaults_l0']);
    const balancing = screen.getByTestId('circuit-station-balancing');
    expect(within(balancing).queryByTestId('circuit-station-balancing-locked')).toBeNull();
    expect(within(balancing).getByRole('combobox')).toBeDefined();
    cleanup();
    // No pick: EVSE Default Limits level 1 is the box station's default.
    renderTable(box, true);
    select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('evse_defaults_l1');
    cleanup();
    renderTable({ ...box, balancingMode: 'station', loadLimitMethod: 'evse_defaults_l1' }, true);
    select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('station_max');
    expect(optionsOf(select).map((o) => o.value)).toEqual(['station_max']);
  });

  it('shows the Whole-Station Limit read only on station balancing without loadManagement:write', () => {
    renderTable({ ...STATION, loadLimitMethod: 'evse_defaults_l1' }, false);
    const cell = screen.getByTestId('circuit-station-limit-method');
    expect(within(cell).queryByRole('combobox')).toBeNull();
    expect(within(cell).getByText('ChargingStationMaxProfile')).toBeDefined();
  });

  it('opens the Charging Limit Check of the row: Run Check with write, View Check without', async () => {
    apiMock.get.mockResolvedValue({ data: [], total: 0 });
    renderTable({ ...STATION, limitCheckStatus: 'out_of_date' }, false);
    expect(screen.getByTestId('circuit-station-limit-check').textContent).toBe(
      'limitCheck.methodStatuses.out_of_date',
    );
    const view = screen.getByTestId('circuit-station-run-limit-check');
    expect(view.textContent).toBe('loadManagement.viewCheck');
    fireEvent.click(view);
    expect(await screen.findByTestId('limit-check-dialog')).toBeDefined();
    cleanup();
    renderTable({ ...STATION, limitCheckStatus: 'confirmed' }, true);
    expect(screen.getByTestId('circuit-station-run-limit-check').textContent).toBe(
      'loadManagement.runCheck',
    );
  });

  it('keeps the balancing select for every method', () => {
    for (const method of ['evse_defaults_l1', 'evse_defaults_l0', 'station_max'] as const) {
      renderTable({ ...STATION, balancingMode: 'station', loadLimitMethod: method }, true);
      const cell = screen.getByTestId('circuit-station-balancing');
      expect(within(cell).queryByTestId('circuit-station-balancing-locked')).toBeNull();
      expect(within(cell).getByRole('combobox')).toBeDefined();
      cleanup();
    }
  });
});
