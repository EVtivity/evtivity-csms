// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

interface MockSubscription {
  unsubscribe: () => Promise<void>;
}
type SubscribeFn = (channel: string, cb: (raw: string) => void) => Promise<MockSubscription>;

const { publishMock, subscribeMock, executeMock } = vi.hoisted(() => ({
  publishMock: vi.fn(async (_channel: string, _payload: string): Promise<void> => undefined),
  subscribeMock: vi.fn<SubscribeFn>(),
  executeMock: vi.fn(),
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({ publish: publishMock, subscribe: subscribeMock }),
}));

vi.mock('@evtivity/database', () => ({
  db: { execute: executeMock },
}));

vi.mock('drizzle-orm', () => ({
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
    { raw: vi.fn() },
  ),
}));

import {
  cachedStatusUnlessNewer,
  reportedSince,
  triggerAndWaitForStatus,
} from '../lib/station-status-check.js';
import { getCachedConnectorStatus, setCachedConnectorStatus } from '../lib/rate-limiters.js';

const unsubscribeMock = vi.fn(async () => undefined);

beforeEach(() => {
  vi.clearAllMocks();
  unsubscribeMock.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('triggerAndWaitForStatus', () => {
  function makeRow(status: string, updatedAt: string): { status: string; updated_at: string } {
    return { status, updated_at: updatedAt };
  }

  it('returns Connector not found when the before-row is missing', async () => {
    executeMock.mockResolvedValueOnce([]); // before SELECT
    const result = await triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp1.6');
    expect(result).toEqual({ status: null, errorCode: 'CONNECTOR_NOT_FOUND', observedAt: null });
  });

  it('returns an error when the command fails (no station response)', async () => {
    executeMock.mockResolvedValueOnce([makeRow('Available', '2026-06-04T00:00:00Z')]);
    subscribeMock.mockImplementation(async (_c: string, _cb: (raw: string) => void) => {
      // Never deliver a matching result; force the inner timeout path quickly.
      return { unsubscribe: unsubscribeMock };
    });
    vi.useFakeTimers();
    const promise = triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp1.6');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(35_000);
    const result = await promise;
    expect(result).toEqual({
      status: null,
      errorCode: 'STATION_TIMEOUT',
      observedAt: '2026-06-04T00:00:00Z',
    });
  });

  it('returns an error when the station rejects the status check', async () => {
    executeMock.mockResolvedValueOnce([makeRow('Available', '2026-06-04T00:00:00Z')]);
    const ref: { handler: ((raw: string) => void) | null } = { handler: null };
    subscribeMock.mockImplementation(async (_c: string, cb: (raw: string) => void) => {
      ref.handler = cb;
      return { unsubscribe: unsubscribeMock };
    });
    const promise = triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp1.6');
    await vi.waitFor(() => {
      expect(publishMock).toHaveBeenCalled();
    });
    const sent = JSON.parse((publishMock.mock.calls[0] as [string, string])[1]) as {
      commandId: string;
    };
    ref.handler?.(JSON.stringify({ commandId: sent.commandId, response: { status: 'Rejected' } }));
    const result = await promise;
    expect(result).toEqual({
      status: null,
      errorCode: 'STATUS_CHECK_REJECTED',
      observedAt: '2026-06-04T00:00:00Z',
    });
  });

  it('returns the current DB status when the station replies NotImplemented', async () => {
    executeMock.mockResolvedValueOnce([makeRow('Charging', '2026-06-04T00:00:00Z')]);
    const ref: { handler: ((raw: string) => void) | null } = { handler: null };
    subscribeMock.mockImplementation(async (_c: string, cb: (raw: string) => void) => {
      ref.handler = cb;
      return { unsubscribe: unsubscribeMock };
    });
    const promise = triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp1.6');
    await vi.waitFor(() => {
      expect(publishMock).toHaveBeenCalled();
    });
    const sent = JSON.parse((publishMock.mock.calls[0] as [string, string])[1]) as {
      commandId: string;
    };
    ref.handler?.(
      JSON.stringify({ commandId: sent.commandId, response: { status: 'NotImplemented' } }),
    );
    const result = await promise;
    expect(result).toEqual({ status: 'Charging', observedAt: '2026-06-04T00:00:00Z' });
  });

  it('polls the DB and returns the new status once updated_at advances', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T00:00:00Z'));
    // before SELECT
    executeMock.mockResolvedValueOnce([makeRow('Available', '2026-06-04T00:00:00Z')]);
    // poll SELECT returns an advanced updated_at
    executeMock.mockResolvedValueOnce([makeRow('Occupied', '2026-06-04T00:00:10Z')]);

    const ref: { handler: ((raw: string) => void) | null } = { handler: null };
    subscribeMock.mockImplementation(async (_c: string, cb: (raw: string) => void) => {
      ref.handler = cb;
      return { unsubscribe: unsubscribeMock };
    });

    const promise = triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp1.6');
    await vi.advanceTimersByTimeAsync(0);
    const sent = JSON.parse((publishMock.mock.calls[0] as [string, string])[1]) as {
      commandId: string;
    };
    ref.handler?.(JSON.stringify({ commandId: sent.commandId, response: { status: 'Accepted' } }));

    // First poll fires after STATUS_POLL_INTERVAL_MS (500ms).
    await vi.advanceTimersByTimeAsync(600);
    const result = await promise;
    expect(result).toEqual({ status: 'Occupied', observedAt: '2026-06-04T00:00:10Z' });
  });

  it('times out polling when updated_at never advances', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T00:00:00Z'));
    executeMock.mockResolvedValueOnce([makeRow('Available', '2026-06-04T00:00:00Z')]);
    // Every poll returns the same (un-advanced) updated_at.
    executeMock.mockResolvedValue([makeRow('Available', '2026-06-04T00:00:00Z')]);

    const ref: { handler: ((raw: string) => void) | null } = { handler: null };
    subscribeMock.mockImplementation(async (_c: string, cb: (raw: string) => void) => {
      ref.handler = cb;
      return { unsubscribe: unsubscribeMock };
    });

    const promise = triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp1.6');
    await vi.advanceTimersByTimeAsync(0);
    const sent = JSON.parse((publishMock.mock.calls[0] as [string, string])[1]) as {
      commandId: string;
    };
    ref.handler?.(JSON.stringify({ commandId: sent.commandId, response: { status: 'Accepted' } }));

    await vi.advanceTimersByTimeAsync(11_000);
    const result = await promise;
    expect(result).toEqual({
      status: null,
      errorCode: 'STATUS_CHECK_TIMEOUT',
      observedAt: '2026-06-04T00:00:00Z',
    });
  });

  it('uses a TransactionEvent trigger for OCPP 2.1 stations with an active session', async () => {
    executeMock
      .mockResolvedValueOnce([makeRow('Occupied', '2026-06-04T00:00:00Z')]) // before
      .mockResolvedValueOnce([{ id: 'ses_1' }]); // active session lookup

    const ref: { handler: ((raw: string) => void) | null } = { handler: null };
    subscribeMock.mockImplementation(async (_c: string, cb: (raw: string) => void) => {
      ref.handler = cb;
      return { unsubscribe: unsubscribeMock };
    });

    const promise = triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp2.1');
    await vi.waitFor(() => {
      expect(publishMock).toHaveBeenCalled();
    });
    const sent = JSON.parse((publishMock.mock.calls[0] as [string, string])[1]) as {
      commandId: string;
      payload: Record<string, unknown>;
    };
    expect(sent.payload['requestedMessage']).toBe('TransactionEvent');
    expect(sent.payload['evse']).toEqual({ id: 1, connectorId: 1 });

    ref.handler?.(
      JSON.stringify({ commandId: sent.commandId, response: { status: 'NotImplemented' } }),
    );
    const result = await promise;
    expect(result).toEqual({ status: 'Occupied', observedAt: '2026-06-04T00:00:00Z' });
  });

  it('answers with the stored status when the triggered TransactionEvent omits chargingState', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T00:00:00Z'));
    executeMock
      .mockResolvedValueOnce([makeRow('Charging', '2026-06-04T00:00:00Z')]) // before
      .mockResolvedValueOnce([{ id: 'ses_1' }]) // active session lookup
      .mockResolvedValueOnce([makeRow('Charging', '2026-06-04T00:00:00Z')]) // poll: unchanged
      .mockResolvedValueOnce([{ found: 1 }]); // a TransactionEvent without chargingState arrived

    const ref: { handler: ((raw: string) => void) | null } = { handler: null };
    subscribeMock.mockImplementation(async (_c: string, cb: (raw: string) => void) => {
      ref.handler = cb;
      return { unsubscribe: unsubscribeMock };
    });

    const promise = triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp2.1');
    await vi.advanceTimersByTimeAsync(0);
    const sent = JSON.parse((publishMock.mock.calls[0] as [string, string])[1]) as {
      commandId: string;
    };
    ref.handler?.(JSON.stringify({ commandId: sent.commandId, response: { status: 'Accepted' } }));

    // Answered at the first poll, not after the 10 s timeout.
    await vi.advanceTimersByTimeAsync(600);
    const result = await promise;
    expect(result).toEqual({ status: 'Charging', observedAt: '2026-06-04T00:00:00Z' });
    const logLookup = executeMock.mock.calls[3]?.[0] as { strings: string[] };
    expect(logLookup.strings.join('?')).toContain("action = 'TransactionEvent'");
  });

  it('never reads the message log on the StatusNotification path', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T00:00:00Z'));
    executeMock.mockResolvedValueOnce([makeRow('Available', '2026-06-04T00:00:00Z')]);
    executeMock.mockResolvedValue([makeRow('Available', '2026-06-04T00:00:00Z')]);
    const ref: { handler: ((raw: string) => void) | null } = { handler: null };
    subscribeMock.mockImplementation(async (_c: string, cb: (raw: string) => void) => {
      ref.handler = cb;
      return { unsubscribe: unsubscribeMock };
    });
    const promise = triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp1.6');
    await vi.advanceTimersByTimeAsync(0);
    const sent = JSON.parse((publishMock.mock.calls[0] as [string, string])[1]) as {
      commandId: string;
    };
    ref.handler?.(JSON.stringify({ commandId: sent.commandId, response: { status: 'Accepted' } }));
    await vi.advanceTimersByTimeAsync(11_000);
    await promise;
    const statements = executeMock.mock.calls.map((c) =>
      (c[0] as { strings: string[] }).strings.join('?'),
    );
    expect(statements.some((q) => q.includes('ocpp_message_logs'))).toBe(false);
  });

  it('uses a StatusNotification trigger for OCPP 2.1 stations with no active session', async () => {
    executeMock
      .mockResolvedValueOnce([makeRow('Available', '2026-06-04T00:00:00Z')]) // before
      .mockResolvedValueOnce([]); // no active session

    const ref: { handler: ((raw: string) => void) | null } = { handler: null };
    subscribeMock.mockImplementation(async (_c: string, cb: (raw: string) => void) => {
      ref.handler = cb;
      return { unsubscribe: unsubscribeMock };
    });

    const promise = triggerAndWaitForStatus('CS-1', 1, 1, 'sta_1', 'ocpp2.1');
    await vi.waitFor(() => {
      expect(publishMock).toHaveBeenCalled();
    });
    const sent = JSON.parse((publishMock.mock.calls[0] as [string, string])[1]) as {
      commandId: string;
      payload: Record<string, unknown>;
    };
    expect(sent.payload['requestedMessage']).toBe('StatusNotification');
    expect(sent.payload['evse']).toEqual({ id: 1, connectorId: 1 });

    ref.handler?.(
      JSON.stringify({ commandId: sent.commandId, response: { status: 'NotImplemented' } }),
    );
    const result = await promise;
    expect(result).toEqual({ status: 'Available', observedAt: '2026-06-04T00:00:00Z' });
  });

  it.each([
    ['ocpp1.6', { requestedMessage: 'StatusNotification', connectorId: 3 }],
    ['ocpp2.1', { requestedMessage: 'StatusNotification', evse: { id: 3, connectorId: 1 } }],
  ])('names EVSE 3 in the %s trigger', async (version, payload) => {
    executeMock.mockResolvedValueOnce([makeRow('Preparing', '2026-06-04T00:00:00Z')]);
    executeMock.mockResolvedValue([]);
    const ref: { handler: ((raw: string) => void) | null } = { handler: null };
    subscribeMock.mockImplementation(async (_c: string, cb: (raw: string) => void) => {
      ref.handler = cb;
      return { unsubscribe: unsubscribeMock };
    });

    const promise = triggerAndWaitForStatus(
      'CS-1',
      3,
      version === 'ocpp1.6' ? 3 : 1,
      'sta_1',
      version,
    );
    await vi.waitFor(() => {
      expect(publishMock).toHaveBeenCalled();
    });
    const sent = JSON.parse((publishMock.mock.calls[0] as [string, string])[1]) as {
      commandId: string;
      payload: Record<string, unknown>;
    };
    expect(sent.payload).toEqual(payload);

    ref.handler?.(
      JSON.stringify({ commandId: sent.commandId, response: { status: 'NotImplemented' } }),
    );
    expect(await promise).toEqual({ status: 'Preparing', observedAt: '2026-06-04T00:00:00Z' });
  });
});

// Found on a real charger: a fresh check answered Available, the charger
// reported Occupied 3 s later, and the cache kept serving Available for 30 s.
describe('cachedStatusUnlessNewer', () => {
  const CHECKED_AT = '2026-12-18 01:13:08.120456+00';
  const REPORTED_AT = '2026-12-18 01:13:11.402113+00';

  it('is null when nothing is cached, without reading the database', async () => {
    expect(await cachedStatusUnlessNewer('CS-NONE', 1, 'sta_none')).toBeNull();
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('serves the cached status while the station reported nothing newer', async () => {
    setCachedConnectorStatus('CS-SAME', 1, { status: 'Available', observedAt: CHECKED_AT });
    executeMock.mockResolvedValueOnce([{ status: 'Available', updated_at: CHECKED_AT }]);
    expect(await cachedStatusUnlessNewer('CS-SAME', 1, 'sta_same')).toEqual({
      status: 'Available',
    });
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('returns a newer stored Occupied over a cached Available and caches it', async () => {
    setCachedConnectorStatus('CS-NEWER', 1, { status: 'Available', observedAt: CHECKED_AT });
    executeMock.mockResolvedValueOnce([{ status: 'Occupied', updated_at: REPORTED_AT }]);
    expect(await cachedStatusUnlessNewer('CS-NEWER', 1, 'sta_newer')).toEqual({
      status: 'Occupied',
    });
    expect(getCachedConnectorStatus('CS-NEWER', 1)).toEqual({
      status: 'Occupied',
      observedAt: REPORTED_AT,
    });
    expect(publishMock).not.toHaveBeenCalled();
  });

  it('returns a newer stored status over a cached timeout', async () => {
    setCachedConnectorStatus('CS-TIMEOUT', 2, {
      status: null,
      errorCode: 'STATUS_CHECK_TIMEOUT',
      observedAt: CHECKED_AT,
    });
    executeMock.mockResolvedValueOnce([{ status: 'Occupied', updated_at: REPORTED_AT }]);
    expect(await cachedStatusUnlessNewer('CS-TIMEOUT', 2, 'sta_timeout')).toEqual({
      status: 'Occupied',
    });
  });

  it('replays a cached timeout while the station reported nothing newer', async () => {
    setCachedConnectorStatus('CS-TIMEOUT-SAME', 2, {
      status: null,
      errorCode: 'STATUS_CHECK_TIMEOUT',
      observedAt: CHECKED_AT,
    });
    executeMock.mockResolvedValueOnce([{ status: 'Available', updated_at: CHECKED_AT }]);
    expect(await cachedStatusUnlessNewer('CS-TIMEOUT-SAME', 2, 'sta_ts')).toEqual({
      status: null,
      errorCode: 'STATUS_CHECK_TIMEOUT',
    });
  });

  it('serves the cache when the connector read fails', async () => {
    setCachedConnectorStatus('CS-DBFAIL', 1, { status: 'Available', observedAt: CHECKED_AT });
    executeMock.mockRejectedValueOnce(new Error('connection lost'));
    expect(await cachedStatusUnlessNewer('CS-DBFAIL', 1, 'sta_dbfail')).toEqual({
      status: 'Available',
    });
  });

  it('serves the cache when the connector row is gone', async () => {
    setCachedConnectorStatus('CS-GONE', 1, { status: 'Available', observedAt: CHECKED_AT });
    executeMock.mockResolvedValueOnce([]);
    expect(await cachedStatusUnlessNewer('CS-GONE', 1, 'sta_gone')).toEqual({
      status: 'Available',
    });
  });
});

describe('reportedSince', () => {
  it('is true only for a row written after the observed time', () => {
    expect(reportedSince('2026-12-18 01:13:11.4+00', '2026-12-18 01:13:08.1+00')).toBe(true);
    expect(reportedSince('2026-12-18 01:13:08.1+00', '2026-12-18 01:13:08.1+00')).toBe(false);
    expect(reportedSince('2026-12-18 01:13:05+00', '2026-12-18 01:13:08.1+00')).toBe(false);
  });

  it('treats any stored row as newer when the check saw no row', () => {
    expect(reportedSince('2026-12-18 01:13:05+00', null)).toBe(true);
  });
});
