// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock } = vi.hoisted(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return { getMock: vi.fn() };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock },
}));

import { ApiError } from '@/lib/api';
import { DriverDetail } from '../DriverDetail';
import appSource from '@/App.tsx?raw';

afterEach(cleanup);

function show(status: number): void {
  getMock.mockRejectedValue(new ApiError(status, null));
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/drivers/drv_1']}>
        <Routes>
          <Route path="/drivers/:id" element={<DriverDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('a driver page that does not load', () => {
  it('says "not found" only when the driver is not there', async () => {
    show(404);
    expect(await screen.findByText('drivers.driverNotFound')).toBeTruthy();
    cleanup();
    show(500);
    expect(await screen.findByRole('button', { name: /retry|tryAgain/i })).toBeTruthy();
    expect(screen.queryByText('drivers.driverNotFound')).toBeNull();
  });
});

describe('the create pages a link never offers to a reader', () => {
  it.each([
    ['sites/new', 'sites:write'],
    ['drivers/:id/vehicles/new', 'drivers:write'],
  ])('%s needs %s', (path, permission) => {
    const at = appSource.indexOf(`path="${path}"`);
    expect(appSource.slice(at, at + 160)).toContain(`requiredPermission="${permission}"`);
  });
});
