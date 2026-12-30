// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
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

const h = vi.hoisted(() => ({ reservationEnabled: true }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve(
        url === '/v1/portal/features'
          ? { reservationEnabled: h.reservationEnabled }
          : { data: [], total: 0 },
      ),
    ),
  },
}));

import { FleetReservationsTab } from '@/components/fleet/FleetReservationsTab';
import { ReservationCreate } from '../ReservationCreate';
import { Reservations } from '../Reservations';

function open(page: React.ReactNode): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.reservationEnabled = false;
});

afterEach(() => {
  cleanup();
});

describe('new reservations turned off', () => {
  it.each([
    ['the Reservations page', <Reservations key="list" />, 'reservations.create'],
    [
      'the fleet tab',
      <FleetReservationsTab key="fleet" fleetId="flt_1" />,
      'fleets.newBulkReservation',
    ],
    ['the create page', <ReservationCreate key="create" />, 'common.create'],
  ])('%s says so and offers no new one', async (_name, page, button) => {
    open(page);
    expect(await screen.findByText('reservations.newTurnedOff')).toBeTruthy();
    expect(screen.queryByRole('button', { name: button })).toBeNull();
  });

  it('shows the button and no note while they are on', async () => {
    h.reservationEnabled = true;
    open(<Reservations />);
    expect(await screen.findByRole('button', { name: 'reservations.create' })).toBeTruthy();
    expect(screen.queryByText('reservations.newTurnedOff')).toBeNull();
  });
});
