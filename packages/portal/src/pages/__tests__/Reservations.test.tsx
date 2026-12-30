// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, waitFor, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, h } = vi.hoisted(() => ({
  getMock: vi.fn(),
  h: { features: undefined as { reservationEnabled: boolean } | undefined },
}));

vi.mock('@/lib/api', () => ({
  api: { get: getMock, delete: vi.fn() },
  ApiError: class ApiError extends Error {},
}));

vi.mock('@/hooks/use-portal-features', () => ({
  usePortalFeatures: () => ({ data: h.features }),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

import { Reservations } from '../Reservations';

afterEach(() => {
  cleanup();
  getMock.mockReset();
  h.features = undefined;
});

function reservation(id: string, status: string): Record<string, unknown> {
  return {
    id,
    reservationId: 1,
    stationOcppId: `CS-${id}`,
    status,
    startsAt: null,
    expiresAt: '2026-12-01T10:00:00Z',
    createdAt: '2026-11-30T10:00:00Z',
    cancellationFee: null,
  };
}

function mockApi(total: number): void {
  getMock.mockImplementation((path: string) => {
    const past = path.includes('period=past');
    const page2 = path.includes('page=2');
    const id = `${past ? 'past' : 'up'}${page2 ? '2' : '1'}`;
    return Promise.resolve({ data: [reservation(id, past ? 'expired' : 'active')], total });
  });
}

function renderPage(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Reservations />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function listCalls(): string[] {
  return getMock.mock.calls
    .map(([path]) => String(path))
    .filter((path) => path.startsWith('/v1/portal/reservations?'));
}

describe('Reservations', () => {
  it('asks the server for the upcoming reservations, page 1 of 10', async () => {
    mockApi(1);
    renderPage();
    expect(await screen.findByText('CS-up1')).toBeTruthy();
    expect(listCalls()[0]).toMatch(/period=upcoming/);
    expect(listCalls()[0]).toMatch(/[?&]page=1(&|$)/);
    expect(listCalls()[0]).toMatch(/[?&]limit=10(&|$)/);
    expect(screen.queryByText('common.next')).toBeNull();
  });

  it('keeps the list without a button for a new one while reservations are off', async () => {
    mockApi(1);
    renderPage();
    expect(await screen.findByText('CS-up1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'reservations.newReservation' })).toBeTruthy();
    expect(screen.queryByText('reservations.newTurnedOff')).toBeNull();
    cleanup();
    h.features = { reservationEnabled: false };
    renderPage();
    expect(await screen.findByText('CS-up1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'reservations.newReservation' })).toBeNull();
    expect(screen.getByText('reservations.newTurnedOff')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'reservations.cancel' })).toBeTruthy();
  });

  it('shows when a reservation without a start time began', async () => {
    mockApi(1);
    renderPage();
    expect((await screen.findByText(/reservations\.startsAt/)).textContent).toMatch(/Nov 30, 2026/);
  });

  it('Next asks for page 2', async () => {
    mockApi(15);
    renderPage();
    expect(await screen.findByText('CS-up1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /common\.next/ }));
    expect(await screen.findByText('CS-up2')).toBeTruthy();
    expect(listCalls().some((path) => /[?&]page=2(&|$)/.test(path))).toBe(true);
  });

  it('the Past tab asks for past reservations from page 1', async () => {
    mockApi(15);
    renderPage();
    expect(await screen.findByText('CS-up1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /common\.next/ }));
    expect(await screen.findByText('CS-up2')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'reservations.past' }));
    expect(await screen.findByText('CS-past1')).toBeTruthy();
    await waitFor(() => {
      expect(listCalls().at(-1)).toMatch(/period=past.*[?&]page=1(&|$)/);
    });
  });
});
