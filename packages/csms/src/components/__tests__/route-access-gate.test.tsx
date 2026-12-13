// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { FINANCE_DEFAULTS } from '@evtivity/lib/permissions';

const { getMock } = vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return { getMock: vi.fn() };
});

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock } };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));
vi.mock('@/hooks/use-event-stream', () => ({ useEventStream: () => undefined }));
vi.mock('@/components/ai/AiAssistantLauncher', () => ({ AiAssistantLauncher: () => null }));
vi.mock('@/components/layout/UserDropdown', () => ({ UserDropdown: () => null }));

import { Layout } from '../Layout';
import { useAuth } from '@/lib/auth';

function renderAt(path: string): void {
  getMock.mockImplementation((url: string) =>
    url === '/v1/portal/features' ? Promise.resolve({}) : new Promise(() => {}),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="stations/:id" element={<p>station page</p>} />
            <Route path="tokens/:id" element={<p>token page</p>} />
            <Route path="sessions/:id" element={<p>session page</p>} />
            <Route path="invoices/:id" element={<p>invoice page</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
  useAuth.setState({
    accessScope: 'sites',
    permissions: [],
    fleetIds: [],
    hasAllSiteAccess: false,
  });
});

describe('page guard', () => {
  it('shows a Finance Manager the no access state on an RFID card page, never the page', () => {
    useAuth.setState({ permissions: [...FINANCE_DEFAULTS], hasAllSiteAccess: true });
    renderAt('/tokens/tok_1');
    expect(screen.getByTestId('access-refused')).toBeTruthy();
    expect(screen.getByText('common.noAccess')).toBeTruthy();
    expect(screen.queryByText('token page')).toBeNull();
  });

  it('shows a Finance Manager the no access state on a station page, never the page (D28: search only)', () => {
    useAuth.setState({ permissions: [...FINANCE_DEFAULTS], hasAllSiteAccess: true });
    renderAt('/stations/sta_1');
    expect(screen.getByTestId('access-refused')).toBeTruthy();
    expect(screen.queryByText('station page')).toBeNull();
  });

  it('opens the pages the Finance Manager may read', () => {
    useAuth.setState({ permissions: [...FINANCE_DEFAULTS], hasAllSiteAccess: true });
    renderAt('/sessions/ses_1');
    expect(screen.getByText('session page')).toBeTruthy();
    expect(screen.queryByTestId('access-refused')).toBeNull();
  });

  it('names the missing all-site access on a company-wide page', () => {
    useAuth.setState({ permissions: ['invoices:read'], hasAllSiteAccess: false });
    renderAt('/invoices/inv_1');
    expect(screen.getByText('common.allSiteAccessRequired')).toBeTruthy();
    expect(screen.queryByText('invoice page')).toBeNull();
  });
});
