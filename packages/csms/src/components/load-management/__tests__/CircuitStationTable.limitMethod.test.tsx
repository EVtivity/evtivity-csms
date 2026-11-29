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

  it('shows a station without a pick as the Whole-Station Limit default and saves the chosen one', async () => {
    apiMock.patch.mockResolvedValue({});
    renderTable(STATION, true);
    const cell = screen.getByTestId('circuit-station-limit-method');
    const select = within(cell).getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('');
    expect(optionsOf(select)).toEqual([
      { value: '', label: 'loadManagement.limitMethods.none', disabled: false },
      {
        value: 'evse_defaults_l1',
        label: 'loadManagement.limitMethods.evse_defaults_l1',
        disabled: false,
      },
      {
        value: 'evse_defaults_l0',
        label: 'loadManagement.limitMethods.evse_defaults_l0',
        disabled: false,
      },
    ]);
    fireEvent.change(select, { target: { value: 'evse_defaults_l0' } });
    expect(apiMock.patch).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'loadManagement.limitMethodConfirm',
      }),
    );
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(
        '/v1/sites/sit_one/stations/sta_one/load-limit-method',
        { method: 'evse_defaults_l0' },
      );
    });
  });

  it('says a change is refused while charging and shows the refusal', async () => {
    const { ApiError } = await import('@/lib/api');
    apiMock.patch.mockRejectedValue(
      new ApiError(409, { error: 'active session', code: 'STATION_HAS_ACTIVE_SESSION' }),
    );
    renderTable({ ...STATION, hasActiveSession: true }, true);
    const cell = screen.getByTestId('circuit-station-limit-method');
    fireEvent.change(within(cell).getByRole('combobox'), {
      target: { value: 'evse_defaults_l1' },
    });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/loadManagement\.limitMethodConfirmDescription/)).toBeDefined();
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'loadManagement.limitMethodConfirm' }),
    );
    expect(await screen.findByText(/STATION_HAS_ACTIVE_SESSION|active session/)).toBeDefined();
  });

  it('offers no (none) choice once a method is picked', () => {
    renderTable({ ...STATION, loadLimitMethod: 'evse_defaults_l1' }, true);
    const select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect(optionsOf(select).map((o) => o.value)).toEqual([
      'station_max',
      'evse_defaults_l1',
      'evse_defaults_l0',
    ]);
  });

  it('offers only EVSE Default Limits to a station with unit box budgets balanced per EVSE', () => {
    const box = { ...STATION, unitBoxBudgets: true, balancingMode: 'evse' as const };
    renderTable({ ...box, loadLimitMethod: 'evse_defaults_l1' }, true);
    let select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect(optionsOf(select)).toEqual([
      {
        value: 'evse_defaults_l1',
        label: 'loadManagement.limitMethods.evse_defaults_l1_default',
        disabled: false,
      },
      {
        value: 'evse_defaults_l0',
        label: 'loadManagement.limitMethods.evse_defaults_l0',
        disabled: false,
      },
    ]);
    const balancing = screen.getByTestId('circuit-station-balancing');
    expect(within(balancing).queryByTestId('circuit-station-balancing-locked')).toBeNull();
    expect(within(balancing).getByRole('combobox')).toBeDefined();
    cleanup();
    renderTable(box, true);
    select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect(optionsOf(select)[0]).toEqual({
      value: '',
      label: 'loadManagement.limitMethods.none',
      disabled: true,
    });
    cleanup();
    renderTable({ ...box, balancingMode: 'station', loadLimitMethod: 'evse_defaults_l1' }, true);
    select = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    expect(optionsOf(select).map((o) => o.value)).toEqual([
      'station_max',
      'evse_defaults_l1',
      'evse_defaults_l0',
    ]);
  });

  it('shows the method read only without loadManagement:write', () => {
    renderTable({ ...STATION, loadLimitMethod: 'evse_defaults_l1' }, false);
    const cell = screen.getByTestId('circuit-station-limit-method');
    expect(within(cell).queryByRole('combobox')).toBeNull();
    expect(within(cell).getByText('loadManagement.limitMethods.evse_defaults_l1')).toBeDefined();
  });

  it('opens the Charging Limit Check of the row: Run Check with write, View Check without', async () => {
    apiMock.get.mockResolvedValue({ data: [], total: 0 });
    renderTable({ ...STATION, limitCheckStatus: 'out_of_date', limitRefusalBackoff: true }, false);
    expect(screen.getByTestId('circuit-station-limit-check').textContent).toBe(
      'limitCheck.methodStatuses.out_of_date',
    );
    expect(screen.getByTestId('circuit-station-refusal-backoff')).toBeDefined();
    const view = screen.getByTestId('circuit-station-run-limit-check');
    expect(view.textContent).toBe('loadManagement.viewCheck');
    fireEvent.click(view);
    expect(await screen.findByTestId('limit-check-dialog')).toBeDefined();
    cleanup();
    renderTable({ ...STATION, limitCheckStatus: 'confirmed' }, true);
    expect(screen.getByTestId('circuit-station-run-limit-check').textContent).toBe(
      'loadManagement.runCheck',
    );
    expect(screen.queryByTestId('circuit-station-refusal-backoff')).toBeNull();
  });

  it('locks the balancing mode while the method is an EVSE default method without unit box budgets', () => {
    for (const method of ['evse_defaults_l1', 'evse_defaults_l0'] as const) {
      renderTable({ ...STATION, balancingMode: 'station', loadLimitMethod: method }, true);
      const cell = screen.getByTestId('circuit-station-balancing');
      expect(within(cell).getByTestId('circuit-station-balancing-locked').textContent).toBe(
        'loadManagement.balancingModeSetByMethod',
      );
      expect(within(cell).queryByRole('combobox')).toBeNull();
      cleanup();
    }
    renderTable({ ...STATION, balancingMode: 'station', loadLimitMethod: 'station_max' }, true);
    const cell = screen.getByTestId('circuit-station-balancing');
    expect(within(cell).queryByTestId('circuit-station-balancing-locked')).toBeNull();
    expect(within(cell).getByRole('combobox')).toBeDefined();
  });
});
