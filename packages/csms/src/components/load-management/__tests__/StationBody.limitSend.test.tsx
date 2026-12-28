// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { act, useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import type { CircuitStationStatus } from '../CircuitStationTable';
import { InfrastructureDetail } from '../InfrastructureDetail';
import { hierarchyWithStation } from '@/__tests__/helpers/load-management-tree';
import { LIMIT_SEND_POLL_MS, LIMIT_SEND_TIMEOUT_MS, limitsSettled } from '../use-limit-send-wait';

const BEFORE = '2026-12-01T10:00:00.000Z';
const AFTER = '2026-12-01T10:00:20.000Z';

const STATION: CircuitStationStatus = {
  id: 'sta_one',
  stationId: 'CS-ONE',
  currentDrawKw: 0,
  allocatedLimitKw: 11,
  maxPowerKw: 22,
  loadPriority: 5,
  loadMinPowerKw: null,
  rateUnit: 'A',
  isOnline: true,
  hasActiveSession: false,
  balancingMode: 'station',
  limitAppliedAt: BEFORE,
  limitRecords: { kind: 'station_limit', records: [{ evseNumber: 0, status: 'accepted' }] },
};

let setStation: (s: CircuitStationStatus) => void = () => undefined;

function Harness(): React.JSX.Element {
  const [station, set] = useState(STATION);
  setStation = set;
  return (
    <InfrastructureDetail
      siteId="sit_one"
      selection={{ kind: 'station', id: station.id }}
      hierarchy={hierarchyWithStation(station)}
      stations={[station]}
      transformers={[]}
      canWrite
      strategy="equal_share"
      onRefresh={() => undefined}
      onSelect={() => undefined}
    />
  );
}

function renderPane(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return client;
}

function deferred(): { promise: Promise<unknown>; resolve: (v: unknown) => void } {
  let resolve: (v: unknown) => void = () => undefined;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.clearAllMocks();
});

describe('station pane Save of the limit method', () => {
  it('shows the button spinner while saving, the section spinner until the records settle', async () => {
    const put = deferred();
    apiMock.put.mockReturnValue(put.promise);
    renderPane();
    const save = screen.getByRole('button', { name: 'common.save' });
    fireEvent.click(save);
    await waitFor(() => {
      expect(within(save).getByTestId('button-spinner')).toBeTruthy();
    });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('limit-send-waiting')).toBeNull();

    await act(async () => {
      put.resolve({});
      await put.promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId('limit-send-waiting')).toBeTruthy();
    });
    expect(screen.getByText('loadManagement.sendingLimits')).toBeTruthy();

    // Sent after the save but still waiting for the station's reply.
    act(() => {
      setStation({
        ...STATION,
        limitAppliedAt: AFTER,
        limitRecords: { kind: 'station_limit', records: [{ evseNumber: 0, status: 'awaiting' }] },
      });
    });
    expect(screen.getByTestId('limit-send-waiting')).toBeTruthy();

    act(() => {
      setStation({ ...STATION, limitAppliedAt: AFTER });
    });
    await waitFor(() => {
      expect(screen.queryByTestId('limit-send-waiting')).toBeNull();
    });
    expect(screen.queryByTestId('limit-send-timed-out')).toBeNull();
  });

  it('reloads the reply every 2 s and shows the still-on-its-way note after 60 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    apiMock.put.mockResolvedValue({});
    const client = renderPane();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(screen.getByTestId('limit-send-waiting')).toBeTruthy();
    });
    invalidate.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIMIT_SEND_POLL_MS * 2);
    });
    expect(
      invalidate.mock.calls.filter(
        ([f]) => JSON.stringify(f?.queryKey) === '["sites","sit_one","load-management"]',
      ).length,
    ).toBeGreaterThanOrEqual(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIMIT_SEND_TIMEOUT_MS);
    });
    expect(screen.queryByTestId('limit-send-waiting')).toBeNull();
    expect(screen.getByTestId('limit-send-timed-out').textContent).toBe(
      'loadManagement.limitsStillSending',
    );
    invalidate.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIMIT_SEND_POLL_MS * 2);
    });
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe('limitsSettled', () => {
  const wait = { kind: 'evse_defaults' as const, previousAppliedAt: BEFORE };
  const settledDefaults: CircuitStationStatus = {
    ...STATION,
    limitAppliedAt: AFTER,
    limitRecords: {
      kind: 'evse_defaults',
      records: [
        { evseNumber: 1, status: 'accepted' },
        { evseNumber: 2, status: 'refused' },
        { evseNumber: 3, status: 'lost' },
      ],
    },
  };

  it('needs a send after the save, the records of the saved method and every reply', () => {
    expect(limitsSettled(settledDefaults, wait)).toBe(true);
    expect(limitsSettled({ ...settledDefaults, limitAppliedAt: BEFORE }, wait)).toBe(false);
    expect(limitsSettled({ ...settledDefaults, limitAppliedAt: null }, wait)).toBe(false);
    expect(
      limitsSettled({ ...settledDefaults, limitRecords: STATION.limitRecords ?? null }, wait),
    ).toBe(false);
    expect(
      limitsSettled(
        {
          ...settledDefaults,
          limitRecords: { kind: 'evse_defaults', records: [{ evseNumber: 1, status: 'unknown' }] },
        },
        wait,
      ),
    ).toBe(false);
    expect(
      limitsSettled(
        { ...settledDefaults, limitRecords: { kind: 'evse_defaults', records: [] } },
        wait,
      ),
    ).toBe(false);
  });
});
