// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock },
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: () => true,
  useAuth: (select: (s: unknown) => unknown) =>
    select({ user: { timezone: 'UTC' }, permissions: ['reservations:read'] }),
}));
vi.mock('@/hooks/use-entity-neighbors', () => ({
  useEntityNeighbors: () => ({ prevId: null, nextId: null }),
}));

import { ApiError } from '@/lib/api';
import { ReservationDetail } from '../ReservationDetail';

function open(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/reservations/rsv_1']}>
        <Routes>
          <Route path="/reservations/:id" element={<ReservationDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

describe('ReservationDetail that cannot be loaded', () => {
  it('says that a request failed and offers Retry', async () => {
    getMock.mockRejectedValue(new ApiError(500, { code: 'INTERNAL_ERROR' }));
    open();
    const retry = await screen.findByText('common.retry');
    const before = getMock.mock.calls.length;
    fireEvent.click(retry);
    await waitFor(() => {
      expect(getMock.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it('says not found, without Retry, only for a reservation that does not exist', async () => {
    getMock.mockRejectedValue(new ApiError(404, { code: 'RESERVATION_NOT_FOUND' }));
    open();
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(screen.queryByText('common.retry')).toBeNull();
  });
});
