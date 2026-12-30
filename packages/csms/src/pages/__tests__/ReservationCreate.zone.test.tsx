// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: { timezone?: string }) =>
      values?.timezone == null ? key : `${key} ${values.timezone}`,
  }),
}));
const { getMock, postMock } = vi.hoisted(() => ({ getMock: vi.fn(), postMock: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useAuth: (select: (s: Record<string, unknown>) => unknown) =>
      select({ user: { timezone: 'America/New_York' } }),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/station-combobox', () => ({
  StationCombobox: ({ onSelect }: { onSelect: (station: unknown) => void }) => (
    <button
      type="button"
      onClick={() => {
        onSelect({ id: 'sta_1', stationId: 'CS-1', siteTimezone: 'Europe/Berlin' });
      }}
    >
      pick station
    </button>
  ),
}));

import { ReservationCreate } from '../ReservationCreate';

let connectors: () => Promise<unknown>;
beforeEach(() => {
  connectors = () => Promise.resolve([]);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
  postMock.mockReset().mockResolvedValue({ id: 'rsv_1' });
  getMock
    .mockReset()
    .mockImplementation((url: string) =>
      url.endsWith('/connectors') ? connectors() : new Promise(() => {}),
    );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ReservationCreate />
      </MemoryRouter>
    </QueryClientProvider>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const pickStation = (): void => {
  fireEvent.click(screen.getByText('pick station'));
};
const hours = (): string[] =>
  screen.getAllByLabelText(/common\.hour/).map((el) => (el as HTMLSelectElement).value);
async function create(): Promise<Record<string, unknown>> {
  await screen.findByText('reservations.stationWithoutConnectors');
  fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
  await waitFor(() => {
    expect(postMock).toHaveBeenCalledTimes(1);
  });
  return postMock.mock.calls[0]?.[1] as Record<string, unknown>;
}

describe('ReservationCreate at a site in another time zone', () => {
  it('shows the default moment on the clock of the site and names its zone', async () => {
    expect(hours()).toEqual(['05', '06']);
    pickStation();
    expect(hours()).toEqual(['11', '12']);
    expect(screen.getByText('common.timesInZone Europe/Berlin')).toBeTruthy();
    expect(await create()).toMatchObject({
      startsAt: '2026-12-24T10:05:00.000Z',
      expiresAt: '2026-12-24T11:05:00.000Z',
    });
  });

  it('reads an entered time on the clock of the site', async () => {
    fireEvent.change(screen.getAllByLabelText(/common\.hour/)[1] as HTMLElement, {
      target: { value: '15' },
    });
    pickStation();
    expect(hours()).toEqual(['11', '15']);
    expect(await create()).toMatchObject({ expiresAt: '2026-12-24T14:05:00.000Z' });
  });
});

describe('ReservationCreate connectors', () => {
  it('never reserves the whole station because the connectors did not load', async () => {
    connectors = () => Promise.reject(new Error('boom'));
    pickStation();
    // The query of the page retries before it gives up; until then they are not loaded either.
    fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
    expect(await screen.findByText('reservations.connectorsNotLoaded')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });
});
