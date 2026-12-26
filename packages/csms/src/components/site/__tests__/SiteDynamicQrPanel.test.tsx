// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, useLocation } from 'react-router';

const { getMock, postMock, toastMock, permissions } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  toastMock: vi.fn(),
  permissions: { write: true },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${Object.values(options).join('/')}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => ({
  api: { get: getMock, post: postMock },
  ApiError: class ApiError extends Error {},
}));
vi.mock('@/lib/auth', () => ({ useHasPermission: () => permissions.write }));
vi.mock('@/lib/write-access', () => ({ useWriteAllowed: () => permissions.write }));
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));
vi.mock('@/navigation/route-access', () => ({ useCanOpenPath: () => () => true }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import {
  SiteDynamicQrPanel,
  type SiteDynamicQrStation,
  type SiteDynamicQrView,
} from '../SiteDynamicQrPanel';

function station(id: string, extra: Partial<SiteDynamicQrStation> = {}): SiteDynamicQrStation {
  return {
    id,
    stationId: `CS-${id}`,
    isOnline: true,
    status: 'off',
    statusReason: null,
    enabledAt: null,
    warning: null,
    enableBlocker: null,
    canDisable: false,
    lastChange: null,
    ...extra,
  };
}

const ON = {
  status: 'on',
  enabledAt: '2026-12-01',
  enableBlocker: 'already_on',
  canDisable: true,
} as const;

const STATIONS = [
  station('off'),
  station('on', ON),
  station('offline', { isOnline: false, enableBlocker: 'offline' }),
  station('old', {
    status: 'not_supported',
    statusReason: 'ocpp_version',
    enableBlocker: 'ocpp_version',
  }),
  station('new', { status: 'unknown', statusReason: 'not_checked' }),
];

function view(extra: Partial<SiteDynamicQrView> = {}): SiteDynamicQrView {
  return {
    data: STATIONS,
    total: 30,
    // far is on another page.
    enableStationIds: ['off', 'new', 'far'],
    disableStationIds: ['on'],
    latestBatch: null,
    defaults: { validitySeconds: 45, totpLength: 9, qrCodeQuality: null },
    portalUrlLoopback: false,
    ...extra,
  };
}

const batch = (extra: Partial<NonNullable<SiteDynamicQrView['latestBatch']>> = {}) => ({
  id: 'b1',
  action: 'enable' as const,
  running: false,
  total: 3,
  done: 1,
  failed: 1,
  skipped: 1,
  retryStationIds: ['off'],
  ...extra,
});

function Where(): React.JSX.Element {
  const { pathname, search } = useLocation();
  return <span data-testid="where">{pathname + search}</span>;
}

function renderPanel(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <BrowserRouter>
      <QueryClientProvider client={client}>
        <SiteDynamicQrPanel siteId="site-1" />
      </QueryClientProvider>
      <Where />
    </BrowserRouter>,
  );
}

const row = async (id: string) => within(await screen.findByTestId(`dynamic-qr-row-CS-${id}`));
const confirm = (label: string) => {
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: label }));
};
const rowAction = async (action: 'enable' | 'disable', id: string) =>
  (await row(id)).getByRole<HTMLButtonElement>('button', {
    name: new RegExp(`^sites.dynamicQr.${action}Station CS-${id}`),
  });
const tick = async (id: string) => {
  fireEvent.click((await row(id)).getByRole('checkbox'));
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const lastUrl = () => String(getMock.mock.lastCall?.[0]);

describe('SiteDynamicQrPanel', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/sites/site-1');
    window.localStorage.clear();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('768'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    permissions.write = true;
    getMock.mockResolvedValue(view());
    postMock.mockResolvedValue({ batchId: 'b1', queued: 1, skipped: [] });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('shows the status of each station with its reason', async () => {
    renderPanel();
    expect((await row('on')).getByText('stations.dynamicQrOn')).toBeTruthy();
    expect((await row('on')).getByText('sites.dynamicQr.since 2026-12-01')).toBeTruthy();
    expect((await row('offline')).getByText('status.offline')).toBeTruthy();
    expect((await row('old')).getByText('stations.dynamicQrNotSupported')).toBeTruthy();
    expect((await row('new')).getByText('sites.dynamicQr.notChecked')).toBeTruthy();
    expect(getMock).toHaveBeenCalledWith('/v1/sites/site-1/web-payments?page=1&limit=10');
  });

  it('enables one station after a dialog with the company defaults', async () => {
    renderPanel();
    fireEvent.click(await rowAction('enable', 'off'));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('CS-off')).toBeTruthy();
    expect(dialog.queryByText(/leftAlone|notShown/)).toBeNull();
    expect(dialog.getByText('45')).toBeTruthy();
    expect(dialog.getByText('9')).toBeTruthy();
    // Printed codes keep working, so the dialog warns about nothing.
    expect(dialog.queryByText(/enablePrinted/)).toBeNull();
    expect(dialog.getByText('sites.dynamicQr.defaultsLink').getAttribute('href')).toBe(
      '/settings?tab=payment&sub=dynamicQr',
    );
    expect(postMock).not.toHaveBeenCalled();
    confirm('sites.dynamicQr.enableSelected 1');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/sites/site-1/web-payments/batch', {
        action: 'enable',
        stationIds: ['off'],
      });
    });
  });

  it('disables a station that is on only after the confirmation', async () => {
    renderPanel();
    fireEvent.click(await rowAction('disable', 'on'));
    expect(screen.getByText('sites.dynamicQr.disableConfirm 1')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
    confirm('sites.dynamicQr.disableSelected 1');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(expect.any(String), {
        action: 'disable',
        stationIds: ['on'],
      });
    });
  });

  it('cannot select a station that nothing can be done with, and says why', async () => {
    renderPanel();
    for (const [id, reason] of [
      ['offline', 'stations.dynamicQrOfflineHint'],
      ['old', 'stations.dynamicQrOcpp21Only'],
    ] as const) {
      const cells = await row(id);
      const box = cells.getByRole<HTMLInputElement>('checkbox');
      expect(box.disabled).toBe(true);
      // In plain sight, not only in a tooltip: a phone has no hover.
      expect(cells.getAllByText(reason).some((el) => !el.className.includes('sr-only'))).toBe(true);
      const action = await rowAction('enable', id);
      expect(action.disabled).toBe(true);
      expect(action.getAttribute('aria-label')).toContain(reason);
    }
  });

  it('has no select all buttons and no selected count', async () => {
    renderPanel();
    await row('off');
    expect(screen.queryByText(/selectTo|selectedCount/)).toBeNull();
  });

  it('keeps Enable and Disable disabled until a fitting station is selected', async () => {
    renderPanel();
    await row('off');
    expect(button('stations.dynamicQrEnable').disabled).toBe(true);
    expect(button('stations.dynamicQrDisable').disabled).toBe(true);
    await tick('off');
    expect(button('sites.dynamicQr.enableSelected 1').disabled).toBe(false);
    expect(button('stations.dynamicQrDisable').disabled).toBe(true);
  });

  it('applies a mixed selection to the fitting stations and says how many it leaves alone', async () => {
    renderPanel();
    await row('off');
    fireEvent.click(screen.getByLabelText('sites.dynamicQr.selectPage'));
    fireEvent.click(button('sites.dynamicQr.disableSelected 1'));
    expect(screen.getByText('sites.dynamicQr.disableConfirm 1')).toBeTruthy();
    expect(screen.getByText('sites.dynamicQr.leftAlone 2')).toBeTruthy();
    fireEvent.click(button('common.cancel'));
    fireEvent.click(button('sites.dynamicQr.enableSelected 2'));
    expect(screen.getByText('sites.dynamicQr.enableConfirm 2')).toBeTruthy();
    expect(screen.getByText('sites.dynamicQr.leftAlone 1')).toBeTruthy();
    expect(screen.queryByText(/notShown/)).toBeNull();
    confirm('sites.dynamicQr.enableSelected 2');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(expect.any(String), {
        action: 'enable',
        stationIds: ['off', 'new'],
      });
    });
    // A finished request starts a new selection.
    await waitFor(() => {
      expect(button('stations.dynamicQrDisable').disabled).toBe(true);
    });
  });

  it('keeps the selection on another page and names what is not on screen', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(url.includes('page=2') ? view({ data: [station('far')] }) : view()),
    );
    renderPanel();
    await tick('off');
    await tick('new');
    fireEvent.click(button('common.next'));
    await tick('far');
    fireEvent.click(button('sites.dynamicQr.enableSelected 3'));
    expect(screen.getByText('sites.dynamicQr.enableConfirm 3')).toBeTruthy();
    expect(screen.getByText('sites.dynamicQr.notShown 2')).toBeTruthy();
    confirm('sites.dynamicQr.enableSelected 3');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(expect.any(String), {
        action: 'enable',
        stationIds: ['off', 'new', 'far'],
      });
    });
  });

  it('drops only its own station from the selection after a row action', async () => {
    renderPanel();
    await tick('off');
    await tick('new');
    fireEvent.click(await rowAction('enable', 'off'));
    confirm('sites.dynamicQr.enableSelected 1');
    expect(
      await screen.findByRole('button', { name: 'sites.dynamicQr.enableSelected 1' }),
    ).toBeTruthy();
    expect((await row('new')).getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
    expect((await row('off')).getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
  });

  it('searches, filters and sorts on the server, from page 1', async () => {
    renderPanel();
    await row('off');
    fireEvent.click(button('common.next'));
    await waitFor(() => {
      expect(lastUrl()).toContain('page=2');
    });
    fireEvent.change(screen.getAllByLabelText('common.status')[0] as HTMLElement, {
      target: { value: 'not_supported' },
    });
    fireEvent.change(screen.getAllByLabelText('stations.connectivity')[0] as HTMLElement, {
      target: { value: 'false' },
    });
    fireEvent.change(screen.getAllByLabelText('stations.searchPlaceholder')[0] as HTMLElement, {
      target: { value: 'har' },
    });
    fireEvent.click(screen.getByTestId('sort-stationId'));
    await waitFor(() => {
      expect(Object.fromEntries(new URL(lastUrl(), 'http://x').searchParams)).toEqual({
        page: '1',
        limit: '10',
        status: 'not_supported',
        isOnline: 'false',
        search: 'har',
        sort: 'stationId',
        order: 'asc',
      });
    });
  });

  it('tells a site without stations from filters that match none, and offers a retry', async () => {
    getMock.mockResolvedValue(view({ data: [], total: 0 }));
    renderPanel();
    expect(await screen.findByText('sites.noStationsAtSite')).toBeTruthy();
    fireEvent.change(screen.getAllByLabelText('common.status')[0] as HTMLElement, {
      target: { value: 'on' },
    });
    expect(await screen.findByText('sites.dynamicQr.noMatches')).toBeTruthy();
    cleanup();
    getMock.mockRejectedValueOnce(new Error('no'));
    renderPanel();
    fireEvent.click(await screen.findByText('common.retry'));
    expect(await screen.findByText('sites.noStationsAtSite')).toBeTruthy();
  });

  it('goes back a page when the last one empties', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(url.includes('page=3') ? view({ data: [], total: 12 }) : view()),
    );
    renderPanel();
    await row('off');
    fireEvent.click(button('common.next'));
    await waitFor(() => {
      expect(lastUrl()).toContain('page=2');
    });
    await row('off');
    fireEvent.click(button('common.next'));
    await waitFor(() => {
      expect(lastUrl()).toContain('page=3');
    });
    expect(await screen.findByText('common.pageOf 2/3')).toBeTruthy();
  });

  it('opens the station by its row, never by its checkbox or its action', async () => {
    renderPanel();
    await tick('off');
    fireEvent.click(await rowAction('enable', 'off'));
    expect(screen.getByTestId('where').textContent).toBe('/sites/site-1');
    fireEvent.click((await row('off')).getByTestId('row-click-target'));
    expect(screen.getByTestId('where').textContent).toBe('/stations/off?tab=qr');
  });

  it('shows a failed change under the status while its column is hidden', async () => {
    getMock.mockResolvedValue(
      view({
        data: [
          station('off', {
            lastChange: { action: 'enable', status: 'failed', reason: 'refused', at: 'then' },
          }),
        ],
      }),
    );
    renderPanel();
    expect((await row('off')).getAllByText('sites.dynamicQr.reason.refused')).toHaveLength(1);
    fireEvent.click(screen.getAllByLabelText('common.columns')[0] as HTMLElement);
    fireEvent.click(screen.getByLabelText('sites.dynamicQr.lastChange'));
    expect(screen.queryByRole('columnheader', { name: 'sites.dynamicQr.lastChange' })).toBeNull();
    expect((await row('off')).getAllByText('sites.dynamicQr.reason.refused')).toHaveLength(1);
  });

  it('shows a running batch, holds its stations and asks for the results again', async () => {
    const running = view({
      data: [
        station('a', {
          enableBlocker: 'busy',
          lastChange: { action: 'enable', status: 'running', reason: null, at: '2026-12-23' },
        }),
      ],
      latestBatch: batch({ running: true, done: 1, failed: 0, skipped: 0, retryStationIds: [] }),
    });
    getMock.mockResolvedValueOnce(running);
    renderPanel();
    expect(await screen.findByText('sites.dynamicQr.enablingProgress 1/3')).toBeTruthy();
    expect((await row('a')).getByText('sites.dynamicQr.change.enabling')).toBeTruthy();
    expect((await row('a')).getByRole<HTMLInputElement>('checkbox').disabled).toBe(true);
    await screen.findByTestId('dynamic-qr-row-CS-off', undefined, { timeout: 4_000 });
  });

  it('shows the failure of a station in plain words and tries the failed ones again', async () => {
    getMock.mockResolvedValue(
      view({
        data: [
          station('off', {
            lastChange: { action: 'enable', status: 'failed', reason: 'no_answer', at: 'then' },
          }),
        ],
        latestBatch: batch(),
      }),
    );
    renderPanel();
    expect((await row('off')).getByText('sites.dynamicQr.change.enableFailed')).toBeTruthy();
    expect((await row('off')).getByText('sites.dynamicQr.reason.no_answer')).toBeTruthy();
    expect(screen.getByText('sites.dynamicQr.enableResult 1/1/1')).toBeTruthy();
    fireEvent.click(screen.getByText('sites.dynamicQr.retryFailed 1'));
    confirm('sites.dynamicQr.enableSelected 1');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(expect.any(String), {
        action: 'enable',
        stationIds: ['off'],
      });
    });
  });

  it('says so when the server skipped a station or refused the request', async () => {
    postMock.mockResolvedValueOnce({
      batchId: 'b1',
      queued: 0,
      skipped: [{ stationId: 'off', reason: 'busy' }],
    });
    renderPanel();
    fireEvent.click(await rowAction('enable', 'off'));
    confirm('sites.dynamicQr.enableSelected 1');
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({ title: 'sites.dynamicQr.skippedNote 1' });
    });
    postMock.mockRejectedValueOnce(new Error('no'));
    fireEvent.click(await rowAction('enable', 'off'));
    confirm('sites.dynamicQr.enableSelected 1');
    await waitFor(() => {
      expect(toastMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ title: 'stations.dynamicQrFailed', variant: 'destructive' }),
      );
    });
  });

  it('warns about a station that is on but may show codes that are refused', async () => {
    getMock.mockResolvedValue(
      view({
        data: [
          station('a', { ...ON, warning: 'unconfirmed' }),
          station('b', { ...ON, warning: 'reported_off' }),
          station('c', ON),
        ],
      }),
    );
    renderPanel();
    expect(
      (await row('a')).getByText('sites.dynamicQr.warning.unconfirmed stations.dynamicQrRotate'),
    ).toBeTruthy();
    expect(
      (await row('b')).getByText('sites.dynamicQr.warning.reported_off stations.dynamicQrRotate'),
    ).toBeTruthy();
    expect((await row('c')).queryByText(/warning/)).toBeNull();
  });

  it('has its own words for a disable without an answer', async () => {
    getMock.mockResolvedValue(
      view({
        data: [
          station('a', {
            ...ON,
            lastChange: { action: 'disable', status: 'failed', reason: 'no_answer', at: 'then' },
          }),
        ],
      }),
    );
    renderPanel();
    expect((await row('a')).getByText('sites.dynamicQr.disableReason.no_answer')).toBeTruthy();
    expect((await row('a')).queryByText('sites.dynamicQr.reason.no_answer')).toBeNull();
  });

  it('takes at most 500 stations at a time and says so', async () => {
    const all = Array.from({ length: 501 }, (_, i) => station(`s${String(i)}`));
    const ids = all.map((s) => s.id);
    getMock.mockResolvedValue(view({ data: all, enableStationIds: ids }));
    renderPanel();
    await row('s0');
    expect(screen.queryByText('sites.dynamicQr.limitNote 500')).toBeNull();
    fireEvent.click(screen.getByLabelText('sites.dynamicQr.selectPage'));
    expect(screen.getByText('sites.dynamicQr.limitNote 500')).toBeTruthy();
    fireEvent.click(screen.getByText('sites.dynamicQr.enableSelected 500'));
    expect(screen.getByText('sites.dynamicQr.leftAlone 1')).toBeTruthy();
    confirm('sites.dynamicQr.enableSelected 500');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(expect.any(String), {
        action: 'enable',
        stationIds: ids.slice(0, 500),
      });
    });
  });

  it('announces the batch in one place that is always there, never per row', async () => {
    renderPanel();
    await row('off');
    const region = screen.getByTestId('dynamic-qr-batch');
    expect(region.getAttribute('role')).toBe('status');
    expect(region.textContent).toBe('');
    cleanup();
    getMock.mockResolvedValue(
      view({
        data: ['a', 'b'].map((id) =>
          station(id, {
            enableBlocker: 'busy',
            lastChange: { action: 'enable', status: 'running', reason: null, at: 'now' },
          }),
        ),
        latestBatch: batch({ running: true, done: 0, failed: 0, skipped: 0 }),
      }),
    );
    renderPanel();
    expect((await row('a')).queryByRole('status')).toBeNull();
    expect(screen.getByTestId('dynamic-qr-batch').textContent).toContain(
      'sites.dynamicQr.enablingProgress 0/3',
    );
  });

  it('shows a reader the status without any control', async () => {
    permissions.write = false;
    getMock.mockResolvedValue(view({ latestBatch: batch() }));
    renderPanel();
    await row('on');
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect(screen.queryByRole('button', { name: /[eE]nable|[dD]isable/ })).toBeNull();
    expect(screen.queryByText('sites.dynamicQr.retryFailed 1')).toBeNull();
  });
});
