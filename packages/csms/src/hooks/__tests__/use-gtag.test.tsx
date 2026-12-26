// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('@/lib/api', () => ({ api: { get: () => new Promise(() => undefined) } }));
const { showAnalyticsPage } = vi.hoisted(() => ({ showAnalyticsPage: vi.fn() }));
vi.mock('@evtivity/lib/google-analytics', async (original) => ({
  ...(await original<object>()),
  showAnalyticsPage,
}));

import { useGtag } from '../use-gtag';

function Loader(): null {
  useGtag();
  return null;
}

afterEach(cleanup);

it.each([
  ['/drivers/drv_123?search=Jane', '/drivers/:id'],
  ['/reset-password?token=SECRET', null],
  ['/set-password?token=SECRET', null],
])('reports %s to Google Analytics as %s', (path, page) => {
  const client = new QueryClient();
  client.setQueryData(['branding'], { gtagCsms: 'G-TEST1234' });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Loader />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(showAnalyticsPage).toHaveBeenLastCalledWith('G-TEST1234', page);
});
