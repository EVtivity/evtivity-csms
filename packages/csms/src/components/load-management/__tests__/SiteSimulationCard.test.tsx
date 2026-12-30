// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, permissions } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), post: vi.fn() },
    permissions: new Set<string>(['stations:write', 'loadManagement:write', 'drivers:read']),
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/components/driver-combobox', () => ({
  DriverCombobox: ({
    id,
    value,
    onSelect,
  }: {
    id: string;
    value: { id: string; name: string } | null;
    onSelect: (d: { id: string; name: string } | null) => void;
  }) => (
    <button
      type="button"
      id={id}
      onClick={() => {
        onSelect({ id: 'drv_1', name: 'Ana Lee' });
      }}
    >
      {value?.name ?? 'pick'}
    </button>
  ),
}));
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: (perm: string) => permissions.has(perm) };
  return { ...actual, ...mocked, useAuth: mockUseAuth(mocked) };
});

import {
  SiteSimulationCard,
  carsError,
  carsInput,
  maxCars,
  type SiteSimulationState,
} from '../SiteSimulationCard';

const available: SiteSimulationState = {
  available: true,
  reason: null,
  simulatorStations: 2,
  onlineSimulatorStations: 2,
  evses: 4,
  run: null,
};

function renderCard(state: SiteSimulationState, driverCards = 3): void {
  apiMock.get.mockImplementation((url: string) =>
    Promise.resolve(url.includes('driverId=') ? { ...state, driverCards } : state),
  );
  apiMock.post.mockResolvedValue({});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SiteSimulationCard siteId="sit_a" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  permissions.clear();
  permissions.add('stations:write');
  permissions.add('loadManagement:write');
  permissions.add('drivers:read');
});

async function pickDriver(): Promise<void> {
  fireEvent.click(await screen.findByLabelText('loadManagement.simulation.driver'));
  await screen.findByText('Ana Lee');
  await screen.findByText(/loadManagement.simulation.carsHintDriver/);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('carsError', () => {
  it('takes a whole number from 1 to the EVSE count', () => {
    expect(carsError('1', 4)).toBeNull();
    expect(carsError('4', 4)).toBeNull();
    for (const bad of ['', '0', '5', '1.5', 'x']) expect(carsError(bad, 4)).not.toBeNull();
  });
});

describe('maxCars', () => {
  it('caps the cars at the EVSEs and, once known, the driver cards', () => {
    expect(maxCars(4, null)).toBe(4);
    expect(maxCars(4, 2)).toBe(2);
    expect(maxCars(2, 5)).toBe(2);
  });
});

describe('SiteSimulationCard', () => {
  it('shows nothing without the driver read permission', () => {
    permissions.delete('drivers:read');
    renderCard(available);
    expect(screen.queryByTestId('site-simulation')).toBeNull();
    expect(apiMock.get).not.toHaveBeenCalled();
  });

  it('names a site with real stations and one published to roaming partners', async () => {
    renderCard({ ...available, available: false, reason: 'real_stations' });
    await screen.findByText('loadManagement.simulation.reasonRealStations');
    cleanup();
    renderCard({ ...available, available: false, reason: 'roaming_published' });
    await screen.findByText('loadManagement.simulation.reasonRoamingPublished');
  });

  it('starts with the simulator test driver by default, and a picked driver replaces it', async () => {
    renderCard({ ...available, defaultDriver: { id: 'drv_sim', name: 'Simulator Test Driver' } });
    expect(await screen.findByText('Simulator Test Driver')).toBeTruthy();
    await vi.waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith('/v1/sites/sit_a/simulation?driverId=drv_sim');
    });
    await screen.findByText(/loadManagement.simulation.carsHintDriver/);
    fireEvent.click(screen.getByRole('button', { name: /loadManagement.simulation.start/ }));
    await vi.waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sites/sit_a/simulation', {
        driverId: 'drv_sim',
        cars: 1,
        runMinutes: 120,
      });
    });
    fireEvent.click(screen.getByLabelText('loadManagement.simulation.driver'));
    expect(await screen.findByText('Ana Lee')).toBeTruthy();
  });

  it('refuses a start without a driver', async () => {
    renderCard(available);
    fireEvent.click(await screen.findByRole('button', { name: /loadManagement.simulation.start/ }));
    expect(await screen.findByText('loadManagement.simulation.driverRequired')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('refuses a driver without an active RFID card', async () => {
    renderCard(available, 0);
    await pickDriver();
    await vi.waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith('/v1/sites/sit_a/simulation?driverId=drv_1');
    });
    fireEvent.click(screen.getByRole('button', { name: /loadManagement.simulation.start/ }));
    expect(await screen.findByText('loadManagement.simulation.noDriverCards')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it("caps the cars at the driver's cards", async () => {
    renderCard(available, 2);
    await pickDriver();
    const cars = await screen.findByLabelText('loadManagement.simulation.cars');
    await vi.waitFor(() => {
      expect(cars.getAttribute('max')).toBe('2');
    });
    fireEvent.change(cars, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /loadManagement.simulation.start/ }));
    expect(await screen.findByText(/loadManagement.simulation.carsRange/)).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('shows nothing without both permissions and reads nothing', () => {
    permissions.delete('loadManagement:write');
    renderCard(available);
    expect(screen.queryByTestId('site-simulation')).toBeNull();
    expect(apiMock.get).not.toHaveBeenCalled();
  });

  it('shows nothing on a site without simulator stations', async () => {
    renderCard({
      ...available,
      available: false,
      reason: 'no_simulator_stations',
      simulatorStations: 0,
    });
    await vi.waitFor(() => {
      expect(apiMock.get).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('site-simulation')).toBeNull();
  });

  it('names why no run can start and keeps Start disabled', async () => {
    for (const [reason, text] of [
      ['live_payments', 'loadManagement.simulation.reasonLivePayments'],
      ['simulator_offline', 'loadManagement.simulation.reasonOffline'],
    ] as const) {
      renderCard({ ...available, available: false, reason });
      await screen.findByText(text);
      const start = screen.getByRole('button', { name: /loadManagement.simulation.start/ });
      expect(start.hasAttribute('disabled')).toBe(true);
      cleanup();
    }
  });

  it('starts a run with the driver, car count and run length', async () => {
    renderCard(available);
    await pickDriver();
    const cars = await screen.findByLabelText('loadManagement.simulation.cars');
    fireEvent.change(cars, { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('loadManagement.simulation.runLength'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: /loadManagement.simulation.start/ }));
    await vi.waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sites/sit_a/simulation', {
        driverId: 'drv_1',
        cars: 3,
        runMinutes: 30,
      });
    });
  });

  it('never holds a negative, decimal or signed car count', async () => {
    expect(carsInput('-3')).toBe('3');
    expect(carsInput('2.5')).toBe('25');
    expect(carsInput('1e2')).toBe('12');
    renderCard(available);
    const cars = await screen.findByLabelText('loadManagement.simulation.cars');
    expect(cars.getAttribute('min')).toBe('1');
    expect(cars.getAttribute('step')).toBe('1');
    fireEvent.change(cars, { target: { value: '-2' } });
    expect((cars as HTMLInputElement).value).toBe('2');
  });

  it('refuses more cars than EVSEs without a request', async () => {
    renderCard(available, 10);
    await pickDriver();
    const cars = await screen.findByLabelText('loadManagement.simulation.cars');
    fireEvent.change(cars, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /loadManagement.simulation.start/ }));
    expect(await screen.findByText(/loadManagement.simulation.carsRange/)).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('stops a running run after the confirmation', async () => {
    renderCard({
      ...available,
      available: false,
      run: {
        id: 'ssr_1',
        status: 'running',
        cars: 2,
        startsAt: '2026-12-02T10:00:00.000Z',
        endsAt: '2026-12-02T12:00:00.000Z',
      },
    });
    const running = await screen.findByTestId('site-simulation-running');
    fireEvent.click(
      within(running).getByRole('button', { name: /loadManagement.simulation.stop/ }),
    );
    expect(apiMock.post).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /loadManagement.simulation.stop/ }));
    await vi.waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sites/sit_a/simulation/stop', {});
    });
  });
});
