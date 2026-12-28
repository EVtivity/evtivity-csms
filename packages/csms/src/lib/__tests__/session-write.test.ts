// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A write whose session was renewed under it: the repeat carries the CSRF token of now and
// the account the page had at the first try.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, postStream } from '../api';
import { pageAccount } from '../page-account';
import { fetchPreviewPdf } from '@/components/invoice-template/use-live-pdf';

const signal = new AbortController().signal;
const WRITES: [string, () => Promise<unknown>][] = [
  ['a save', () => api.put('/v1/sites/s1', {})],
  ['a stream', () => postStream('/v1/ai/chat', {}, signal)],
  ['the invoice preview', () => fetchPreviewPdf({} as never, signal)],
];

const fetchMock = vi.fn();
const cookie = (value: string) => {
  document.cookie = `csms_csrf=${value}`;
};
const headersOf = (call: number) =>
  (fetchMock.mock.calls[call]?.[1] as { headers: Record<string, string> }).headers;
const refused = () => new Response('{"code":"CSRF_INVALID"}', { status: 403 });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  pageAccount.set('acc_anna');
  cookie('old');
});
afterEach(() => {
  pageAccount.set(null);
  vi.unstubAllGlobals();
});

describe('a write whose session was renewed', () => {
  it.each(WRITES)('repeats with the new CSRF token: %s', async (_name, write) => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementationOnce(() => {
        cookie('new');
        return Promise.resolve(new Response('{}', { status: 200 }));
      })
      .mockResolvedValue(new Response('{}', { status: 200 }));
    await write();
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/auth/refresh');
    expect(headersOf(0)['X-CSRF-Token']).toBe('old');
    expect(headersOf(2)['X-CSRF-Token']).toBe('new');
  });

  it('repeats once when another tab renewed the session meanwhile', async () => {
    fetchMock
      .mockImplementationOnce(() => {
        cookie('new');
        return Promise.resolve(refused());
      })
      .mockImplementation(() => Promise.resolve(refused()));
    await expect(api.put('/v1/sites/s1', {})).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(headersOf(1)['X-CSRF-Token']).toBe('new');
  });

  it('keeps the account of the first try, whoever signs in before the repeat', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementationOnce(() => {
        pageAccount.set('acc_joerg');
        return Promise.resolve(new Response('{}', { status: 200 }));
      })
      .mockResolvedValue(new Response('{"code":"OTHER"}', { status: 409 }));
    await expect(api.put('/v1/sites/s1', {})).rejects.toMatchObject({ status: 409 });
    expect(headersOf(2)['X-Page-Account']).toBe('acc_anna');
  });

  it('stays on the page when the renewal is refused for its number, and works later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const before = window.location.href;
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(new Response('{}', { status: url.includes('/auth/refresh') ? 429 : 401 })),
    );
    await expect(api.put('/v1/sites/s1', {})).rejects.toMatchObject({ status: 429 });
    // A second request waits with it instead of asking again.
    await expect(api.get('/v1/sites/s1')).rejects.toMatchObject({ status: 429 });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('refresh'))).toHaveLength(1);
    expect(window.location.href).toBe(before);
    vi.setSystemTime(Date.now() + 60_000);
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    await expect(api.put('/v1/sites/s1', {})).resolves.toEqual({});
    vi.useRealTimers();
  });
});

describe('a refused step of the sign-in', () => {
  it.each(['/v1/auth/mfa/verify', '/v1/auth/mfa/resend', '/v1/auth/force-change-password'])(
    'is sent once, so one wrong entry counts once: %s',
    async (path) => {
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve(
          url.includes('/auth/refresh')
            ? new Response('{}', { status: 200 })
            : new Response('{"code":"INVALID_CREDENTIALS"}', { status: 401 }),
        ),
      );
      await expect(api.post(path, {})).rejects.toMatchObject({
        status: 401,
        body: { code: 'INVALID_CREDENTIALS' },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );
});

describe('a session that is over', () => {
  // Past the pause the failed renewals above left.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 600_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(WRITES)('leads to the sign-in page: %s', async (_name, write) => {
    const location = { pathname: '/somewhere', search: '', hash: '', href: '' };
    vi.stubGlobal('location', location);
    fetchMock.mockImplementation(() => Promise.resolve(new Response('{}', { status: 401 })));
    await expect(write()).rejects.toMatchObject({ status: 401 });
    expect(location.href).toContain('/login');
  });
});

describe('a sign-out in the pause after a refused renewal', () => {
  it('renews all the same, so the server ends the session', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 1_200_000 });
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(new Response('{}', { status: url.includes('/auth/refresh') ? 429 : 401 })),
    );
    await expect(api.get('/v1/anything')).rejects.toMatchObject({ status: 429 });
    let renewed = false;
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/auth/refresh')) renewed = true;
      return Promise.resolve(new Response('{}', { status: renewed ? 200 : 401 }));
    });
    await expect(api.post('/v1/auth/logout', {})).resolves.toEqual({});
    expect(renewed).toBe(true);
    vi.useRealTimers();
  });
});
