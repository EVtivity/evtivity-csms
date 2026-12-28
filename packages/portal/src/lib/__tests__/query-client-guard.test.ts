// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { onlineManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '@/i18n/locales/en.json';
import { api, ApiError } from '../api';
import { queryClient } from '../query';

// A write that waits for the connection runs later, unseen, also after its dialog was closed: a
// payment was recorded twice. Every query client of the app sends a write at once or fails it.

const SOURCES: Record<string, string> = import.meta.glob('../../**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  queryClient.clear();
});

describe('writes without a connection', () => {
  it('every query client sends them at once, and none waits', () => {
    const files = Object.entries(SOURCES).filter(([file]) => !file.includes('__tests__'));
    const clients = files.filter(([, text]) => text.includes('new QueryClient('));
    expect(clients.map(([file]) => file)).toEqual(['../query.ts']);
    expect(queryClient.getDefaultOptions().mutations).toEqual({
      networkMode: 'always',
      retry: false,
    });
    const own = files.filter(([, text]) => /networkMode: '(?:online|offlineFirst)'/.test(text));
    expect(own).toEqual([]);
  });

  it('fails at once with a readable message, and sends nothing after the reconnect', async () => {
    const send = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    vi.stubGlobal('fetch', send);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    const mutation = queryClient
      .getMutationCache()
      .build(queryClient, { mutationFn: () => api.post('/v1/x', {}) });
    const failure: unknown = await mutation.execute(undefined).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).body).toEqual({ code: 'OFFLINE' });
    expect(en.errors.OFFLINE).toMatch(/offline\. Nothing was saved/);
    expect(mutation.state).toMatchObject({ status: 'error', isPaused: false });
    onlineManager.setOnline(true);
    await queryClient.resumePausedMutations();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('claims nothing about a write whose answer was lost', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    await expect(api.post('/v1/x', {})).rejects.toBeInstanceOf(TypeError);
  });
});

describe('reads without a connection', () => {
  it('fail with a message instead of waiting unseen, and run again after the reconnect', async () => {
    expect(queryClient.getDefaultOptions().queries).toMatchObject({
      networkMode: 'always',
      refetchOnReconnect: true,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    const failure: unknown = await queryClient
      .query({ queryKey: ['offline'], queryFn: () => api.get('/v1/x'), retry: false })
      .catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(Error);
  });
});
