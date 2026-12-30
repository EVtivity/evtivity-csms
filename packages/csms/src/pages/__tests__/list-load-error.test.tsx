// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A list that cannot be loaded says so and offers Retry; it never looks empty.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, toastMock } = vi.hoisted(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return { getMock: vi.fn<(url: string) => Promise<unknown>>(), toastMock: vi.fn() };
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock },
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { permissionCatalog } from '@evtivity/lib/permissions';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Drivers } from '../Drivers';
import { Fleets } from '../Fleets';
import { Reservations } from '../Reservations';
import { Sites } from '../Sites';
import { Stations } from '../Stations';
import { CsrRequestsTab } from '@/components/certificates/CsrRequestsTab';
import { StationCertificatesTab } from '@/components/certificates/StationCertificatesTab';
import { EmailLogTab } from '@/components/notifications/EmailLogTab';
import { MessageLogTab } from '@/components/notifications/MessageLogTab';
import { PushLogTab } from '@/components/notifications/PushLogTab';
import { GeneratedReportsTab } from '@/components/reports/GeneratedReportsTab';
import { Tabs } from '@/components/ui/tabs';
import { AccessLogs } from '../AccessLogs';
import { SupportCases } from '../SupportCases';

const SOURCES = import.meta.glob<string>(['/src/**/*.tsx', '!/src/**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const inTab = (tab: string, content: React.ReactNode) => (): React.JSX.Element => (
  <Tabs value={tab} onValueChange={() => undefined}>
    {content}
  </Tabs>
);

useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

function show(Page: () => React.JSX.Element): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <Page />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a list that does not load', () => {
  it.each([
    ['/v1/sites?', Sites],
    ['/v1/stations?', Stations],
    ['/v1/drivers?', Drivers],
    ['/v1/fleets?', Fleets],
    ['/v1/reservations?', Reservations],
    ['/v1/support-cases?', SupportCases],
    ['/v1/access-logs?', AccessLogs],
    ['/v1/pnc/csr-requests?', inTab('csr', <CsrRequestsTab />)],
    ['/v1/pnc/station-certificates?', inTab('station', <StationCertificatesTab />)],
    ['/v1/notifications?', inTab('email', <EmailLogTab />)],
    ['/v1/notifications?', inTab('push', <PushLogTab />)],
    ['/v1/notifications?', inTab('sms', <MessageLogTab channel="sms" />)],
    ['/v1/notifications?', inTab('webhook', <MessageLogTab channel="webhook" />)],
    ['/v1/reports?', inTab('reports', <GeneratedReportsTab />)],
  ])('%s shows the error, and Retry asks again', async (list, Page) => {
    // The pickers of the filters have a Retry of their own.
    getMock.mockImplementation((url: string) =>
      url.startsWith(list) ? Promise.reject(new ApiError(500, null)) : new Promise(() => undefined),
    );
    show(Page);
    // A filter above the list that did not load either has a Retry of its own.
    const retry = (await screen.findAllByRole('button', { name: 'common.retry' })).at(-1);
    if (retry == null) throw new Error('no Retry');
    const asked = (): number => getMock.mock.calls.filter(([url]) => url.startsWith(list)).length;
    const before = asked();
    fireEvent.click(retry);
    await waitFor(() => {
      expect(asked()).toBe(before + 1);
    });
  });
});

describe('every paginated list', () => {
  it('takes the load error of its query', () => {
    const lists = Object.entries(SOURCES).flatMap(([file, source]) =>
      [...source.matchAll(/(?:const (\{[^;]*?\}|\w+)|return) = usePaginatedQuery</g)].map((m) => ({
        file,
        taken: m[1] ?? '',
        source,
      })),
    );
    expect(lists.length).toBeGreaterThan(40);
    const silent = lists.filter(({ taken, source }) =>
      taken.startsWith('{') ? !/\bisError\b/.test(taken) : !source.includes(`${taken}.isError`),
    );
    expect(silent.map(({ file }) => file)).toEqual([]);
  });
});

describe('the site template', () => {
  it('shows a refusal as a message and saves no file', async () => {
    getMock.mockResolvedValue({ data: [], total: 0, locations: [] });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('{"code":"FORBIDDEN"}', { status: 403 }))),
    );
    const createObjectURL = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL }));
    show(Sites);
    fireEvent.click(screen.getByRole('button', { name: 'sites.downloadTemplate' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    });
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
