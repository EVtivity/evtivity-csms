// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { Readiness } from '../authority';
import type { CertificateDevice } from '../devices';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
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
  api: { get: getMock },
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
vi.mock('@/components/site-combobox', () => ({ SiteCombobox: () => null }));

import { DevicesTab } from '../DevicesTab';

vi.stubGlobal('matchMedia', () => ({
  matches: true,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
}));

const device = (change: Partial<CertificateDevice>): CertificateDevice => ({
  id: 'sta_1',
  name: 'HARBOR-DC-01',
  type: 'charger',
  model: 'Titan',
  siteId: 'sit_1',
  siteName: 'Harbor Garage',
  online: true,
  status: 'valid',
  validTo: '2027-11-30T12:00:00.000Z',
  renewedAt: '2026-11-30T12:00:00.000Z',
  nextRenewal: { kind: 'date', at: '2027-09-14T12:00:00.000Z' },
  failedRenewals: 0,
  installation: null,
  notSupported: null,
  mayStillSwitchUntil: null,
  ...change,
});
let rows: CertificateDevice[];
let readiness: Readiness;
let router: ReturnType<typeof createMemoryRouter>;

function show(path = '/certificates'): void {
  window.history.replaceState(null, '', path);
  router = createMemoryRouter([{ path: '*', element: <DevicesTab /> }], { initialEntries: [path] });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
const asked = (part: string): string[] =>
  getMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes(part));

beforeEach(() => {
  rows = [device({})];
  readiness = { ready: true, signsByHand: false, checks: [] };
  getMock.mockReset().mockImplementation((url: string) => {
    if (url.includes('/readiness')) return Promise.resolve(readiness);
    if (url.includes('/lost-chargers')) return Promise.resolve({ lost: 0, elsewhere: 0 });
    if (url.includes('/summary')) {
      return Promise.resolve({
        valid: 412,
        expiring_soon: 6,
        renewal_failed: 3,
        expired: 1,
        none: 58,
      });
    }
    return Promise.resolve({ data: rows, total: rows.length });
  });
});
afterEach(cleanup);

describe('Chargers and Controllers', () => {
  it('counts by status, and a tile filters the list and gives it back', async () => {
    show();
    const tile = await screen.findByTestId('tile-renewal_failed');
    await within(tile).findByText('3');
    const button = within(tile).getByRole('button');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    await waitFor(() => {
      expect(asked('status=renewal_failed')).toHaveLength(1);
    });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    // The counts stay those of all states.
    expect(asked('/summary?')).toEqual([]);
  });

  it('shows what happens next with each certificate', async () => {
    rows = [
      device({ id: 'a' }),
      device({
        id: 'b',
        status: 'expired',
        online: false,
        nextRenewal: { kind: 'offline', at: '2026-10-02T12:00:00.000Z' },
      }),
      device({ id: 'c', type: 'controller', nextRenewal: { kind: 'controller', at: null } }),
      device({
        id: 'd',
        status: 'none',
        validTo: null,
        renewedAt: null,
        nextRenewal: { kind: 'none', at: null },
        notSupported: 'not_supported',
      }),
      device({
        id: 'e',
        status: 'none',
        validTo: null,
        renewedAt: null,
        nextRenewal: { kind: 'running', at: null },
        installation: 'running',
        mayStillSwitchUntil: '2027-05-01T12:00:00.000Z',
      }),
      device({
        id: 'f',
        status: 'renewal_failed',
        failedRenewals: 3,
        nextRenewal: { kind: 'due', at: '2026-10-21T12:00:00.000Z' },
      }),
      device({ id: 'g', installation: 'not_back' }),
      device({
        id: 'h',
        status: 'none',
        installation: 'waiting',
        nextRenewal: { kind: 'waiting', at: null },
      }),
    ];
    show();
    const row = async (id: string) => within(await screen.findByTestId(`device-${id}`));
    (await row('a')).getByText('Sep 14, 2027');
    (await row('b')).getByText('chargerCertificates.next.offline Oct 2, 2026');
    (await row('c')).getByText('chargerCertificates.next.controller');
    (await row('d')).getByText('chargerCertificates.notSupportedBadge');
    (await row('d')).getByText('chargerCertificates.notSupported.not_supported');
    (await row('e')).getByText('chargerCertificates.installing');
    (await row('e')).getByText('chargerCertificates.mayStillSwitch May 1, 2027');
    (await row('f')).getByText('chargerCertificates.failedTries 3');
    (await row('f')).getByText('chargerCertificates.next.due Oct 21, 2026');
    (await row('g')).getByText('chargerCertificates.run.notBackBadge');
    // Its group of a batch has not started: nothing runs on it.
    (await row('h')).getByText('chargerCertificates.waitingToStart');
    (await row('h')).getByText('chargerCertificates.next.waiting');
  });

  it('opens the certificates of a charger and the page of a controller', async () => {
    rows = [device({ id: 'sta_1' }), device({ id: 'sta_2', type: 'controller' })];
    show();
    fireEvent.click(await screen.findByTestId('device-sta_1'));
    await waitFor(() => {
      expect(router.state.location.pathname + router.state.location.search).toBe(
        '/stations/sta_1?tab=certificates',
      );
    });
    fireEvent.click(await screen.findByTestId('device-sta_2'));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/local-controllers/sta_2');
    });
  });

  it('shows the setup until everything is ready', async () => {
    readiness = {
      ready: false,
      signsByHand: false,
      checks: [{ check: 'authority', state: 'problem', reason: 'no_authority', detail: null }],
    };
    show();
    await screen.findByText('chargerCertificates.setup.reason.no_authority');
    const link = screen.getByRole('link', { name: 'chargerCertificates.setup.open' });
    expect(link.getAttribute('href')).toBe('/settings?tab=security&sub=charger-certificates');
  });

  it('sorts on the server', async () => {
    show();
    fireEvent.click(
      await screen.findByRole('button', { name: /chargerCertificates.columns.expires/ }),
    );
    await waitFor(() => {
      expect(asked('sort=expires').length).toBeGreaterThan(0);
    });
  });

  it('starts a batch with what was selected, over pages and filters', async () => {
    rows = [
      device({ id: 'none', status: 'none' }),
      device({ id: 'valid' }),
      device({ id: 'cannot', status: 'none', notSupported: 'not_supported' }),
      device({ id: 'runs', status: 'none', installation: 'running' }),
      device({ id: 'lc', type: 'controller' }),
    ];
    show('/certificates?siteId=sit_1');
    const box = async (id: string) =>
      within(await screen.findByTestId(`device-${id}`)).getByRole<HTMLInputElement>('checkbox');
    // What cannot start or renews by itself is not to be chosen.
    for (const id of ['cannot', 'runs', 'lc']) expect((await box(id)).disabled).toBe(true);
    const install = screen.getByRole<HTMLButtonElement>('button', {
      name: 'chargerCertificates.installCertificate',
    });
    expect(install.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'chargerCertificates.selectPage' }));
    // Each button carries the chargers it applies to.
    screen.getByRole('button', { name: 'chargerCertificates.renewSelected 1' });
    fireEvent.click(screen.getByRole('button', { name: 'chargerCertificates.installSelected 1' }));
    expect(router.state.location.pathname).toBe('/certificates/batches/new');
    expect(router.state.location.search).toBe('?kind=install&siteId=sit_1');
    expect(router.state.location.state).toEqual({ stationIds: ['none'] });
  });

  it('takes the filter of the list to a new batch without a selection', async () => {
    show('/certificates?status=expiring_soon&search=har');
    fireEvent.click(await screen.findByRole('button', { name: 'chargerCertificates.batch.new' }));
    expect(router.state.location.search).toBe('?kind=renewal&search=har&status=expiring_soon');
    expect(router.state.location.state).toBeNull();
  });
});
