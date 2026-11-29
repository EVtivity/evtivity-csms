// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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

describe('CircuitStationTable balancing mode', () => {
  it('saves the per-EVSE mode through the balancing mode route', async () => {
    apiMock.patch.mockResolvedValue({});
    renderTable(STATION, true);
    const select = screen.getByLabelText<HTMLSelectElement>(
      'loadManagement.balancingModeFor:{"stationId":"CS-ONE"}',
    );
    expect(select.value).toBe('station');
    fireEvent.change(select, { target: { value: 'evse' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(
        '/v1/sites/sit_one/stations/sta_one/load-balancing-mode',
        { mode: 'evse' },
      );
    });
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

  it('warns when the station refused per-EVSE limits', () => {
    renderTable(
      { ...STATION, balancingMode: 'evse', evseLimitsRefusedAt: '2026-11-24T10:00:00Z' },
      true,
    );
    const badge = screen.getByTestId('circuit-station-evse-refused');
    expect(badge.textContent).toBe('loadManagement.evseLimitsRefused');
    expect(badge.getAttribute('title')).toBe('loadManagement.evseLimitsRefusedNote');
  });

  it('shows the balancing and limit method form on the station pane of a station with units', () => {
    renderTable({ ...STATION, usesUnits: true }, true);
    expect(screen.getByTestId('circuit-station-balancing')).toBeDefined();
    expect(screen.getByTestId('circuit-station-limit-method')).toBeDefined();
    expect(screen.getByRole('button', { name: 'common.save' })).toBeDefined();
  });

  it('shows no refusal badge for a station that takes per-EVSE limits', () => {
    renderTable({ ...STATION, balancingMode: 'evse' }, true);
    expect(screen.queryByTestId('circuit-station-evse-refused')).toBeNull();
  });

  it('always shows Save for a writer and never for a viewer', () => {
    apiMock.patch.mockResolvedValue({});
    renderTable(STATION, true);
    expect(screen.getByRole('button', { name: 'common.save' })).toBeDefined();
    cleanup();
    renderTable(STATION, false);
    expect(screen.queryByRole('button', { name: 'common.save' })).toBeNull();
  });

  it('switching to station balancing clears a pending method and saves the mode only', async () => {
    apiMock.patch.mockResolvedValue({});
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
      expect(apiMock.patch).toHaveBeenCalledTimes(2);
      expect(apiMock.patch).toHaveBeenNthCalledWith(
        1,
        '/v1/sites/sit_one/stations/sta_one/load-balancing-mode',
        { mode: 'station' },
      );
      expect(apiMock.patch).toHaveBeenNthCalledWith(
        2,
        '/v1/sites/sit_one/stations/sta_one/load-limit-method',
        { method: null },
      );
    });
  });

  it('shows the save error of a refused mode change', async () => {
    apiMock.patch.mockRejectedValue(new Error('Station not found'));
    renderTable(STATION, true);
    fireEvent.change(
      screen.getByLabelText('loadManagement.balancingModeFor:{"stationId":"CS-ONE"}'),
      { target: { value: 'evse' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(await screen.findByText('Station not found')).toBeTruthy();
  });
});
