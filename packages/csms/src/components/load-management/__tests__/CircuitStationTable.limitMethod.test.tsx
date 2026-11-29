// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
vi.mock('@/lib/auth', () => ({ useHasPermission: () => false }));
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
  evseLimitsRefusedAt: null,
};

function renderTable(station: CircuitStationStatus, canWrite: boolean): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <InfrastructureDetail
          siteId="sit_one"
          selection={{ kind: 'station', id: station.id }}
          hierarchy={[]}
          stations={[station]}
          transformers={[]}
          canWrite={canWrite}
          strategy="equal_share"
          onRefresh={() => undefined}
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
  function optionsOf(
    select: HTMLElement,
  ): Array<{ value: string; label: string; disabled: boolean }> {
    return Array.from((select as HTMLSelectElement).options).map((o) => ({
      value: o.value,
      label: o.textContent,
      disabled: o.disabled,
    }));
  }

  it('offers only the Whole-Station Limit on station balancing', () => {
    apiMock.patch.mockResolvedValue({});
    renderTable(STATION, true);
    const cell = screen.getByTestId('circuit-station-limit-method');
    const select = within(cell).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('station_max');
    expect(optionsOf(select).map((o) => o.value)).toEqual(['station_max']);
  });

  it('saves a chosen method on per-EVSE balancing', async () => {
    apiMock.patch.mockResolvedValue({});
    renderTable({ ...STATION, balancingMode: 'evse' }, true);
    const cell = screen.getByTestId('circuit-station-limit-method');
    const select = within(cell).getByRole('combobox');
    expect(optionsOf(select).map((o) => o.value)).toEqual([
      'station_max',
      'evse_defaults_l1',
      'evse_defaults_l0',
    ]);
    fireEvent.change(select, { target: { value: 'evse_defaults_l0' } });
    expect(apiMock.patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(
        '/v1/sites/sit_one/stations/sta_one/load-limit-method',
        { method: 'evse_defaults_l0' },
      );
    });
  });

  it('offers the Whole-Station Limit on per-EVSE balancing with a stored level method', async () => {
    apiMock.patch.mockResolvedValue({});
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
      expect(apiMock.patch).toHaveBeenCalledWith(
        '/v1/sites/sit_one/stations/sta_one/load-limit-method',
        { method: 'station_max' },
      );
    });
  });

  it('says a change is refused while charging and shows the refusal', async () => {
    const { ApiError } = await import('@/lib/api');
    apiMock.patch.mockRejectedValue(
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
      'loadManagement.limitMethodConfirmed:{"method":"loadManagement.limitMethods.evse_defaults_l1"}',
    );
    expect(screen.queryByTestId('circuit-station-limit-check')).toBeNull();
    fireEvent.change(select, { target: { value: 'evse_defaults_l0' } });
    const afterPick = Array.from((select as HTMLSelectElement).options).find(
      (o) => o.value === 'evse_defaults_l1',
    );
    expect(afterPick?.textContent).toBe(
      'loadManagement.limitMethodConfirmed:{"method":"loadManagement.limitMethods.evse_defaults_l1"}',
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
      'loadManagement.limitMethodConfirmed:{"method":"loadManagement.limitMethods.station_max"}',
    );
  });

  it('shows the Whole-Station Limit on station balancing, not the stored method', () => {
    renderTable({ ...STATION, loadLimitMethod: 'evse_defaults_l1' }, true);
    const select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('station_max');
  });

  it('offers the three methods on per-EVSE balancing to a station with unit box budgets', () => {
    const box = { ...STATION, unitBoxBudgets: true, balancingMode: 'evse' as const };
    renderTable({ ...box, loadLimitMethod: 'evse_defaults_l1' }, true);
    let select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('evse_defaults_l1');
    expect(optionsOf(select).map((o) => o.value)).toEqual([
      'station_max',
      'evse_defaults_l1',
      'evse_defaults_l0',
    ]);
    const balancing = screen.getByTestId('circuit-station-balancing');
    expect(within(balancing).queryByTestId('circuit-station-balancing-locked')).toBeNull();
    expect(within(balancing).getByRole('combobox')).toBeDefined();
    cleanup();
    renderTable(box, true);
    select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('station_max');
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
    expect(within(cell).getByText('loadManagement.limitMethods.station_max')).toBeDefined();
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
