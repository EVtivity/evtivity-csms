// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options?.['timezone'] == null ? key : `${key} ${options['timezone'] as string}`,
  }),
}));

const { patchMock, zone } = vi.hoisted(() => ({ patchMock: vi.fn(), zone: { value: 'UTC' } }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: () => new Promise(() => {}), patch: patchMock, post: vi.fn(), delete: vi.fn() },
}));
vi.mock('@/lib/timezone', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/timezone')>()),
  useUserTimezone: () => zone.value,
}));
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: unknown) => unknown) =>
    select({ user: { timezone: zone.value }, permissions: ['reservations:write'] }),
  useHasPermission: () => true,
  useHasAllSiteAccess: () => true,
}));

import { ReservationDetailsTab } from '../reservation/ReservationDetailsTab';

type Reservation = React.ComponentProps<typeof ReservationDetailsTab>['reservation'];

const RESERVATION = {
  id: 'rsv_1',
  reservationId: 42,
  stationId: 'sta_1',
  stationOcppId: 'CS-1',
  evseId: 'evs_1',
  evseOcppId: 2,
  driverId: null,
  status: 'scheduled',
  startsAt: '2026-07-01T12:00:42.000Z',
  expiresAt: '2026-07-01T13:30:42.000Z',
  createdAt: '2026-06-30T09:00:00.000Z',
  updatedAt: '2026-06-30T09:00:00.000Z',
  cancellationFee: null,
  cancellationFeeCents: 0,
} as unknown as Reservation;

function edit(over: Partial<Reservation> = {}): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ReservationDetailsTab reservation={{ ...RESERVATION, ...over }} timezone={zone.value} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
}

/** The day and the time shown by one date-time field. */
function shown(label: string): string {
  const parts = screen.getAllByLabelText(new RegExp(`^${label}`));
  return parts.map((el) => (el as HTMLInputElement).value).join(' ');
}

function setDay(label: string, day: string): void {
  const input = screen.getByRole('textbox', { name: label });
  fireEvent.change(input, { target: { value: day } });
  fireEvent.blur(input);
}

async function save(): Promise<Record<string, unknown>> {
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
  await waitFor(() => {
    expect(patchMock).toHaveBeenCalledTimes(1);
  });
  return patchMock.mock.calls[0]?.[1] as Record<string, unknown>;
}

afterEach(() => {
  cleanup();
  patchMock.mockReset().mockResolvedValue({});
  vi.unstubAllEnvs();
});
patchMock.mockResolvedValue({});

const BROWSERS = ['America/Los_Angeles', 'UTC', 'Asia/Tokyo'];
const USERS = [
  ['America/New_York', '2026-07-01', '08'],
  ['Europe/Berlin', '2026-07-01', '14'],
  ['Pacific/Auckland', '2026-07-02', '00'],
] as const;

describe.each(BROWSERS)('ReservationDetailsTab times, browser in %s', (browser) => {
  it.each(USERS)('shows and saves the times of a user in %s', async (user, day, hour) => {
    vi.stubEnv('TZ', browser);
    zone.value = user;
    edit();
    expect(shown('reservations.startsAt')).toContain(day);
    expect(shown('reservations.startsAt')).toContain(hour);
    // An untouched form sends no time and keeps the connector, though the options still load.
    expect(await save()).toEqual({});
  });

  it('moves only the end when only the end changes, over a daylight saving change', async () => {
    vi.stubEnv('TZ', browser);
    zone.value = 'Europe/Berlin';
    edit({ startsAt: '2026-10-24T12:00:00.000Z', expiresAt: '2026-10-24T13:00:00.000Z' });
    setDay('reservations.expiresAtLabel', '2026-10-26');
    // 15:00 in Berlin is 13:00Z in summer time and 14:00Z after the change.
    expect(await save()).toEqual({ expiresAt: '2026-10-26T14:00:00.000Z' });
  });

  it('sends a changed start of a scheduled reservation', async () => {
    vi.stubEnv('TZ', browser);
    zone.value = 'America/New_York';
    edit({ expiresAt: '2026-07-03T13:00:00.000Z' });
    setDay('reservations.startsAt', '2026-07-02');
    expect(await save()).toEqual({ startsAt: '2026-07-02T12:00:00.000Z' });
  });
});

describe('ReservationDetailsTab start of a held reservation', () => {
  it('shows the start as text with the reason once the station holds it', async () => {
    zone.value = 'UTC';
    edit({ status: 'active' });
    expect(screen.getByText('reservations.startFixedHint')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'reservations.startsAt' })).toBeNull();
    setDay('reservations.expiresAtLabel', '2026-07-02');
    expect(await save()).toEqual({ expiresAt: '2026-07-02T13:30:00.000Z' });
  });
});

describe('time zone hint of a date-time window', () => {
  it('names the zone only when the browser clock differs from it', () => {
    vi.stubEnv('TZ', 'Asia/Tokyo');
    zone.value = 'Europe/Berlin';
    edit();
    expect(screen.getAllByText('common.timesInZone Europe/Berlin')).toHaveLength(1);
    cleanup();
    vi.stubEnv('TZ', 'Europe/Vienna');
    edit();
    expect(screen.queryByText(/common\.timesInZone/)).toBeNull();
  });
});
