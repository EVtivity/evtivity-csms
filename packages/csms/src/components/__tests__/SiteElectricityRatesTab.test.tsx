// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: () => Promise.resolve({ data: [], total: 0 }), post: vi.fn(), patch: vi.fn() },
}));

import { signInReadEverything, signOutTestViewer } from '@/__tests__/helpers/auth-state';
import { useAuth } from '@/lib/auth';
import { SiteElectricityRatesTab } from '../SiteElectricityRatesTab';

afterEach(() => {
  cleanup();
  signOutTestViewer();
});

it('says which days are on, and that a rate for days needs one', async () => {
  signInReadEverything();
  useAuth.setState({ permissions: ['sites:read', 'sites:write'] });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <SiteElectricityRatesTab siteId="sit_1" siteName="Depot" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'sites.addElectricityRate' }));
  fireEvent.change(document.getElementById('rate-type') as HTMLElement, {
    target: { value: 'timeDays' },
  });
  // Monday to Friday are on to start with.
  const on = () => screen.queryAllByRole('button', { pressed: true });
  expect(on()).toHaveLength(5);
  expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(2);
  for (const day of on()) fireEvent.click(day);
  expect(on()).toHaveLength(0);
  fireEvent.submit(document.querySelector('form') as HTMLFormElement);
  expect(await screen.findByText('validation.dayRequired')).toBeTruthy();
});
