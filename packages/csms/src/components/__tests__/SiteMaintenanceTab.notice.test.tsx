// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';

const { getMock, postMock, patchMock, toastMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  patchMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      /impactReservations|selectedCount/.test(key) && opts?.count != null
        ? `${key}:${String(opts.count)}`
        : key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return {
    api: { get: getMock, post: postMock, patch: patchMock, delete: vi.fn() },
    ApiError,
    getApiErrorCode: (err: unknown) =>
      err instanceof ApiError ? ((err.body as { code?: string } | null)?.code ?? null) : null,
  };
});

vi.mock('@/lib/auth', () => ({ useAuth: () => null, useHasPermission: () => true }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { getQueryKeysForEvent } from '@/hooks/event-query-keys';
import { SiteMaintenanceTab } from '../SiteMaintenanceTab';

const ACTIVE_WINDOW = {
  id: 'mnt_1',
  status: 'active',
  type: 'scheduled',
  startAt: '2026-11-11T10:00:00.000Z',
  plannedStartAt: '2026-11-11T10:00:00.000Z',
  plannedEndAt: '2026-12-12T10:00:00.000Z',
  affectedStationIds: ['sta_1'],
  activeSessionPolicy: 'ignore',
  customMessage: null,
  reason: 'Cable replacement',
  reservationsCancelledCount: 0,
  sessionsStoppedCount: 0,
  rollout: { offline: { accepted: 1, total: 1 }, reasserted: null, restored: null },
};

afterEach(() => {
  cleanup();
  getMock.mockReset();
  postMock.mockReset();
  patchMock.mockReset();
  toastMock.mockReset();
});

describe('SiteMaintenanceTab active window notice', () => {
  it('shows the active window as the shared warning Alert with its title and actions', async () => {
    getMock.mockImplementation((url: string) => {
      if (url.endsWith('/maintenance/status')) {
        return Promise.resolve({ current: ACTIVE_WINDOW, upcoming: [] });
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
    const title = await screen.findByText('maintenance.activeNow');
    const alert = title.closest('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.className).toContain('text-warning-text');
    expect(alert?.className).toContain('bg-warning/10');
    expect(title.tagName).toBe('H5');
    expect(alert?.textContent).toContain('Cable replacement');
    expect(alert?.textContent).toContain('common.edit');
    expect(alert?.textContent).toContain('maintenance.endNow');
  });
});

describe('SiteMaintenanceTab list of windows', () => {
  function show(rows: unknown[], current: unknown = null): void {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/maintenance/status')
          ? { current, upcoming: [] }
          : { data: rows, total: rows.length },
      ),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
  }
  const endCell = async (id: string): Promise<string | null | undefined> =>
    within(await screen.findByTestId(`maintenance-row-${id}`)).getAllByRole('cell')[1]?.textContent;

  it('shows when a window was really ended, and the planned end of one that never ran', async () => {
    const ended = { ...ACTIVE_WINDOW, status: 'cancelled', endedAt: '2026-11-15T08:30:00.000Z' };
    show([
      { ...ended, startedAt: '2026-11-11T10:00:00.000Z' },
      { ...ended, id: 'mnt_2', startedAt: null },
    ]);
    expect(await endCell('mnt_1')).toMatch(/Nov 15, 2026/);
    expect(await endCell('mnt_2')).toMatch(/Dec 12, 2026/);
  });

  it('is not pending where the site has no stations', async () => {
    const none = {
      ...ACTIVE_WINDOW,
      startedAt: '2026-11-11T10:00:00.000Z',
      endedAt: null,
      rollout: { offline: { accepted: 0, total: 0 }, reasserted: null, restored: null },
    };
    show([none], none);
    await screen.findByText('maintenance.activeNow');
    await screen.findByTestId('maintenance-row-mnt_1');
    expect(screen.queryByText('maintenance.rollingOut')).toBeNull();
    expect(screen.queryByText('maintenance.rolloutPending')).toBeNull();
  });
});

describe('SiteMaintenanceTab impact of a new window', () => {
  const STATION = {
    id: 'sta_1',
    stationId: 'CS-1',
    isOnline: true,
    hasActiveSession: true,
    activeSessionCount: 1,
    upcomingReservationCount: 0,
  };
  async function openCreate(upcomingReservationCount: number): Promise<void> {
    getMock.mockImplementation((url: string) => {
      if (url.includes('/station-preview')) {
        return Promise.resolve([{ ...STATION, upcomingReservationCount }]);
      }
      if (url.endsWith('/maintenance/status')) {
        return Promise.resolve({ current: null, upcoming: [] });
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    await screen.findByText('CS-1');
  }

  it('says that the sessions keep running, and stops them only with that choice', async () => {
    await openCreate(2);
    const impact = await screen.findByTestId('maintenance-impact-preview');
    expect(impact.textContent).toContain('maintenance.impactSessionsRun');
    expect(impact.textContent).toContain('maintenance.impactReservations');
    fireEvent.change(screen.getByLabelText('maintenance.sessionPolicy'), {
      target: { value: 'stop_graceful' },
    });
    expect(impact.textContent).toContain('maintenance.impactSessionsStop');
    expect(impact.textContent).not.toContain('maintenance.impactSessionsRun');
  });

  it('names the running sessions also when they go on, without asking to acknowledge', async () => {
    await openCreate(0);
    const impact = await screen.findByTestId('maintenance-impact-preview');
    expect(impact.textContent).toContain('maintenance.impactSessionsRun');
    expect(within(impact).queryByRole('checkbox')).toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  const saveButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'common.save' });

  /** The form of a new window with the answers of the test to its preview. */
  function openWith(preview: () => Promise<unknown>): QueryClient {
    getMock.mockImplementation((url: string) =>
      url.includes('/station-preview')
        ? preview()
        : Promise.resolve(
            url.endsWith('/maintenance/status')
              ? { current: null, upcoming: [] }
              : { data: [], total: 0 },
          ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
    return client;
  }
  const row = (hasActiveSession: boolean, upcomingReservationCount = 0) => [
    {
      ...STATION,
      hasActiveSession,
      activeSessionCount: hasActiveSession ? 1 : 0,
      upcomingReservationCount,
    },
  ];

  it('waits with Save for the preview, and offers Retry when it failed', async () => {
    let answer: (v: unknown) => void = () => undefined;
    let fail: (v: unknown) => void = () => undefined;
    openWith(
      () =>
        new Promise((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    expect(saveButton().disabled).toBe(true);
    await waitFor(() => {
      fail(new Error('down'));
      expect(screen.getByText('maintenance.previewFailed')).toBeTruthy();
    });
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    await waitFor(() => {
      answer(row(false));
      expect(saveButton().disabled).toBe(false);
    });
  });

  it('says when the reservations are cancelled: with the save, or when the window starts', async () => {
    await openCreate(2);
    const impact = await screen.findByTestId('maintenance-impact-preview');
    expect(impact.textContent).toContain('maintenance.impactReservations:2');
    expect(screen.getByText('maintenance.reservationsCancelledNow')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('maintenance.modeScheduled'));
    expect(await screen.findByText('maintenance.impactReservationsAtStart:2')).toBeTruthy();
    expect(screen.getByText('maintenance.reservationsCancelledAtStart')).toBeTruthy();
  });

  it('keeps the stations on screen while other times are read, and waits with Save', async () => {
    let answer: ((v: unknown) => void) | null = null;
    let slow = false;
    const reply = (): void => {
      answer?.(row(false));
      answer = null;
    };
    const client = openWith(() =>
      slow
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : Promise.resolve(row(false)),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    await screen.findByText('CS-1');
    slow = true;
    // A session at the site: the numbers are read again, Save stays.
    void client.invalidateQueries({ queryKey: ['maintenance', 'station-preview'] });
    await waitFor(() => {
      expect(answer).not.toBeNull();
    });
    expect(saveButton().disabled).toBe(false);
    reply();
    const end = screen.getByLabelText<HTMLInputElement>('maintenance.end', { selector: 'input' });
    fireEvent.change(end, { target: { value: '2099-01-01' } });
    fireEvent.blur(end);
    await waitFor(() => {
      expect(answer).not.toBeNull();
    });
    expect(screen.getByText('CS-1')).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    reply();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
  });

  it('counts the times of a new window from the click on Schedule', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-01T08:00:00.000Z') });
    try {
      openWith(() => Promise.resolve(row(false)));
      const open = await screen.findByRole('button', { name: 'maintenance.schedule' });
      vi.setSystemTime(new Date('2027-03-02T08:00:00.000Z'));
      fireEvent.click(open);
      expect(screen.queryByText('validation.endAfterStart')).toBeNull();
      await waitFor(() => {
        expect(saveButton().disabled).toBe(false);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads again when a session starts, and asks again when more sessions run', async () => {
    let running = false;
    const client = openWith(() => Promise.resolve(row(running, running ? 2 : 1)));
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    const box = () => document.getElementById('maintenance-acknowledge') as HTMLInputElement;
    await waitFor(() => {
      expect(box()).not.toBeNull();
    });
    fireEvent.click(box());
    expect(saveButton().disabled).toBe(false);
    running = true;
    for (const queryKey of getQueryKeysForEvent({
      eventType: 'session.started',
      stationId: 'sta_1',
      siteId: 'sit_1',
      sessionId: 'ses_1',
      caseId: null,
      runId: null,
    })) {
      await client.invalidateQueries({ queryKey });
    }
    await screen.findByText('maintenance.impactReservations:2');
    expect(screen.getByText('maintenance.impactSessionsRun')).toBeTruthy();
    expect(box().checked).toBe(false);
    expect(saveButton().disabled).toBe(true);
  });
});

describe('SiteMaintenanceTab save refused for a larger impact', () => {
  const refusal = (reservations: number) =>
    new ApiError(409, {
      code: 'MAINTENANCE_IMPACT_CHANGED',
      details: { sessions: 0, reservations },
    });
  const save = (): HTMLButtonElement => screen.getByRole('button', { name: 'common.save' });
  const box = () => document.getElementById('maintenance-acknowledge') as HTMLInputElement;

  function open(event: unknown, reservations: () => number): void {
    getMock.mockImplementation((url: string) => {
      if (url.includes('/station-preview')) {
        return Promise.resolve(
          ['sta_1', 'sta_2'].map((id) => ({
            id,
            stationId: id,
            isOnline: true,
            hasActiveSession: true,
            activeSessionCount: 2,
            upcomingReservationCount: reservations(),
          })),
        );
      }
      if (url.endsWith('/maintenance/status')) {
        return Promise.resolve({ current: null, upcoming: event == null ? [] : [event] });
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
  }

  it('sends the numbers it showed, shows the new ones and asks again', async () => {
    let reservations = 1;
    open(null, () => reservations);
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    await screen.findByText('maintenance.impactReservations:2');
    fireEvent.change(screen.getByLabelText('maintenance.sessionPolicy'), {
      target: { value: 'stop_graceful' },
    });
    fireEvent.click(box());
    postMock.mockImplementation(() => {
      reservations = 2;
      return Promise.reject(refusal(4));
    });
    fireEvent.click(save());
    await screen.findByText('maintenance.impactReservations:4');
    expect(postMock.mock.calls[0]?.[1]).toMatchObject({
      // Both sessions of each station.
      expectedImpact: { sessions: 4, reservations: 2 },
    });
    expect(box().checked).toBe(false);
    expect(save().disabled).toBe(true);

    postMock.mockResolvedValue({});
    fireEvent.click(box());
    fireEvent.click(save());
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(2);
    });
    expect(postMock.mock.calls[1]?.[1]).toMatchObject({
      expectedImpact: { sessions: 4, reservations: 4 },
    });
  });

  it('asks again also when the numbers it reads are the same as before', async () => {
    open(null, () => 1);
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    await screen.findByText('maintenance.impactReservations:2');
    fireEvent.click(box());
    postMock.mockRejectedValue(refusal(3));
    fireEvent.click(save());
    await waitFor(() => {
      expect(box().checked).toBe(false);
    });
  });

  it('sends the numbers of new times and of added stations apart', async () => {
    const event = {
      ...ACTIVE_WINDOW,
      status: 'scheduled',
      plannedStartAt: '2027-01-10T10:00:00.000Z',
      plannedEndAt: '2027-01-12T10:00:00.000Z',
    };
    open(event, () => 3);
    fireEvent.click(await screen.findByRole('button', { name: /common\.edit/ }));
    await screen.findByText('sta_2');
    fireEvent.click(screen.getByLabelText('sta_2'));
    const end = screen.getByLabelText<HTMLInputElement>('maintenance.endsAtLabel', {
      selector: 'input',
    });
    fireEvent.change(end, { target: { value: '2027-01-20' } });
    fireEvent.blur(end);
    await screen.findByText('maintenance.impactReservationsAtStart:6');
    fireEvent.click(box());
    patchMock.mockResolvedValue({});
    postMock.mockRejectedValue(refusal(4));
    fireEvent.click(save());
    await waitFor(() => {
      expect(postMock).toHaveBeenCalled();
    });
    expect(patchMock.mock.calls[0]?.[1]).toMatchObject({
      expectedImpact: { sessions: 0, reservations: 3 },
    });
    expect(postMock.mock.calls[0]).toEqual([
      '/v1/sites/sit_1/maintenance/events/mnt_1/add-stations',
      { stationIds: ['sta_2'], expectedImpact: { sessions: 0, reservations: 3 } },
    ]);
    await waitFor(() => {
      expect(box().checked).toBe(false);
    });
  });
});

describe('SiteMaintenanceTab impact of new times', () => {
  async function openEdit(
    status: 'scheduled' | 'active',
    { activeSessionPolicy = 'ignore', hasActiveSession = false } = {},
  ): Promise<void> {
    const event = {
      ...ACTIVE_WINDOW,
      activeSessionPolicy,
      status,
      plannedStartAt: '2027-01-10T10:00:00.000Z',
      plannedEndAt: '2027-01-12T10:00:00.000Z',
    };
    const station = {
      isOnline: true,
      hasActiveSession,
      activeSessionCount: hasActiveSession ? 1 : 0,
    };
    getMock.mockImplementation((url: string) => {
      if (url.includes('/station-preview')) {
        return Promise.resolve([
          { ...station, id: 'sta_1', stationId: 'CS-1', upcomingReservationCount: 2 },
          { ...station, id: 'sta_2', stationId: 'CS-2', upcomingReservationCount: 5 },
        ]);
      }
      if (url.endsWith('/maintenance/status')) {
        return Promise.resolve(
          status === 'active'
            ? { current: event, upcoming: [] }
            : { current: null, upcoming: [event] },
        );
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /common\.edit/ }));
    await screen.findByText('CS-2');
  }
  const setEnd = (day: string): void => {
    const date = screen.getByLabelText<HTMLInputElement>('maintenance.endsAtLabel', {
      selector: 'input',
    });
    fireEvent.change(date, { target: { value: day } });
    fireEvent.blur(date);
  };
  const save = (): HTMLButtonElement => screen.getByRole('button', { name: /common\.save/ });

  it('warns of the reservations a longer planned window cancels, before the save', async () => {
    await openEdit('scheduled');
    expect(screen.queryByTestId('maintenance-impact-preview')).toBeNull();
    expect(save().disabled).toBe(false);
    setEnd('2027-01-20');
    const impact = await screen.findByTestId('maintenance-impact-preview');
    // The two at the station of the window, not the five at the other station.
    expect(impact.textContent).toContain('maintenance.impactReservationsAtStart:2');
    expect(screen.getByText('maintenance.reservationsCancelledAtStart')).toBeTruthy();
    expect(save().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('maintenance.acknowledge'));
    expect(save().disabled).toBe(false);
  });

  it('says that the times were saved when the added stations are refused', async () => {
    await openEdit('scheduled');
    fireEvent.change(screen.getByLabelText('maintenance.reason', { selector: 'input' }), {
      target: { value: 'New reason' },
    });
    fireEvent.click(screen.getByLabelText('CS-2'));
    fireEvent.click(await screen.findByLabelText('maintenance.acknowledge'));
    patchMock.mockResolvedValue({});
    postMock.mockRejectedValue(new ApiError(409, { code: 'MAINTENANCE_ALREADY_ACTIVE' }));
    fireEvent.click(save());
    await waitFor(() => {
      expect(toastMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ title: 'maintenance.updatePartlySaved' }),
      );
    });
    // Nothing was saved this time.
    patchMock.mockRejectedValue(new ApiError(409, { code: 'MAINTENANCE_ALREADY_ACTIVE' }));
    fireEvent.click(save());
    await waitFor(() => {
      expect(toastMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ title: 'maintenance.updateFailed' }),
      );
    });
  });

  it('warns of the reservations a new end of an active window cancels, not of its sessions', async () => {
    await openEdit('active', { activeSessionPolicy: 'stop_graceful', hasActiveSession: true });
    expect(screen.queryByTestId('maintenance-impact-preview')).toBeNull();
    setEnd('2027-01-20');
    const impact = await screen.findByTestId('maintenance-impact-preview');
    expect(impact.textContent).toContain('maintenance.impactReservations:2');
    expect(screen.getByText('maintenance.reservationsCancelledNow')).toBeTruthy();
    expect(impact.textContent).not.toContain('maintenance.impactSessions');
    expect(save().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('maintenance.acknowledge'));
    expect(save().disabled).toBe(false);
  });
});

describe('SiteMaintenanceTab with an empty date', () => {
  const clear = (label: string): void => {
    const date = screen.getByLabelText<HTMLInputElement>(label, { selector: 'input' });
    fireEvent.change(date, { target: { value: '' } });
    fireEvent.blur(date);
  };

  function renderTab(current: unknown): void {
    getMock.mockImplementation((url: string) => {
      if (url.endsWith('/maintenance/status')) return Promise.resolve({ current, upcoming: [] });
      if (url.includes('/station-preview')) return Promise.resolve([]);
      return Promise.resolve({ data: [], total: 0 });
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
  }

  it('keeps the edit form of a window whose end is cleared', async () => {
    renderTab(ACTIVE_WINDOW);
    fireEvent.click(await screen.findByRole('button', { name: /common\.edit/ }));
    clear('maintenance.endsAtLabel');
    expect(screen.getByText('maintenance.editingActive')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /common\.save/ }).disabled).toBe(
      true,
    );
  });

  it.each([
    ['has passed', '2021-01-01'],
    ['is before the start', '2019-01-01'],
  ])('says so at the end field of a running window when the new end %s', async (_name, day) => {
    renderTab({
      ...ACTIVE_WINDOW,
      plannedStartAt: '2020-01-01T10:00:00.000Z',
      plannedEndAt: '2099-01-01T10:00:00.000Z',
    });
    fireEvent.click(await screen.findByRole('button', { name: /common\.edit/ }));
    const save = () => screen.getByRole<HTMLButtonElement>('button', { name: /common\.save/ });
    await waitFor(() => {
      expect(screen.queryByText('validation.endAfterStart')).toBeNull();
    });
    const end = screen.getByLabelText<HTMLInputElement>('maintenance.endsAtLabel', {
      selector: 'input',
    });
    fireEvent.change(end, { target: { value: day } });
    fireEvent.blur(end);
    expect(screen.getByText('validation.endAfterStart')).toBeTruthy();
    expect(save().disabled).toBe(true);
  });

  it('says so at the end field of a new window that starts now', async () => {
    renderTab(null);
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    expect(screen.queryByText('validation.endAfterStart')).toBeNull();
    const end = screen.getByLabelText<HTMLInputElement>('maintenance.end', { selector: 'input' });
    fireEvent.change(end, { target: { value: '2021-01-01' } });
    fireEvent.blur(end);
    expect(screen.getByText('validation.endAfterStart')).toBeTruthy();
  });

  it('keeps the form of a new window whose end is cleared', async () => {
    renderTab(null);
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    clear('maintenance.end');
    expect(screen.getByLabelText('maintenance.sessionPolicy')).toBeTruthy();
  });
});

describe('SiteMaintenanceTab windows', () => {
  const PLANNED = { ...ACTIVE_WINDOW, id: 'mnt_2', status: 'scheduled' };

  function show(
    status: { current: unknown; upcoming: unknown[] },
    lists: (url: string) => unknown = () => ({ data: [], total: 0 }),
  ): void {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/maintenance/status')
          ? status
          : url.includes('/station-preview')
            ? []
            : lists(url),
      ),
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
  }

  it('shows the message as the stations show it, of the active and a planned window', async () => {
    const message = { customMessage: 'Closed: {{reason}}', displayMessage: 'Closed: Cable work' };
    show({
      current: { ...ACTIVE_WINDOW, ...message },
      upcoming: [{ ...PLANNED, ...message }],
    });
    expect(await screen.findAllByText('Closed: Cable work')).toHaveLength(2);
    expect(screen.queryByText(/\{\{reason\}\}/)).toBeNull();
  });

  it('shows a long reason in full in the list', async () => {
    const reason = 'The grid operator replaces the transformer of the whole street this week';
    show({ current: null, upcoming: [] }, (url) =>
      url.includes('/maintenance/events')
        ? { data: [{ ...ACTIVE_WINDOW, reason }], total: 1 }
        : { data: [], total: 0 },
    );
    const cell = (await screen.findByText(reason)).closest('td');
    expect(cell?.className).toContain('whitespace-normal');
    expect(cell?.className).not.toContain('truncate');
  });

  it('asks to end an active window and to cancel a planned one', async () => {
    postMock.mockResolvedValue({});
    show({ current: ACTIVE_WINDOW, upcoming: [PLANNED] });
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.endNow' }));
    let dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('maintenance.confirmEndTitle');
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.endNow' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenLastCalledWith({
        title: 'maintenance.endedToast',
        variant: 'success',
      });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'common.cancel' }));
    dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('maintenance.confirmCancelTitle');
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.confirm' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenLastCalledWith({
        title: 'maintenance.cancelledToast',
        variant: 'success',
      });
    });
  });

  it('starts the next window without the texts and choices of the one before', async () => {
    show({ current: null, upcoming: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.schedule' }));
    fireEvent.change(screen.getByLabelText('maintenance.customMessage'), {
      target: { value: 'Old message' },
    });
    fireEvent.change(screen.getByLabelText('maintenance.reason'), {
      target: { value: 'Old reason' },
    });
    fireEvent.change(screen.getByLabelText('maintenance.sessionPolicy'), {
      target: { value: 'stop_graceful' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'maintenance.schedule' }));
    const value = (label: string): string => screen.getByLabelText<HTMLInputElement>(label).value;
    expect(value('maintenance.customMessage')).toBe('');
    expect(value('maintenance.reason')).toBe('');
    expect(value('maintenance.sessionPolicy')).toBe('ignore');
  });

  it('counts and lists every station of the site, over more than one page', async () => {
    const all = Array.from({ length: 101 }, (_, i) => ({
      id: `sta_${String(i)}`,
      stationId: `CS-${String(i)}`,
    }));
    show({ current: { ...ACTIVE_WINDOW, affectedStationIds: null }, upcoming: [] }, (url) => {
      if (!url.startsWith('/v1/stations?')) return { data: [], total: 0 };
      const page = Number(new URL(url, 'http://x').searchParams.get('page'));
      return { data: all.slice((page - 1) * 100, page * 100), total: all.length };
    });
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.showStations' }));
    expect(await screen.findByText('CS-100')).toBeTruthy();
  });

  it('offers Retry when the station names cannot be read, never an internal id', async () => {
    let down = true;
    show({ current: ACTIVE_WINDOW, upcoming: [] }, (url) => {
      if (!url.startsWith('/v1/stations?')) return { data: [], total: 0 };
      if (down) return Promise.reject(new Error('down'));
      return { data: [{ id: 'sta_1', stationId: 'CS-1' }], total: 1 };
    });
    const link = await screen.findByRole('button', { name: 'maintenance.showStations' });
    // The names are read for an open list only.
    expect(getMock.mock.calls.some(([url]) => String(url).startsWith('/v1/stations?'))).toBe(false);
    fireEvent.click(link);
    const retry = await screen.findByRole('button', { name: 'common.retry' });
    expect(screen.queryByText('sta_1')).toBeNull();
    down = false;
    fireEvent.click(retry);
    expect(await screen.findByText('CS-1')).toBeTruthy();
  });

  describe('while a window is edited', () => {
    function edit(first: { current: unknown; upcoming: unknown[] }): {
      answer: (
        status: { current: unknown; upcoming: unknown[] },
        event?: () => Promise<unknown>,
      ) => Promise<void>;
    } {
      let status = first;
      let event = (): Promise<unknown> => Promise.reject(new Error('not asked'));
      getMock.mockImplementation((url: string) => {
        if (url.endsWith('/maintenance/status')) return Promise.resolve(status);
        if (url.endsWith('/maintenance/events/mnt_2')) return event();
        if (url.includes('/station-preview')) return Promise.resolve([]);
        return Promise.resolve({ data: [], total: 0 });
      });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <BrowserRouter>
            <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
          </BrowserRouter>
        </QueryClientProvider>,
      );
      return {
        answer: async (next, read) => {
          status = next;
          if (read != null) event = read;
          await client.invalidateQueries({ queryKey: ['maintenance', 'status'] });
        },
      };
    }
    const NONE = { current: null, upcoming: [] };
    const reason = (): HTMLInputElement | null =>
      screen.queryByLabelText<HTMLInputElement>('maintenance.reason', { selector: 'input' });
    async function type(): Promise<void> {
      fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
      fireEvent.change(reason() as HTMLInputElement, { target: { value: 'Typed' } });
    }

    it('keeps the form and what was typed when the planned window starts', async () => {
      const { answer } = edit({ current: null, upcoming: [PLANNED] });
      await type();
      expect(screen.getByText('maintenance.editingScheduled')).toBeTruthy();
      // Due, but the run that starts it is still to come: the status lists it nowhere.
      await answer(NONE, () => Promise.resolve(PLANNED));
      await waitFor(() => {
        expect(getMock).toHaveBeenCalledWith('/v1/sites/sit_1/maintenance/events/mnt_2');
      });
      expect(reason()?.value).toBe('Typed');
      await answer({ current: { ...PLANNED, status: 'active' }, upcoming: [] });
      expect(await screen.findByText('maintenance.editingActive')).toBeTruthy();
      expect(reason()?.value).toBe('Typed');
      expect(toastMock).not.toHaveBeenCalled();
    });

    it.each([
      ['ended', () => Promise.resolve({ ...PLANNED, status: 'cancelled' })],
      ['deleted', () => Promise.reject(new ApiError(404, null))],
    ])('closes the form with a message when the window was %s', async (_case, read) => {
      const { answer } = edit({ current: { ...PLANNED, status: 'active' }, upcoming: [] });
      await type();
      await answer(NONE, read);
      const note = (await screen.findByText('maintenance.endedWhileEditing')).closest(
        '[role="alert"]',
      );
      expect(reason()).toBeNull();
      // It stays, with no message beside it that goes away, until the user closes it.
      expect(toastMock).not.toHaveBeenCalled();
      await answer(NONE, read);
      expect(note?.isConnected).toBe(true);
      fireEvent.click(within(note as HTMLElement).getByRole('button', { name: 'common.dismiss' }));
      expect(screen.queryByText('maintenance.endedWhileEditing')).toBeNull();
    });

    it.each(['common.edit', 'maintenance.schedule'])(
      'takes the note away when the next form opens: %s',
      async (name) => {
        const { answer } = edit({ current: { ...PLANNED, status: 'active' }, upcoming: [] });
        await type();
        await answer({ current: null, upcoming: [{ ...PLANNED, id: 'mnt_3' }] }, () =>
          Promise.resolve({ ...PLANNED, status: 'cancelled' }),
        );
        await screen.findByText('maintenance.endedWhileEditing');
        fireEvent.click(screen.getByRole('button', { name }));
        expect(screen.queryByText('maintenance.endedWhileEditing')).toBeNull();
      },
    );

    it('keeps the form while the window cannot be read', async () => {
      const { answer } = edit({ current: { ...PLANNED, status: 'active' }, upcoming: [] });
      await type();
      await answer(NONE, () => Promise.reject(new ApiError(500, null)));
      await waitFor(() => {
        expect(getMock).toHaveBeenCalledWith('/v1/sites/sit_1/maintenance/events/mnt_2');
      });
      expect(reason()?.value).toBe('Typed');
    });
  });
});

describe('a window that another user changes while it is edited', () => {
  it('counts no station that left the site meanwhile', async () => {
    const listed = {
      id: 'sta_2',
      stationId: 'CS-2',
      isOnline: true,
      hasActiveSession: false,
      activeSessionCount: 0,
      upcomingReservationCount: 0,
    };
    const current = { ...ACTIVE_WINDOW, plannedEndAt: '2099-01-01T10:00:00.000Z' };
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/station-preview')
          ? [listed]
          : url.endsWith('/maintenance/status')
            ? { current, upcoming: [] }
            : { data: [], total: 0 },
      ),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
    await screen.findByText('CS-2');
    expect(screen.getByText(/maintenance\.selectedCount/).textContent).toBe(
      'maintenance.selectedCount:0',
    );
  });

  it('keeps their station and reason, and saves only what was edited here', async () => {
    const station = (id: string) => ({
      id,
      stationId: id,
      isOnline: true,
      hasActiveSession: false,
      activeSessionCount: 0,
      upcomingReservationCount: 0,
    });
    let current = { ...ACTIVE_WINDOW, plannedEndAt: '2099-01-01T10:00:00.000Z' };
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/station-preview')
          ? [station('sta_1'), station('sta_2')]
          : url.endsWith('/maintenance/status')
            ? { current, upcoming: [] }
            : { data: [], total: 0 },
      ),
    );
    patchMock.mockResolvedValue({});
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <SiteMaintenanceTab siteId="sit_1" timezone="UTC" />
        </BrowserRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
    const message = document.getElementById('edit-message') as HTMLTextAreaElement;
    fireEvent.change(message, { target: { value: 'Back at noon' } });
    current = { ...current, affectedStationIds: ['sta_1', 'sta_2'], reason: 'New cable' };
    await act(async () => {
      await client.invalidateQueries();
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(message.value).toBe('Back at noon');
    expect((document.getElementById('edit-reason') as HTMLInputElement).value).toBe('New cable');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/sites/sit_1/maintenance/events/mnt_1', {
        customMessage: 'Back at noon',
      });
    });
    expect(postMock).not.toHaveBeenCalled();
  });
});
