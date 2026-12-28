// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A list that could not be read says so with Retry, never that there is nothing.

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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
  api: { get: () => Promise.reject(new Error('down')) },
}));

import {
  DepotSystemFields,
  emptyDepotSystemForm,
} from '@/components/depot-systems/DepotSystemFields';
import { ConfigTemplates } from '../ConfigTemplates';
import { FirmwareCampaigns } from '../FirmwareCampaigns';
import { SmartChargingTemplates } from '../SmartChargingTemplates';

afterEach(cleanup);

it.each([
  ['configuration templates', <ConfigTemplates key="c" />],
  ['firmware campaigns', <FirmwareCampaigns key="f" />],
  ['smart charging templates', <SmartChargingTemplates key="s" />],
  [
    'depots of a bus depot system',
    <DepotSystemFields
      key="d"
      idPrefix="d"
      values={emptyDepotSystemForm()}
      onChange={() => undefined}
      errors={{}}
      creating
    />,
  ],
])('offers Retry: %s', async (_name, list) => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>{list}</MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole('button', { name: 'common.retry' })).toBeTruthy();
  expect(screen.queryByTestId('empty-state')).toBeNull();
});
