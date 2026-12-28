// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionRenewal, sendWithSession } from '../session-request.js';

const reply = (status: number, code?: string) =>
  new Response(JSON.stringify(code == null ? {} : { code }), { status });

/** A browser whose CSRF cookie and answers the test sets. */
function browser(answers: Response[], cookie: string | null = 'one') {
  const state = { cookie };
  const sent: (string | null)[] = [];
  const renew = vi.fn(() => {
    state.cookie = 'renewed';
    return Promise.resolve(true);
  });
  const send = vi.fn((csrf: string | null) => {
    sent.push(csrf);
    return Promise.resolve(answers.shift() ?? reply(200));
  });
  const run = (write = true) =>
    sendWithSession({ write, csrfToken: () => state.cookie, send, renew });
  return { state, sent, renew, send, run };
}

describe('sendWithSession', () => {
  it('repeats a write after a renewal with the new token', async () => {
    const b = browser([reply(401)]);
    const { res, sessionLost } = await b.run();
    expect([res.status, sessionLost]).toEqual([200, false]);
    expect(b.sent).toEqual(['one', 'renewed']);
    expect(b.renew).toHaveBeenCalledTimes(1);
  });

  it('repeats once with the token another tab set meanwhile, without a renewal', async () => {
    const b = browser([reply(403, 'CSRF_INVALID'), reply(403, 'CSRF_INVALID')]);
    b.send.mockImplementationOnce((csrf) => {
      b.sent.push(csrf);
      b.state.cookie = 'two';
      return Promise.resolve(reply(403, 'CSRF_INVALID'));
    });
    const { res, sessionLost } = await b.run();
    // Refused again with the current token: that answer stands.
    expect([res.status, sessionLost]).toEqual([403, false]);
    expect(b.sent).toEqual(['one', 'two']);
    expect(b.renew).not.toHaveBeenCalled();
  });

  it('renews once when the CSRF cookie expired with the session', async () => {
    const b = browser([reply(403, 'CSRF_INVALID')], null);
    expect((await b.run()).res.status).toBe(200);
    expect(b.sent).toEqual([null, 'renewed']);
  });

  it('never repeats a refusal while the cookie still holds the token it sent', async () => {
    const b = browser([reply(403, 'CSRF_INVALID')]);
    expect((await b.run()).res.status).toBe(403);
    expect(b.send).toHaveBeenCalledTimes(1);
  });

  it('never repeats another refusal, also when the cookie changed', async () => {
    const b = browser([]);
    b.send.mockImplementationOnce(() => {
      b.state.cookie = 'two';
      return Promise.resolve(reply(403, 'PROOF_REFUSED'));
    });
    const { res } = await b.run();
    // The body is still there for the caller.
    expect(await res.json()).toEqual({ code: 'PROOF_REFUSED' });
    expect(b.send).toHaveBeenCalledTimes(1);
  });

  it('says that the session is lost when it cannot be renewed or is refused again', async () => {
    const gone = browser([reply(401)]);
    gone.renew.mockResolvedValue(false);
    expect((await gone.run()).sessionLost).toBe(true);
    expect(gone.send).toHaveBeenCalledTimes(1);
    const again = browser([reply(401), reply(401)]);
    expect((await again.run()).sessionLost).toBe(true);
    expect(again.renew).toHaveBeenCalledTimes(1);
  });

  it('stops after a renewal when the page cannot read the cookie at all', async () => {
    const b = browser([reply(403, 'CSRF_INVALID'), reply(403, 'CSRF_INVALID')], null);
    b.renew.mockResolvedValue(true);
    const { res, sessionLost } = await b.run();
    expect([res.status, sessionLost]).toEqual([403, false]);
    expect(b.send).toHaveBeenCalledTimes(2);
  });
});

describe('createSessionRenewal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const failure = (status: number) => Object.assign(new Error('failed'), { status });
  const renewal = (post: () => Promise<Response>) => createSessionRenewal(post, failure);

  it('ends the session only on 401 and 403', async () => {
    for (const status of [401, 403]) {
      await expect(renewal(() => Promise.resolve(reply(status)))()).resolves.toBe(false);
    }
    for (const status of [429, 500, 503]) {
      await expect(renewal(() => Promise.resolve(reply(status)))()).rejects.toMatchObject({
        status,
      });
    }
    const lost = new TypeError('Failed to fetch');
    await expect(renewal(() => Promise.reject(lost))()).rejects.toBe(lost);
  });

  it('is sent once for every request that waits for it', async () => {
    const post = vi.fn(() => Promise.resolve(reply(200)));
    const renew = renewal(post);
    expect(await Promise.all([renew(), renew(), renew()])).toEqual([true, true, true]);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([
    [429, '7', 7_000],
    [429, null, 5_000],
    [429, '86400', 60_000],
    [503, null, 2_000],
  ])(
    'after %s with Retry-After %s sends nothing for %s ms, then tries again',
    async (status, after, ms) => {
      const limited = () =>
        new Response('{}', { status, headers: after == null ? {} : { 'retry-after': after } });
      const post = vi
        .fn<() => Promise<Response>>()
        .mockImplementation(() => Promise.resolve(limited()));
      const renew = renewal(post);
      await expect(renew()).rejects.toMatchObject({ status });
      vi.advanceTimersByTime(ms - 1);
      await expect(renew()).rejects.toMatchObject({ status });
      expect(post).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      post.mockResolvedValue(reply(200));
      await expect(renew()).resolves.toBe(true);
    },
  );

  it('is sent in the pause when the sign-out asks for it', async () => {
    const post = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(reply(429))
      .mockResolvedValue(reply(200));
    const renew = renewal(post);
    await expect(renew()).rejects.toMatchObject({ status: 429 });
    await expect(renew()).rejects.toMatchObject({ status: 429 });
    await expect(renew({ skipPause: true })).resolves.toBe(true);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('waits twice as long after each failure in a row, at most 30 s, and starts again after an answer', async () => {
    const post = vi
      .fn<() => Promise<Response>>()
      .mockImplementation(() => Promise.resolve(reply(503)));
    const renew = renewal(post);
    const expectPause = async (ms: number) => {
      post.mockClear();
      await expect(renew()).rejects.toMatchObject({ status: 503 });
      vi.advanceTimersByTime(ms - 1);
      await expect(renew()).rejects.toMatchObject({ status: 503 });
      expect(post).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
    };
    for (const ms of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) await expectPause(ms);
    post.mockResolvedValueOnce(reply(200));
    await expect(renew()).resolves.toBe(true);
    await expectPause(2_000);
  });
});
