// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

describe('CircuitStationTable balancing mode', () => {
  it('saves the per-EVSE mode through the combined settings route', async () => {
    apiMock.put.mockResolvedValue({});
    renderTable(STATION, true);
    const select = screen.getByLabelText<HTMLSelectElement>(
      'loadManagement.balancingModeFor:{"stationId":"CS-ONE"}',
    );
    expect(select.value).toBe('station');
    fireEvent.change(select, { target: { value: 'evse' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(
        '/v1/sites/sit_one/stations/sta_one/load-limit-settings',
        { mode: 'evse' },
      );
    });
    expect(apiMock.patch).not.toHaveBeenCalled();
  });

  it('shows the mode as text without loadManagement:write', () => {
    renderTable({ ...STATION, balancingMode: 'evse' }, false);
    const cell = screen.getByTestId('circuit-station-balancing');
    expect(within(cell).queryByRole('combobox')).toBeNull();
    expect(cell.textContent).toContain('loadManagement.balancingModeEvse');
  });

  it('treats a station without a stored mode as station balancing', () => {
    const withoutMode: CircuitStationStatus = { ...STATION };
    delete withoutMode.balancingMode;
    renderTable(withoutMode, true);
    const select = screen.getByLabelText<HTMLSelectElement>(
      'loadManagement.balancingModeFor:{"stationId":"CS-ONE"}',
    );
    expect(select.value).toBe('station');
  });

  it('shows the balancing and limit method form on the station pane of a station with units', () => {
    renderTable({ ...STATION, usesUnits: true }, true);
    expect(screen.getByTestId('circuit-station-balancing')).toBeDefined();
    expect(screen.getByTestId('circuit-station-limit-method')).toBeDefined();
    expect(screen.getByRole('button', { name: 'common.save' })).toBeDefined();
  });

  it('puts Balancing and Limit Method side by side, top aligned, with the buttons below', () => {
    renderTable({ ...STATION, loadMinPowerKw: 50, minPowerApplies: true }, true);
    const row = screen.getByTestId('balancing-method-row');
    expect(row.className).toContain('grid-cols-1');
    expect(row.className).toContain('sm:grid-cols-2');
    expect(row.className).toContain('items-start');
    expect(Array.from(row.children).map((c) => c.getAttribute('data-testid'))).toEqual([
      'circuit-station-balancing',
      'circuit-station-limit-method',
    ]);
    const save = screen.getByRole('button', { name: 'common.save' });
    expect(row.contains(save)).toBe(false);
    expect(row.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.contains(screen.getByTestId('min-power-field'))).toBe(false);
  });

  it('always shows Save for a writer and never for a viewer', () => {
    renderTable(STATION, true);
    expect(screen.getByRole('button', { name: 'common.save' })).toBeDefined();
    cleanup();
    renderTable(STATION, false);
    expect(screen.queryByRole('button', { name: 'common.save' })).toBeNull();
  });

  it('switching to station balancing clears a pending method and saves no method', async () => {
    apiMock.put.mockResolvedValue({});
    renderTable({ ...STATION, balancingMode: 'evse', loadLimitMethod: 'evse_defaults_l1' }, true);
    const method = within(screen.getByTestId('circuit-station-limit-method')).getByRole('combobox');
    fireEvent.change(method, { target: { value: 'evse_defaults_l0' } });
    expect((method as HTMLSelectElement).value).toBe('evse_defaults_l0');
    fireEvent.change(
      screen.getByLabelText('loadManagement.balancingModeFor:{"stationId":"CS-ONE"}'),
      { target: { value: 'station' } },
    );
    expect((method as HTMLSelectElement).value).toBe('station_max');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledTimes(1);
    });
    expect(apiMock.put).toHaveBeenCalledWith(
      '/v1/sites/sit_one/stations/sta_one/load-limit-settings',
      { mode: 'station' },
    );
  });

  it('shows the error of a refused save and sends no second request', async () => {
    apiMock.put.mockRejectedValue(new Error('Station has an active session'));
    renderTable({ ...STATION, loadLimitMethod: null }, true);
    fireEvent.change(
      screen.getByLabelText('loadManagement.balancingModeFor:{"stationId":"CS-ONE"}'),
      { target: { value: 'evse' } },
    );
    fireEvent.change(
      screen.getByLabelText('loadManagement.limitMethodFor:{"stationId":"CS-ONE"}'),
      { target: { value: 'evse_defaults_l1' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(await screen.findByText('Station has an active session')).toBeTruthy();
    expect(apiMock.put).toHaveBeenCalledTimes(1);
    expect(apiMock.put).toHaveBeenCalledWith(
      '/v1/sites/sit_one/stations/sta_one/load-limit-settings',
      { mode: 'evse', method: 'evse_defaults_l1' },
    );
    expect(apiMock.patch).not.toHaveBeenCalled();
  });

  it('offers a box station balanced per EVSE the EVSE Default Limits only', async () => {
    apiMock.put.mockResolvedValue({});
    renderTable({ ...STATION, unitBoxBudgets: true, loadLimitMethod: null }, true);
    fireEvent.change(
      screen.getByLabelText('loadManagement.balancingModeFor:{"stationId":"CS-ONE"}'),
      { target: { value: 'evse' } },
    );
    const method = screen.getByLabelText<HTMLSelectElement>(
      'loadManagement.limitMethodFor:{"stationId":"CS-ONE"}',
    );
    expect(Array.from(method.options).map((o) => o.value)).toEqual([
      'evse_defaults_l1',
      'evse_defaults_l0',
    ]);
    expect(method.value).toBe('evse_defaults_l1');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(
        '/v1/sites/sit_one/stations/sta_one/load-limit-settings',
        { mode: 'evse', method: 'evse_defaults_l1' },
      );
    });
  });
});
