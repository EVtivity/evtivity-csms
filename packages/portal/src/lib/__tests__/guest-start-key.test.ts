// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: { post: postMock } };
});

import { ApiError } from '../api';
import {
  GuestStartUnknownError,
  confirmGuestPayment,
  holdReleasedOf,
  readStartKey,
  startGuestSession,
} from '../guest-start-key';

const START = '/v1/portal/guest/start/CS-1/1';
const RESULT = '/v1/portal/guest/start-result/CS-1/1';
const lost = () => new TypeError('Failed to fetch');

interface Call {
  path: string;
  body: { startKey?: string };
}
const calls = (): Call[] =>
  postMock.mock.calls.map(([path, body]) => ({ path: path as string, body: body as Call['body'] }));

let checking: boolean[] = [];
const progress = { onChecking: (value: boolean) => checking.push(value) };
const start = () => startGuestSession('CS-1', 1, { guestEmail: 'a@b.test' }, progress);

/** Answers each path from its own queue; an Error is thrown. */
function answers(queues: Record<string, unknown[]>): void {
  postMock.mockImplementation((path: string) => {
    const next = queues[path]?.shift();
    if (next === undefined) throw new Error(`no answer left for ${path}`);
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  localStorage.clear();
  postMock.mockReset();
  checking = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a guest start', () => {
  it('keeps its secret key before it sends the start', async () => {
    let storedWhenSent: string | null = null;
    postMock.mockImplementation(() => {
      storedWhenSent = readStartKey('CS-1', 1);
      return Promise.resolve({ status: 'started', sessionToken: 'tok' });
    });
    await start();
    const key = calls()[0]?.body.startKey;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(storedWhenSent).toBe(key);
    expect(calls()[0]?.path).not.toContain(key);
  });

  it('opens the session when the reply was lost, however long the connection is away', async () => {
    answers({
      [START]: [lost()],
      [RESULT]: [
        lost(),
        new ApiError(503, null),
        { result: 'processing' },
        { result: 'session', sessionToken: 'tok', sessionStatus: 'payment_authorized' },
      ],
    });
    const result = start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await result).toEqual({ status: 'started', sessionToken: 'tok' });
    expect(checking).toEqual([true, false]);
    expect(new Set(calls().map((c) => c.body.startKey)).size).toBe(1);
  });

  it.each([true, false])('passes on whether the hold is released (%s)', async (holdReleased) => {
    answers({
      [START]: [new ApiError(500, { code: 'INTERNAL_ERROR' })],
      [RESULT]: [{ result: 'refused', code: 'STATION_REJECTED', holdReleased }],
    });
    const err = await start().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(holdReleasedOf(err)).toBe(holdReleased);
    // The next try is a new start with a new key.
    expect(readStartKey('CS-1', 1)).toBeNull();
  });

  it('never calls an unknown result a failed payment', async () => {
    answers({ [START]: [lost()], [RESULT]: [{ result: 'unknown' }] });
    await expect(start()).rejects.toBeInstanceOf(GuestStartUnknownError);
  });

  it('does not ask about a start the server refused itself', async () => {
    answers({ [START]: [new ApiError(400, { code: 'PAYMENT_FAILED' })] });
    await expect(start()).rejects.toMatchObject({ status: 400 });
    expect(calls()).toHaveLength(1);
  });

  it('opens the running session of an earlier start instead of starting again', async () => {
    answers({ [START]: [{ status: 'started', sessionToken: 'tok' }] });
    await start();
    answers({
      [RESULT]: [{ result: 'session', sessionToken: 'tok', sessionStatus: 'charging' }],
    });
    expect(await start()).toEqual({ status: 'started', sessionToken: 'tok' });
  });

  it('starts again with a new key once the earlier session has ended', async () => {
    answers({ [START]: [{ status: 'started', sessionToken: 'old' }] });
    await start();
    const old = readStartKey('CS-1', 1);
    answers({
      [RESULT]: [{ result: 'session', sessionToken: 'old', sessionStatus: 'completed' }],
      [START]: [{ status: 'started', sessionToken: 'new' }],
    });
    expect(await start()).toMatchObject({ sessionToken: 'new' });
    expect(readStartKey('CS-1', 1)).not.toBe(old);
  });

  it('sends the 3D Secure result again when it never arrived', async () => {
    const details = '/v1/portal/guest/payment-details/tok';
    answers({ [START]: [{ status: 'action_required', sessionToken: 'tok' }] });
    await start();
    answers({
      [details]: [lost(), { status: 'started', sessionToken: 'tok' }],
      [RESULT]: [{ result: 'payment_open' }],
    });
    const result = confirmGuestPayment('CS-1', 1, 'tok', { ok: true }, progress);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toMatchObject({ status: 'started' });
  });

  it('keeps the key for the next visit when the page is left while it asks', async () => {
    answers({ [START]: [lost()], [RESULT]: [lost(), lost()] });
    const controller = new AbortController();
    const result = startGuestSession('CS-1', 1, {}, { ...progress, signal: controller.signal });
    const settled = result.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    expect(await settled).toMatchObject({ name: 'AbortError' });
    expect(readStartKey('CS-1', 1)).not.toBeNull();
  });
});
