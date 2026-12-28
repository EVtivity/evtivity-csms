// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { emptyStep, type LimitCheckStep } from '@evtivity/lib/charging-limit-check';

const { getMock, postMock, patchMock, toastMock, permission } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  patchMock: vi.fn(),
  toastMock: vi.fn(),
  permission: {
    held: ['loadManagement:write'] as string[],
  },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import('@/lib/api')>()).ApiError,
  api: { get: getMock, post: postMock, patch: patchMock },
  getApiErrorCode: (err: unknown) => (err as { code?: string }).code ?? null,
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: (perm: string) => permission.held.includes(perm) };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { StationLimitCheckSection } from '../StationLimitCheckSection';

const BASE = '/v1/stations/sta_1/limit-checks';

const PLANNED = {
  evseId: 0,
  purpose: 'ChargingStationMaxProfile',
  stackLevel: 1,
  kind: 'Absolute' as const,
  unit: 'A' as const,
  limits: [64],
};

function step(id: LimitCheckStep['id'], state: LimitCheckStep['state']): LimitCheckStep {
  return { ...emptyStep(id), state };
}

function run(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'slc_1',
    stationId: 'sta_1',
    status: 'running',
    incompleteReason: null,
    ocppProtocol: 'ocpp1.6',
    firmwareVersion: '1.0',
    startedBy: null,
    startedAt: '2026-11-26T12:00:00.000Z',
    finishedAt: null,
    steps: [
      { ...step('settings', 'passed'), finishedAt: '2026-11-26T12:00:01.000Z' },
      { ...step('profiles', 'passed'), finishedAt: '2026-11-26T12:00:02.000Z' },
      { ...step('station_limit', 'pending'), planned: [PLANNED] },
      { ...step('station_limit_update', 'pending'), planned: [{ ...PLANNED, limits: [64, 32] }] },
      step('follows_change', 'pending'),
    ],
    awaitingConfirmation: true,
    pendingClears: [],
    result: null,
    appliedMethod: null,
    appliedBy: null,
    appliedAt: null,
    followState: 'pending',
    ...overrides,
  };
}

function mockApi(
  check: Record<string, unknown> | null,
  runningId: string | null,
  method: string | null = null,
  siteId: string | null = 'sit_1',
): void {
  getMock.mockImplementation((url: string) => {
    if (url === `${BASE}/status`) {
      return Promise.resolve({
        status: 'not_confirmed',
        method,
        checkId: null,
        appliedAt: null,
        appliedBy: null,
        followState: null,
        runningCheckId: runningId,
        pendingClears: 0,
        loadManagement: {
          enabled: false,
          onCircuit: false,
          siteId,
          siteName: null,
          circuitName: null,
        },
      });
    }
    if (url.startsWith(`${BASE}?`)) {
      return Promise.resolve({ data: check == null ? [] : [check], total: check == null ? 0 : 1 });
    }
    return Promise.resolve(check);
  });
}

function renderTab(
  props: Partial<{
    isOnline: boolean;
    ocppProtocol: string;
    perEvse: boolean;
    defaultsOnly: boolean;
  }> = {},
): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <StationLimitCheckSection
          stationId="sta_1"
          isOnline={props.isOnline ?? true}
          ocppProtocol={props.ocppProtocol ?? 'ocpp1.6'}
          perEvse={props.perEvse ?? false}
          defaultsOnly={props.defaultsOnly ?? false}
          timezone="UTC"
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.clearAllMocks();
  permission.held = ['loadManagement:write'];
});

const DONE = {
  status: 'completed',
  steps: [step('settings', 'passed'), step('connector_default_l0', 'passed')],
  result: {
    blindSpots: true,
    shape: 'connector_default_l0',
    method: 'evse_defaults_l0',
    pauseAccepted: true,
    provenUnits: ['A'],
    failures: [],
  },
};

describe('StationLimitCheckSection', () => {
  it('starts and runs the check with one click, without a shape choice', async () => {
    mockApi(null, null);
    postMock.mockResolvedValueOnce(run({}));
    postMock.mockResolvedValueOnce(run({ awaitingConfirmation: false }));
    renderTab();
    const start = await screen.findByRole('button', { name: 'limitCheck.start' });
    expect(await screen.findByText(/limitCheck\.notice16/)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(start);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(BASE, {});
      expect(postMock).toHaveBeenCalledWith(`${BASE}/slc_1/run`, { confirmUnchecked: false });
    });
  });

  it('shows a spinner before the starting line while the check starts', async () => {
    mockApi(run({ status: 'completed' }), null);
    postMock.mockResolvedValueOnce(run({}));
    postMock.mockReturnValueOnce(new Promise(() => undefined));
    renderTab();
    await screen.findByTestId('limit-check-run');
    expect(screen.queryByTestId('limit-check-starting')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'limitCheck.start' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(`${BASE}/slc_1/run`, { confirmUnchecked: false });
    });
    const line = await screen.findByTestId('limit-check-starting');
    expect(line.textContent).toBe('limitCheck.starting');
    // The shared ProgressLine: the brand spinner first, announced as a status.
    const spinner = line.querySelector('img');
    expect(spinner).not.toBeNull();
    expect(line.getAttribute('role')).toBe('status');
    expect(line.firstElementChild).toBe(spinner);
  });

  it('disables the start while the station is offline and hides it without the permission', async () => {
    mockApi(null, null);
    renderTab({ isOnline: false, ocppProtocol: 'ocpp2.1' });
    const start = await screen.findByRole('button', { name: 'limitCheck.start' });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/limitCheck\.notice16/)).toBeNull();
    cleanup();
    permission.held = ['smartCharging:write', 'loadManagement:read'];
    mockApi(null, null);
    renderTab();
    await screen.findByText('limitCheck.description');
    expect(screen.queryByRole('button', { name: 'limitCheck.start' })).toBeNull();
  });

  it('asks for the unchecked confirmation on a 1.6 station', async () => {
    mockApi(run({}), 'slc_1');
    postMock.mockResolvedValueOnce(run({}));
    postMock.mockRejectedValueOnce({ code: 'LIMIT_CHECK_CONFIRMATION_REQUIRED' });
    postMock.mockResolvedValueOnce(run({ awaitingConfirmation: false }));
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'limitCheck.start' }));
    const dialog = await screen.findByRole('dialog', { name: 'limitCheck.confirmUncheckedTitle' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'limitCheck.send' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(`${BASE}/slc_1/run`, { confirmUnchecked: true });
    });
    expect(toastMock).not.toHaveBeenCalled();
  });

  async function askUnchecked(answer: unknown): Promise<HTMLElement> {
    mockApi(run({}), 'slc_1');
    postMock.mockResolvedValueOnce(run({}));
    postMock.mockRejectedValueOnce({ code: 'LIMIT_CHECK_CONFIRMATION_REQUIRED' });
    postMock.mockImplementationOnce(() => answer);
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'limitCheck.start' }));
    return screen.findByRole('dialog', { name: 'limitCheck.confirmUncheckedTitle' });
  }

  it('closes the question on Send and says when the reply is lost', async () => {
    let fail: (err: Error) => void = () => undefined;
    const dialog = await askUnchecked(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'limitCheck.send' }));
    // Closed while the check runs, not only after its answer.
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'limitCheck.confirmUncheckedTitle' })).toBeNull();
    });
    expect(postMock).not.toHaveBeenCalledWith(`${BASE}/slc_1/cancel`, {});
    // The status is not polled, so only the reload after the error reads it again.
    const statusReads = () => getMock.mock.calls.filter(([url]) => url === `${BASE}/status`).length;
    const readsBefore = statusReads();
    fail(new ApiError(504, null));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'errors.networkError',
        variant: 'destructive',
      });
      expect(statusReads()).toBeGreaterThan(readsBefore);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    [
      'start',
      () => {
        mockApi(run(DONE), null);
        postMock.mockRejectedValueOnce(new ApiError(504, null));
      },
      async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'limitCheck.start' }));
      },
    ],
    [
      'cancel',
      () => {
        mockApi(run({}), 'slc_1');
        postMock.mockRejectedValueOnce(new ApiError(504, null));
      },
      async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'limitCheck.cancel' }));
      },
    ],
    [
      'pick of a method',
      () => {
        mockApi(run(DONE), null, 'evse_defaults_l0');
        patchMock.mockRejectedValueOnce(new ApiError(504, null));
      },
      async () => {
        fireEvent.click(await screen.findByTestId('limit-check-tab-l1'));
        fireEvent.click(await screen.findByTestId('limit-check-use-l1'));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'limitCheck.use' }));
      },
    ],
  ])('shows what is stored after the reply to the %s is lost', async (_name, prepare, act) => {
    prepare();
    renderTab();
    await screen.findByTestId('limit-check-run');
    const statusReads = () => getMock.mock.calls.filter(([url]) => url === `${BASE}/status`).length;
    const before = statusReads();
    await act();
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'errors.networkError',
        variant: 'destructive',
      });
      expect(statusReads()).toBeGreaterThan(before);
    });
  });

  it('says that a cancelled check still ends its step, and frees the start once it ended', async () => {
    mockApi(run({ awaitingConfirmation: false, cancelRequested: true }), 'slc_1');
    renderTab();
    expect(await screen.findByTestId('limit-check-cancelling')).toBeTruthy();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'limitCheck.cancel' });
    expect(button.disabled).toBe(true);
    cleanup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockApi(run({ awaitingConfirmation: false, status: 'cancelled' }), 'slc_1');
    renderTab();
    await screen.findByTestId('limit-check-run');
    mockApi(run({ awaitingConfirmation: false, status: 'cancelled' }), null);
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(screen.getByRole('button', { name: 'limitCheck.start' })).toBeTruthy();
  });

  it('frees the start when a check ended while an older run is on screen', async () => {
    const older = run({ id: 'slc_0', status: 'passed', startedAt: '2026-11-20T12:00:00.000Z' });
    const running = run({ awaitingConfirmation: false });
    const answer = (runningId: string | null, newest: Record<string, unknown>): void => {
      mockApi(newest, runningId);
      const others = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
      getMock.mockImplementation((url: string) => {
        if (url.startsWith(`${BASE}?`)) return Promise.resolve({ data: [newest, older], total: 2 });
        return url === `${BASE}/slc_0` ? Promise.resolve(older) : others(url);
      });
    };
    answer('slc_1', running);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderTab();
    await screen.findByRole('button', { name: 'limitCheck.cancel' });
    fireEvent.click(screen.getByTestId('limit-check-tab-history'));
    fireEvent.click(await screen.findByTestId('limit-check-row-slc_0'));
    fireEvent.click(screen.getByTestId('limit-check-tab-general'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(`${BASE}/slc_0`);
    });
    expect(screen.queryByRole('button', { name: 'limitCheck.start' })).toBeNull();
    const listReads = (): number =>
      getMock.mock.calls.filter(([url]) => String(url).startsWith(`${BASE}?`)).length;
    const before = listReads();
    answer(null, run({ status: 'passed' }));
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(screen.getByRole('button', { name: 'limitCheck.start' })).toBeTruthy();
    // The list reads the result of the check that ended.
    await waitFor(() => {
      expect(listReads()).toBeGreaterThan(before);
    });
  });

  it('is starting from the click until the run shows, then runs, then cancels', async () => {
    mockApi(null, null);
    const reply = (): { promise: Promise<unknown>; answer: (value: unknown) => void } => {
      let answer: (value: unknown) => void = () => undefined;
      const promise = new Promise((resolve) => {
        answer = resolve;
      });
      return { promise, answer };
    };
    const created = reply();
    const sent = reply();
    const cancelled = reply();
    postMock.mockReturnValueOnce(created.promise);
    postMock.mockReturnValueOnce(sent.promise);
    postMock.mockReturnValueOnce(cancelled.promise);
    renderTab();
    const startButton = (): HTMLButtonElement | null =>
      screen.queryByRole<HTMLButtonElement>('button', { name: 'limitCheck.start' });
    fireEvent.click(await screen.findByRole('button', { name: 'limitCheck.start' }));
    // No run exists yet: the page says so all the same and takes no second click.
    expect(await screen.findByTestId('limit-check-starting')).toBeTruthy();
    expect(startButton()?.disabled).toBe(true);
    // The run is there, its start is not confirmed yet: still starting. The slow
    // status read (runningCheckId null) never turns the button on again.
    mockApi(run({ awaitingConfirmation: false }), null);
    created.answer(run({}));
    expect(await screen.findByTestId('limit-check-run')).toBeTruthy();
    expect(screen.getByTestId('limit-check-starting')).toBeTruthy();
    expect(startButton()?.disabled).toBe(true);
    sent.answer(run({ awaitingConfirmation: false }));
    await waitFor(() => {
      expect(screen.queryByTestId('limit-check-starting')).toBeNull();
    });
    expect(startButton()).toBeNull();
    // Cancelling shows from the click, not from the next read of the run.
    fireEvent.click(screen.getByRole('button', { name: 'limitCheck.cancel' }));
    expect(await screen.findByTestId('limit-check-cancelling')).toBeTruthy();
    mockApi(run({ awaitingConfirmation: false, cancelRequested: true }), 'slc_1');
    cancelled.answer(run({ awaitingConfirmation: false, cancelRequested: true }));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(`${BASE}/status`);
    });
    expect(screen.getByTestId('limit-check-cancelling')).toBeTruthy();
    expect(screen.queryByTestId('limit-check-starting')).toBeNull();
  });

  it('says that it cancels while the start still waits for its reply', async () => {
    mockApi(run({}), 'slc_1');
    postMock.mockResolvedValueOnce(run({}));
    postMock.mockReturnValue(new Promise(() => undefined));
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'limitCheck.start' }));
    await screen.findByTestId('limit-check-starting');
    fireEvent.click(await screen.findByRole('button', { name: 'limitCheck.cancel' }));
    expect(await screen.findByTestId('limit-check-cancelling')).toBeTruthy();
    expect(screen.queryByTestId('limit-check-starting')).toBeNull();
  });

  it('marks the chosen row of the history and names a past method the same after a new balancing', async () => {
    const past = run({
      status: 'completed',
      result: { shape: 'station_limit', method: 'station_max', provenUnits: [], failures: [] },
      appliedMethod: 'station_max',
      appliedAt: '2026-11-26T12:05:00.000Z',
    });
    const cells = async (perEvse: boolean): Promise<string[]> => {
      mockApi(past, null);
      renderTab({ perEvse, ocppProtocol: 'ocpp2.1' });
      fireEvent.click(await screen.findByTestId('limit-check-tab-history'));
      const row = await screen.findByTestId('limit-check-row-slc_1');
      // The shared table colors the row by data-state.
      expect(row.getAttribute('data-state')).toBe('selected');
      const text = within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent);
      cleanup();
      return text;
    };
    const station = await cells(false);
    // The run was made with OCPP 1.6, whatever the station speaks now.
    expect(station[2]).toBe('ChargePointMaxProfile');
    expect(await cells(true)).toEqual(station);
  });

  it('ends the check when the question is cancelled', async () => {
    const dialog = await askUnchecked(Promise.resolve(run({ status: 'cancelled' })));
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(`${BASE}/slc_1/cancel`, {});
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(postMock).not.toHaveBeenCalledWith(`${BASE}/slc_1/run`, { confirmUnchecked: true });
  });

  it('gives a method one state on General and on its tab', async () => {
    mockApi(
      run({
        ...DONE,
        steps: [
          step('settings', 'passed'),
          step('station_limit', 'passed'),
          {
            ...step('station_limit_update', 'failed'),
            summary: { code: 'not_replaced', params: { failed: 1, count: 1 } },
          },
          step('connector_default_l0', 'passed'),
        ],
      }),
      null,
    );
    renderTab();
    const row = await screen.findByTestId('limit-check-step-station_limit');
    expect(within(row).getByText('limitCheck.states.failed')).toBeTruthy();
    expect(within(row).queryByText('limitCheck.states.passed')).toBeNull();
    expect(within(row).getByText('limitCheck.summary.not_replaced')).toBeTruthy();
    expect(screen.getByTestId('limit-check-state-station').textContent).toBe(
      'limitCheck.states.failed',
    );
  });

  it('offers no Whole-Station Limit where the station takes EVSE Default Limits only', async () => {
    mockApi(run(DONE), null, 'evse_defaults_l0');
    renderTab({ perEvse: true, defaultsOnly: true });
    fireEvent.click(await screen.findByTestId('limit-check-tab-station'));
    expect(await screen.findByText('errors.LOAD_LIMIT_METHOD_NEEDS_STATION_MODE')).toBeTruthy();
    expect(screen.queryByTestId('limit-check-use-station')).toBeNull();
    fireEvent.click(screen.getByTestId('limit-check-tab-l1'));
    expect(await screen.findByTestId('limit-check-use-l1')).toBeTruthy();
  });

  it('shows the general steps while the check runs, and each method on its tab', async () => {
    mockApi(run({ awaitingConfirmation: false }), 'slc_1');
    renderTab();
    expect(await screen.findByTestId('limit-check-step-settings')).toBeTruthy();
    expect(screen.queryByTestId('limit-check-step-station_limit')).toBeNull();
    expect(screen.queryByText('limitCheck.progress')).toBeNull();
    expect(screen.queryByText('limitCheck.starting')).toBeNull();
    expect(
      within(screen.getByTestId('limit-check-tab-l1')).getByText('limitCheck.notRun'),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId('limit-check-tab-station'));
    expect(await screen.findByTestId('limit-check-step-station_limit')).toBeTruthy();
  });

  it('keeps the OCPP command results collapsed under the visible one-line result', async () => {
    const evse = {
      evseId: 1,
      limit: 32,
      unit: 'A',
      profileId: 1_000_003_001,
      request: { evseId: 1 },
      reply: { status: 'Rejected' },
      reasonCode: null,
      composite: null,
      clear: { reply: { status: 'Unknown' } },
      outcome: 'failed',
      problem: 'rejected',
    };
    mockApi(
      run({
        awaitingConfirmation: false,
        steps: [
          {
            ...step('connector_default_l1', 'failed'),
            summary: { code: 'rejected', params: { failed: 1, count: 1 } },
            conflicts: [
              {
                source: 'known_profile',
                evseId: 1,
                profileId: 1_000_000_002,
                purpose: 'TxDefaultProfile',
                stackLevel: 0,
                limit: null,
              },
            ],
            evses: [evse],
          },
        ],
      }),
      'slc_1',
    );
    renderTab();
    fireEvent.click(screen.getByTestId('limit-check-tab-l1'));
    const row = await screen.findByTestId('limit-check-step-connector_default_l1');
    expect(within(row).getByTestId('limit-check-step-summary').textContent).toBe(
      'limitCheck.summary.rejected',
    );
    const toggle = within(row).getByRole('button', { name: /limitCheck\.details/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(row).queryByText('limitCheck.conflictNotes.known_profile')).toBeNull();
    expect(within(row).queryByTestId('json-detail')).toBeNull();
    fireEvent.click(toggle);
    expect(within(row).getByText('limitCheck.conflictNotes.known_profile')).toBeTruthy();
    expect(within(row).getByText('limitCheck.columns.profile')).toBeTruthy();
    expect(within(row).getByTestId('json-detail')).toBeTruthy();
    expect(screen.queryByTestId('limit-check-confirmation')).toBeNull();
  });

  it('shows a step state an earlier release wrote as pending', async () => {
    mockApi(
      run({
        awaitingConfirmation: false,
        steps: [
          {
            ...step('station_limit', 'pending'),
            state: 'awaiting_send' as LimitCheckStep['state'],
            summary: { code: 'awaiting_send', params: {} },
          },
        ],
      }),
      'slc_1',
    );
    renderTab();
    fireEvent.click(screen.getByTestId('limit-check-tab-station'));
    const row = await screen.findByTestId('limit-check-step-station_limit');
    expect(within(row).getByText('limitCheck.states.pending')).toBeTruthy();
    expect(within(row).getByText('limitCheck.summary.pending')).toBeTruthy();
  });

  it('lists the failed and skipped methods after the general steps, as summaries', async () => {
    mockApi(
      run({
        awaitingConfirmation: false,
        steps: [
          step('settings', 'passed'),
          {
            ...step('profiles', 'passed'),
            conflicts: [
              {
                source: 'known_profile',
                evseId: 1,
                profileId: 1_000_000_002,
                purpose: 'TxDefaultProfile',
                stackLevel: 0,
                limit: null,
              },
            ],
          },
          {
            ...step('connector_default_l1', 'failed'),
            summary: { code: 'rejected', params: { failed: 1, count: 1 } },
            evses: [
              {
                evseId: 1,
                limit: 32,
                unit: 'A',
                profileId: 1_000_003_001,
                request: { evseId: 1 },
                reply: { status: 'Rejected' },
                reasonCode: null,
                composite: null,
                clear: null,
                outcome: 'failed',
                problem: 'rejected',
              },
            ],
          },
          step('connector_default_l0', 'passed'),
          {
            ...step('station_limit', 'skipped'),
            summary: { code: 'skipped_earlier_shape', params: {} },
          },
        ],
      }),
      'slc_1',
    );
    renderTab();
    const runBox = await screen.findByTestId('limit-check-run');
    const records = runBox.querySelectorAll('li[data-testid^="limit-check-step-"]');
    expect(records).toHaveLength(4);
    expect(records[0]?.getAttribute('data-testid')).toBe('limit-check-step-settings');
    expect(records[1]?.getAttribute('data-testid')).toBe('limit-check-step-profiles');
    expect(records[2]?.getAttribute('data-testid')).toBe('limit-check-step-station_limit');
    expect(within(records[2] as HTMLElement).getByText('limitCheck.states.skipped')).toBeTruthy();
    expect(records[3]?.getAttribute('data-testid')).toBe('limit-check-step-connector_default_l1');
    expect(within(records[3] as HTMLElement).getByText('limitCheck.states.failed')).toBeTruthy();
    expect(
      runBox.querySelector('[data-testid="limit-check-step-connector_default_l0"]'),
    ).toBeNull();
    for (const record of records) {
      expect(
        within(record as HTMLElement).queryByRole('button', { name: /limitCheck\.details/ }),
      ).toBeNull();
    }
  });

  it('lists a method in conflict on the General tab with its summary', async () => {
    mockApi(
      run({
        awaitingConfirmation: false,
        steps: [
          step('settings', 'passed'),
          step('profiles', 'passed'),
          {
            ...step('station_limit', 'conflict'),
            summary: { code: 'replaced_with_conflicts', params: { count: 2 } },
          },
          step('connector_default_l1', 'passed'),
        ],
      }),
      'slc_1',
    );
    renderTab();
    const runBox = await screen.findByTestId('limit-check-run');
    const record = runBox.querySelector('li[data-testid="limit-check-step-station_limit"]');
    expect(record).not.toBeNull();
    expect(within(record as HTMLElement).getByText('limitCheck.states.conflict')).toBeTruthy();
    expect(
      within(record as HTMLElement).getByTestId('limit-check-step-summary').textContent,
    ).toContain('limitCheck.summary.replaced_with_conflicts');
  });

  it('shows the skipped sub-steps of a method with the method state', async () => {
    mockApi(
      run({
        awaitingConfirmation: false,
        steps: [
          step('settings', 'passed'),
          {
            ...step('connector_default_l1', 'failed'),
            summary: { code: 'rejected', params: { failed: 1, count: 1 } },
          },
          {
            ...step('connector_default_l1_update', 'skipped'),
            summary: { code: 'skipped_not_accepted', params: {} },
          },
          {
            ...step('connector_default_l1_pause', 'skipped'),
            summary: { code: 'skipped_not_passed', params: {} },
          },
          step('connector_default_l0', 'passed'),
          {
            ...step('connector_default_l0_update', 'skipped'),
            summary: { code: 'skipped_lm_holds_slot', params: {} },
          },
          {
            ...step('connector_default_l0_pause', 'skipped'),
            summary: { code: 'skipped_lm_holds_slot', params: {} },
          },
          step('station_limit', 'skipped'),
          {
            ...step('station_limit_update', 'skipped'),
            summary: { code: 'skipped_earlier_shape', params: {} },
          },
        ],
      }),
      'slc_1',
    );
    renderTab();
    await screen.findByTestId('limit-check-tab-l1');
    fireEvent.click(screen.getByTestId('limit-check-tab-l1'));
    const l1Update = await screen.findByTestId('limit-check-step-connector_default_l1_update');
    expect(within(l1Update).getByText('limitCheck.states.failed')).toBeTruthy();
    expect(within(l1Update).getByText('limitCheck.summary.skipped_not_accepted')).toBeTruthy();
    const l1Pause = screen.getByTestId('limit-check-step-connector_default_l1_pause');
    expect(within(l1Pause).getByText('limitCheck.states.failed')).toBeTruthy();
    fireEvent.click(screen.getByTestId('limit-check-tab-l0'));
    const l0Update = await screen.findByTestId('limit-check-step-connector_default_l0_update');
    expect(within(l0Update).getByText('limitCheck.states.passed')).toBeTruthy();
    expect(within(l0Update).getByText('limitCheck.summary.skipped_lm_holds_slot')).toBeTruthy();
    const l0Pause = screen.getByTestId('limit-check-step-connector_default_l0_pause');
    expect(within(l0Pause).getByText('limitCheck.states.passed')).toBeTruthy();
    fireEvent.click(screen.getByTestId('limit-check-tab-station'));
    const stationUpdate = await screen.findByTestId('limit-check-step-station_limit_update');
    expect(within(stationUpdate).getByText('limitCheck.states.skipped')).toBeTruthy();
  });

  it('names the method tabs by the OCPP profiles of the station protocol and balancing', async () => {
    mockApi(run(DONE), null);
    renderTab({ ocppProtocol: 'ocpp2.1' });
    expect((await screen.findByTestId('limit-check-tab-station')).textContent).toContain(
      'ChargingStationMaxProfile',
    );
    cleanup();
    renderTab();
    expect((await screen.findByTestId('limit-check-tab-station')).textContent).toContain(
      'ChargePointMaxProfile',
    );
    expect(screen.getByTestId('limit-check-tab-l1').textContent).toContain(
      'loadManagement.limitMethodTxDefault',
    );
    cleanup();
    renderTab({ perEvse: true });
    expect((await screen.findByTestId('limit-check-tab-station')).textContent).toContain(
      'loadManagement.limitMethodPerEvse',
    );
  });

  it('shows the one passed method and no Apply', async () => {
    mockApi(run(DONE), null);
    renderTab();
    const passed = await screen.findByTestId('limit-check-result');
    expect(within(passed).getByText('loadManagement.limitMethodTxDefault')).toBeTruthy();
    expect(within(passed).getByText('limitCheck.states.passed')).toBeTruthy();
    expect(within(passed).getByText('limitCheck.pauseYes')).toBeTruthy();
    expect(within(passed).getByText('limitCheck.currentMethodNote')).toBeTruthy();
    expect(screen.queryByTestId('limit-check-apply')).toBeNull();
  });

  it('shows no extra warning when the station uses a method the check failed', async () => {
    mockApi(
      run({
        ...DONE,
        steps: [
          step('settings', 'passed'),
          {
            ...step('connector_default_l1', 'failed'),
            summary: { code: 'rejected', params: { failed: 1, count: 1 } },
          },
          step('connector_default_l0', 'passed'),
        ],
      }),
      null,
      'evse_defaults_l1',
    );
    renderTab();
    await screen.findByTestId('limit-check-results');
    expect(screen.queryByText(/limitCheck\.currentMethodFailed/)).toBeNull();
    expect(screen.getByTestId('limit-check-tab-l1').textContent).toContain(
      'limitCheck.states.failed',
    );
  });

  it('ties the results to the current method of the station', async () => {
    mockApi(
      run({
        ...DONE,
        steps: [
          step('settings', 'passed'),
          step('connector_default_l1', 'passed'),
          step('connector_default_l0', 'passed'),
        ],
      }),
      null,
      'evse_defaults_l1',
    );
    renderTab();
    const passed = await screen.findByTestId('limit-check-result');
    expect(within(passed).getByText('limitCheck.currentMethodNote')).toBeTruthy();
    fireEvent.click(screen.getByTestId('limit-check-tab-l1'));
    await waitFor(() => {
      expect(screen.getByTestId('limit-check-current-l1')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('limit-check-tab-l0'));
    await waitFor(() => {
      expect(screen.getByTestId('limit-check-use-l0')).toBeTruthy();
      expect(screen.queryByTestId('limit-check-current-l0')).toBeNull();
    });
  });

  it('marks a method tab Failed when any of its steps failed', async () => {
    mockApi(
      run({
        awaitingConfirmation: false,
        steps: [
          step('settings', 'passed'),
          step('profiles', 'passed'),
          step('connector_default_l1', 'passed'),
          {
            ...step('connector_default_l1_update', 'failed'),
            summary: { code: 'rejected', params: { failed: 1, count: 1 } },
          },
          step('connector_default_l1_pause', 'skipped'),
        ],
      }),
      'slc_1',
    );
    renderTab();
    expect(
      await within(screen.getByTestId('limit-check-tab-l1')).findByText('limitCheck.states.failed'),
    ).toBeTruthy();
  });

  it('shows the history on its own tab', async () => {
    mockApi(run({}), 'slc_1');
    renderTab();
    fireEvent.click(screen.getByTestId('limit-check-tab-history'));
    expect(await screen.findByRole('heading', { name: 'limitCheck.history' })).toBeTruthy();
    expect(await screen.findByText('limitCheck.columns.started')).toBeTruthy();
  });

  it('shows the state badge on each method tab label', async () => {
    mockApi(
      run({
        awaitingConfirmation: false,
        steps: [
          step('settings', 'passed'),
          step('profiles', 'passed'),
          step('connector_default_l1', 'passed'),
          step('connector_default_l0', 'failed'),
          step('station_limit', 'pending'),
        ],
      }),
      'slc_1',
      'evse_defaults_l0',
    );
    renderTab();
    expect(
      await within(screen.getByTestId('limit-check-tab-l1')).findByText('limitCheck.states.passed'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('limit-check-tab-l0')).getByText('limitCheck.states.failed'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('limit-check-tab-station')).getByText('limitCheck.states.pending'),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId('limit-check-tab-l0'));
    await waitFor(() => {
      expect(screen.getAllByText('limitCheck.currentMethodBadge').length).toBeGreaterThan(0);
    });
  });

  it('changes the limit method from a method tab', async () => {
    mockApi(run(DONE), null, 'evse_defaults_l0');
    patchMock.mockResolvedValue(run({}));
    renderTab();
    fireEvent.click(screen.getByTestId('limit-check-tab-l1'));
    fireEvent.click(await screen.findByTestId('limit-check-use-l1'));
    const dialog = await screen.findByRole('dialog', { name: 'limitCheck.applyTitle' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'limitCheck.use' }));
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/sites/sit_1/stations/sta_1/load-limit-method', {
        method: 'evse_defaults_l1',
      });
    });
    // The newest run on General shows the switch-over.
    await waitFor(() => {
      expect(screen.getByTestId('limit-check-tab-general').getAttribute('aria-selected')).toBe(
        'true',
      );
    });
  });

  it('keeps showing the newest check while the history turns its pages', async () => {
    mockApi(run(DONE), null, 'evse_defaults_l0');
    const answer = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
    getMock.mockImplementation((url: string): Promise<unknown> => {
      if (!url.startsWith(`${BASE}?`)) return answer(url);
      const row = url.includes('page=2') ? run({ ...DONE, id: 'slc_old' }) : run(DONE);
      return Promise.resolve({ data: [row], total: 500 });
    });
    renderTab();
    fireEvent.click(screen.getByTestId('limit-check-tab-history'));
    const newest = await screen.findByTestId('limit-check-row-slc_1');
    expect(newest.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(await screen.findByRole('button', { name: /next/i }));
    const old = await screen.findByTestId('limit-check-row-slc_old');
    expect(old.getAttribute('aria-selected')).toBe('false');
    expect(getMock.mock.calls.map((c) => String(c[0]))).not.toContain(`${BASE}/slc_old`);
  });

  it('goes back to the newest run after a pick on a later history page', async () => {
    mockApi(run(DONE), null, 'evse_defaults_l0');
    const answer = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
    getMock.mockImplementation((url: string) =>
      url.startsWith(`${BASE}?`) ? Promise.resolve({ data: [run(DONE)], total: 500 }) : answer(url),
    );
    patchMock.mockResolvedValue({});
    renderTab();
    const lastList = (): string =>
      getMock.mock.calls
        .map((c) => String(c[0]))
        .filter((u) => u.startsWith(`${BASE}?`))
        .at(-1) ?? '';
    fireEvent.click(screen.getByTestId('limit-check-tab-history'));
    fireEvent.click(await screen.findByRole('button', { name: /next/i }));
    await waitFor(() => {
      expect(lastList()).toContain('page=2');
    });
    fireEvent.click(screen.getByTestId('limit-check-tab-l1'));
    fireEvent.click(await screen.findByTestId('limit-check-use-l1'));
    const dialog = await screen.findByRole('dialog', { name: 'limitCheck.applyTitle' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'limitCheck.use' }));
    await waitFor(() => {
      expect(lastList()).toContain('page=1');
    });
  });

  it('asks again while limits are on their way, not while load management is off', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const reads = async (managed: boolean): Promise<number> => {
        const switchOver = {
          managed,
          method: 'station_max',
          newLimits: null,
          oldLimitsWaiting: 0,
          done: false,
        };
        mockApi(run({ ...DONE, appliedMethod: 'station_max', switchOver }), null);
        renderTab();
        await screen.findByTestId('limit-check-switch-over');
        getMock.mockClear();
        await vi.advanceTimersByTimeAsync(6_500);
        const n = getMock.mock.calls.filter((c) => c[0] === `${BASE}/slc_1`).length;
        cleanup();
        return n;
      };
      expect(await reads(false)).toBe(0);
      expect(await reads(true)).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the picked method and its time in the history', async () => {
    mockApi(
      run({ ...DONE, appliedMethod: 'evse_defaults_l1', appliedAt: '2026-11-26T11:00:00.000Z' }),
      null,
    );
    renderTab();
    fireEvent.click(screen.getByTestId('limit-check-tab-history'));
    expect(await screen.findByText(/^limitCheck\.appliedAt/)).toBeTruthy();
  });

  it('offers no other method while a check runs', async () => {
    mockApi(run({}), 'slc_1');
    renderTab();
    fireEvent.click(screen.getByTestId('limit-check-tab-l1'));
    expect((await screen.findByTestId('limit-check-use-l1')).hasAttribute('disabled')).toBe(true);
  });

  it('offers no Send, method change or Cancel without loadManagement:write', async () => {
    permission.held = ['loadManagement:read', 'smartCharging:write'];
    mockApi(run({}), 'slc_1');
    renderTab();
    await screen.findByTestId('limit-check-step-settings');
    expect(screen.queryByRole('button', { name: 'limitCheck.send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'limitCheck.cancel' })).toBeNull();
    fireEvent.click(screen.getByTestId('limit-check-tab-l1'));
    expect(screen.queryByTestId('limit-check-use-l1')).toBeNull();
    expect(screen.queryByTestId('limit-check-current-l1')).toBeNull();
    cleanup();
    mockApi(run(DONE), null);
    renderTab();
    await screen.findByTestId('limit-check-result');
    expect(screen.queryByTestId('limit-check-apply')).toBeNull();
    fireEvent.click(screen.getByTestId('limit-check-tab-l0'));
    expect(screen.queryByTestId('limit-check-use-l0')).toBeNull();
  });

  it('shows no result when no shape passed', async () => {
    mockApi(
      run({ ...DONE, result: { ...DONE.result, shape: null, method: null, pauseAccepted: null } }),
      null,
    );
    renderTab();
    expect(await screen.findByText('limitCheck.noShapePassed')).toBeTruthy();
    expect(screen.queryByTestId('limit-check-result')).toBeNull();
  });

  it('shows the switch-over of an applied method with each EVSE that refused', async () => {
    mockApi(
      run({
        ...DONE,
        appliedMethod: 'evse_defaults_l0',
        switchOver: {
          managed: true,
          method: 'evse_defaults_l0',
          newLimits: {
            kind: 'evse_defaults',
            inForce: 1,
            total: 2,
            problems: [{ evseId: 2, reason: 'refused' }],
          },
          oldLimitsWaiting: 1,
          done: false,
        },
      }),
      null,
    );
    renderTab();
    const box = await screen.findByTestId('limit-check-switch-over');
    expect(within(box).getByText('limitCheck.switchOver.newEvses')).toBeTruthy();
    expect(within(box).getByText('limitCheck.switchOver.oldWaiting')).toBeTruthy();
    expect(within(box).getByText('limitCheck.switchOver.evseProblem.refused')).toBeTruthy();
  });
});
