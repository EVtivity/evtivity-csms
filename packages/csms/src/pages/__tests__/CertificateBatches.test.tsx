// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';

const { apiMock, granted } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn() },
  granted: new Set<string>(),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values == null ? key : `${key} ${Object.values(values).join(' ')}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/write-access', () => ({
  useWriteAllowed: (access: string | string[]) => [access].flat().every((p) => granted.has(p)),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/navigation/route-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/navigation/route-access')>()),
  useCanOpenPath: () => () => true,
  useCanReadSource: () => true,
}));
vi.mock('@/components/site-combobox', () => ({
  SiteCombobox: ({ onChange }: { onChange: (id: string) => void }) => (
    <button
      type="button"
      onClick={() => {
        onChange('sit_2');
      }}
    >
      pick site
    </button>
  ),
}));
vi.stubGlobal('matchMedia', () => ({
  matches: true,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
}));

import { CertificateBatchCreate } from '../CertificateBatchCreate';
import { CertificateBatchDetail } from '../CertificateBatchDetail';
import type {
  BatchCharger,
  BatchPreview,
  CertificateBatch,
} from '@/components/charger-certificates/batches';

let router: ReturnType<typeof createMemoryRouter>;
function show(path: string, state?: unknown): void {
  router = createMemoryRouter(
    [
      { path: '/certificates/batches/new', element: <CertificateBatchCreate /> },
      { path: '/certificates/batches/:id', element: <CertificateBatchDetail /> },
    ],
    {
      initialEntries: [
        { pathname: path.split('?')[0] ?? '', search: path.split('?')[1] ?? '', state },
      ],
    },
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const preview: BatchPreview = {
  startable: 44,
  charging: 9,
  offline: 4,
  supportUnknown: 0,
  needsInterface: 0,
  hasCertificate: 12,
  noCertificate: 0,
  hasRoot: 0,
  running: 0,
  refused: [
    { reason: 'not_supported', count: 4 },
    { reason: 'gateway_ends_encryption', count: 3 },
  ],
};
const none = {
  not_back: 0,
  failed: 0,
  installing: 0,
  waiting_for_car: 0,
  offline: 0,
  not_started: 0,
  done: 0,
  cancelled: 0,
};
const batch = (change: Partial<CertificateBatch> = {}): CertificateBatch => ({
  id: 'cba_1',
  kind: 'install',
  serverRootName: null,
  status: 'running',
  pauseReason: null,
  scope: { type: 'filter', siteName: 'Airport P2', search: null, status: null, siteHidden: false },
  groupSize: 10,
  currentGroup: 2,
  groups: 5,
  total: 48,
  counts: { ...none, done: 17, failed: 1, not_started: 30 },
  notBack: 0,
  hiddenChargers: 0,
  stoppedBy: null,
  startedByName: 'Dana Meyer',
  createdAt: '2026-12-24T11:05:00.000Z',
  finishedAt: null,
  ...change,
});
const charger = (change: Partial<BatchCharger>): BatchCharger => ({
  stationId: 'sta_1',
  name: 'AIRPORT-AC-08',
  siteName: 'Airport P2',
  group: 1,
  result: 'done',
  state: 'done',
  reason: null,
  detail: null,
  stateSince: '2026-12-24T11:10:00.000Z',
  awaySince: null,
  finishedAt: null,
  ...change,
});
let lost: { lost: number; elsewhere: number };
let shown: CertificateBatch;
let chargers: BatchCharger[];
const roots = [
  { id: 'srt_1', rootFor: 'server', subject: 'CN=Next Root' },
  { id: 'srt_2', rootFor: 'gateway', subject: 'CN=Gateway Root' },
];

beforeEach(() => {
  granted.clear();
  for (const p of ['certificates:write', 'stations:write', 'settings.stationConfig:write']) {
    granted.add(p);
  }
  shown = batch();
  lost = { lost: 0, elsewhere: 0 };
  chargers = [];
  apiMock.get
    .mockReset()
    .mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/charger-server-roots')
          ? { data: roots }
          : url.includes('/lost-chargers')
            ? lost
            : url.includes('/chargers')
              ? { data: chargers, total: chargers.length }
              : shown,
      ),
    );
  apiMock.post
    .mockReset()
    .mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/preview') ? preview : shown),
    );
});
afterEach(cleanup);

const button = (name: string) => screen.findByRole<HTMLButtonElement>('button', { name });

describe('a new batch', () => {
  it('says who starts and every reason of the others, then starts what it asked about', async () => {
    show('/certificates/batches/new?kind=install', { stationIds: ['sta_1', 'sta_2'] });
    // 44 chargers in groups of 10.
    await screen.findByText('chargerCertificates.batch.preview.start 5');
    screen.getByText('chargerCertificates.reason.not_supported');
    screen.getByText('chargerCertificates.reason.gateway_ends_encryption');
    const start = await button('chargerCertificates.batch.start');
    const size = screen.getByLabelText('chargerCertificates.batch.groupSize');
    fireEvent.change(size, { target: { value: '0' } });
    expect(start.disabled).toBe(true);
    screen.getByText('chargerCertificates.batch.groupSizeError');
    fireEvent.change(size, { target: { value: '20' } });
    screen.getByText('chargerCertificates.batch.preview.start 3');
    fireEvent.click(start);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/certificate-batches', {
        kind: 'install',
        target: { stationIds: ['sta_1', 'sta_2'] },
        groupSize: 20,
        // What the page showed: with another number the server starts nothing.
        startable: 44,
      });
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/certificates/batches/cba_1');
    });
  });

  it('installs a root: the first charger alone, with the warning for a gateway', async () => {
    show('/certificates/batches/new?kind=server_root&root=srt_1');
    await screen.findByText('chargerCertificates.batch.rootServerNote');
    // One alone, then 43 in groups of 10.
    await screen.findByText('chargerCertificates.batch.preview.start 6');
    fireEvent.change(screen.getByLabelText('chargerCertificates.batch.root'), {
      target: { value: 'srt_2' },
    });
    await screen.findByText('chargerCertificates.batch.rootGatewayNote');
    const start = await button('chargerCertificates.batch.start');
    await waitFor(() => {
      expect(start.disabled).toBe(false);
    });
    fireEvent.click(start);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/certificate-batches', {
        kind: 'server_root',
        serverRootId: 'srt_2',
        target: {},
        groupSize: 10,
        startable: 44,
      });
    });
  });

  it('asks again when another number can start by now', async () => {
    let startable = 44;
    apiMock.post.mockImplementation((url: string) =>
      url.endsWith('/preview')
        ? Promise.resolve({ ...preview, startable })
        : Promise.reject(new Error('changed')),
    );
    show('/certificates/batches/new');
    await screen.findByText('chargerCertificates.batch.preview.start 5');
    startable = 60;
    fireEvent.click(await button('chargerCertificates.batch.start'));
    await screen.findByText('chargerCertificates.batch.preview.start 6');
  });

  it('takes the filter of the list, one site or all', async () => {
    show('/certificates/batches/new?kind=renewal&status=expiring_soon&siteId=sit_1');
    const asked = () => apiMock.post.mock.calls.at(-1)?.[1] as unknown;
    await screen.findByText('chargerCertificates.batch.preview.title');
    await waitFor(() => {
      expect(asked()).toEqual({
        kind: 'renewal',
        target: { siteId: 'sit_1', status: 'expiring_soon' },
      });
    });
    const scope = screen.getByLabelText('chargerCertificates.batch.scopeLabel');
    fireEvent.change(scope, { target: { value: 'site' } });
    fireEvent.click(screen.getByText('pick site'));
    await waitFor(() => {
      expect(asked()).toEqual({ kind: 'renewal', target: { siteId: 'sit_2' } });
    });
    fireEvent.change(scope, { target: { value: 'all' } });
    await waitFor(() => {
      expect(asked()).toEqual({ kind: 'renewal', target: {} });
    });
  });

  it('cannot start nobody, and asks for the network interface of OCPP 2.0.1', async () => {
    apiMock.post.mockResolvedValue({ ...preview, startable: 0 });
    show('/certificates/batches/new');
    await screen.findByText('chargerCertificates.batch.preview.start 0');
    expect((await button('chargerCertificates.batch.start')).disabled).toBe(true);
    cleanup();
    apiMock.post.mockResolvedValue({ ...preview, needsInterface: 2 });
    show('/certificates/batches/new');
    await screen.findByText('chargerCertificates.batch.controller201');
    fireEvent.click(await button('chargerCertificates.batch.start'));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/certificate-batches',
        expect.objectContaining({ ocppInterface: 'Wired0' }),
      );
    });
  });
});

describe('a batch that installs a root', () => {
  it('names the root, and speaks of the root where others speak of the certificate', async () => {
    shown = batch({ kind: 'server_root', serverRootName: 'CN=Next Root, O=VoltPark' });
    chargers = [
      charger({ stationId: 'sta_1', result: 'done', finishedAt: '2026-12-25T10:00:00.000Z' }),
      charger({ stationId: 'sta_2', result: 'waiting_for_car', state: 'installed' }),
      charger({ stationId: 'sta_3', result: 'failed', reason: 'newest_root_only' }),
    ];
    show('/certificates/batches/cba_1');
    await screen.findByText(/Next Root\./);
    await screen.findByText(/batch.rootNow.done/);
    screen.getByText(/batch.rootNow.waiting_for_car/);
    screen.getByText('chargerCertificates.reason.newest_root_only');
    // The page of the charger could not repeat it.
    expect(screen.queryByText('chargerCertificates.batch.tryAgain')).toBeNull();
    fireEvent.click(await button('chargerCertificates.batch.cancel'));
    await screen.findByText('chargerCertificates.batch.cancelRootDescription');
  });
});

describe('the page of a batch', () => {
  it('names the charger that stopped it and goes on only after a confirmation', async () => {
    shown = batch({
      status: 'stopped',
      notBack: 3,
      stoppedBy: { id: 'sta_3', name: 'AIRPORT-DC-03' },
      counts: { ...none, done: 17, failed: 1, not_back: 1, not_started: 26 },
    });
    show('/certificates/batches/cba_1');
    await screen.findByText('chargerCertificates.batch.stoppedTitle AIRPORT-DC-03');
    screen.getByText('chargerCertificates.batch.stoppedText 26');
    fireEvent.click(await button('chargerCertificates.batch.continueAnyway'));
    expect(apiMock.post).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    within(dialog).getByText('chargerCertificates.batch.continueDescription 3');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'chargerCertificates.batch.continueAnyway' }),
    );
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/certificate-batches/cba_1/resume', {
        notBack: 3,
      });
    });
  });

  it('pauses at once, cancels after a confirmation, and says why it paused by itself', async () => {
    show('/certificates/batches/cba_1');
    fireEvent.click(await button('chargerCertificates.batch.pause'));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/certificate-batches/cba_1/pause', {});
    });
    cleanup();
    apiMock.post.mockClear();
    shown = batch({ status: 'paused', pauseReason: 'group_failed' });
    show('/certificates/batches/cba_1');
    await screen.findByText('chargerCertificates.batch.pausedFailed');
    await button('chargerCertificates.batch.resume');
    fireEvent.click(await button('chargerCertificates.batch.cancel'));
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'chargerCertificates.batch.cancel',
      }),
    );
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/certificate-batches/cba_1/cancel', {});
    });
  });

  it('shows where each charger stands and why', async () => {
    chargers = [
      charger({
        stationId: 'a',
        result: 'not_back',
        state: 'not_back',
        awaySince: '2026-12-20T12:00:00.000Z',
      }),
      charger({
        stationId: 'b',
        result: 'failed',
        state: 'failed',
        reason: 'certificate_refused',
        detail: 'Rejected',
      }),
      charger({ stationId: 'c', result: 'waiting_for_car', reason: 'waiting_for_car' }),
      charger({ stationId: 'd', result: 'offline', state: 'queued' }),
      charger({ stationId: 'e', result: 'installing', state: 'requested' }),
    ];
    show('/certificates/batches/cba_1');
    const row = async (id: string) => within(await screen.findByTestId(`batch-charger-${id}`));
    // Since it left, not since the CSMS noticed.
    (await row('a')).getByText(/run\.now\.not_back Dec 20, 2026/);
    (await row('b')).getByText(/reason\.certificate_refused .*words Rejected/);
    (await row('b')).getByText('chargerCertificates.batch.tryAgain');
    (await row('c')).getByText(/why\.waiting_for_car/);
    (await row('d')).getByText(/why\.offline/);
    (await row('e')).getByText('chargerCertificates.run.now.requested');
  });

  it('says why it does not go on when a charger of another batch or site is lost', async () => {
    lost = { lost: 0, elsewhere: 1 };
    show('/certificates/batches/cba_1');
    await screen.findByText('chargerCertificates.batch.stoppedTitleHidden');
  });

  it('counts chargers at sites the user may not see, and names none of them', async () => {
    shown = batch({ status: 'stopped', stoppedBy: null, notBack: 1, hiddenChargers: 4 });
    show('/certificates/batches/cba_1');
    await screen.findByText('chargerCertificates.batch.stoppedTitleHidden');
    screen.getByText('chargerCertificates.batch.hiddenChargers 4');
  });

  it('names a filter for a site the user may not see by its number of chargers', async () => {
    shown = batch({
      scope: { type: 'filter', siteName: null, search: null, status: null, siteHidden: true },
    });
    show('/certificates/batches/cba_1');
    await screen.findByText(/chargerCertificates\.batch\.scope\.selection 48/);
    expect(screen.queryByText(/chargerCertificates\.batch\.scope\.all/)).toBeNull();
  });

  it('has no buttons without the three permissions', async () => {
    granted.delete('settings.stationConfig:write');
    shown = batch({ status: 'stopped', stoppedBy: { id: 'sta_3', name: 'X' } });
    show('/certificates/batches/cba_1');
    await screen.findByText('chargerCertificates.batch.stoppedTitle X');
    for (const name of ['continueAnyway', 'cancel', 'pause']) {
      expect(
        screen.queryByRole('button', { name: `chargerCertificates.batch.${name}` }),
      ).toBeNull();
    }
  });
});
