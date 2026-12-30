// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { notifyManager, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { queryClient } from '../query';

afterEach(() => {
  queryClient.clear();
});

/** Loads a record, then refreshes it with an answer that fails. */
async function refreshed(failure: Error) {
  const queryFn = vi.fn<() => Promise<string>>().mockResolvedValueOnce('Main Panel');
  const observer = new QueryObserver(queryClient, { queryKey: ['record'], queryFn, retry: false });
  const stop = observer.subscribe(() => {});
  await vi.waitFor(() => {
    expect(observer.getCurrentResult().data).toBe('Main Panel');
  });
  queryFn.mockRejectedValue(failure);
  await observer.refetch();
  const { data, isLoadingError } = observer.getCurrentResult();
  stop();
  return { data, isLoadingError };
}

describe('a refresh that fails', () => {
  it.each([
    ['without a connection', new TypeError('Failed to fetch')],
    ['while the server is down', new ApiError(503, null)],
    ['with a server error', new ApiError(500, { error: 'x' })],
  ])('keeps what the page shows %s', async (_, failure) => {
    expect(await refreshed(failure)).toEqual({ data: 'Main Panel', isLoadingError: false });
  });

  it.each([
    ['is gone', 404],
    ['may no longer be read', 403],
  ])('takes the record off the screen when it %s', async (_, status) => {
    const result = await refreshed(new ApiError(status, { error: 'x' }));
    expect(result).toEqual({ data: undefined, isLoadingError: true });
  });
});

describe('a load that failed, read again', () => {
  const read = (queryFn: () => Promise<string>) =>
    new QueryObserver(queryClient, { queryKey: ['record'], queryFn, retry: false });
  const until = (check: () => void) => vi.waitFor(check);

  it('keeps its error while it is read again, and shows the data once it works', async () => {
    let answer: (value: string) => void = () => undefined;
    const queryFn = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('down'));
    const observer = read(queryFn);
    const seen: string[] = [];
    // What a component renders: the React binding reads the result once the notices are out.
    const stop = observer.subscribe(
      notifyManager.batchCalls(() => {
        const r = observer.getCurrentResult();
        seen.push(r.isLoading ? 'loading' : r.isLoadingError ? 'error' : (r.data ?? ''));
      }),
    );
    await until(() => {
      expect(observer.getCurrentResult().isLoadingError).toBe(true);
    });
    // The last notices of the first load.
    await new Promise((resolve) => setTimeout(resolve, 0));
    seen.length = 0;
    // A live event while the server is still down, then one that finds it back.
    await queryClient.invalidateQueries({ queryKey: ['record'] });
    queryFn.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const repeat = queryClient.invalidateQueries({ queryKey: ['record'] });
    expect(observer.getCurrentResult()).toMatchObject({
      isLoading: false,
      isLoadingError: true,
      isFetching: true,
    });
    answer('Main Panel');
    await repeat;
    await until(() => {
      expect(seen.at(-1)).toBe('Main Panel');
    });
    expect(seen).not.toContain('loading');
    stop();
  });

  it('starts with loading when the page is opened again', async () => {
    const queryFn = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('down'));
    const first = read(queryFn);
    const stop = first.subscribe(() => undefined);
    await until(() => {
      expect(first.getCurrentResult().isLoadingError).toBe(true);
    });
    stop();
    queryFn.mockImplementation(() => new Promise(() => undefined));
    const again = read(queryFn);
    const stopAgain = again.subscribe(() => undefined);
    expect(again.getCurrentResult().isLoading).toBe(true);
    stopAgain();
  });
});

describe('an action refused because somebody else was first', () => {
  const act = (failure: Error) =>
    queryClient
      .getMutationCache()
      .build(queryClient, { mutationFn: () => Promise.reject(failure) })
      .execute(undefined)
      .catch(() => undefined);

  it.each([
    ['PAYMENT_TERMINAL_NOT_PAIRED', ['payment-terminals', 'pt_1']],
    ['PAYMENT_TERMINAL_EVSE_TAKEN', ['payment-terminals', 'pt_1']],
    ['PAYMENT_TERMINAL_HAS_TRANSACTIONS', ['payment-terminals', 'pt_1']],
    ['PAYMENT_TERMINAL_HAS_SIM', ['payment-terminals', 'pt_1']],
    ['TERMINAL_TRANSACTION_STATE', ['payment-terminals', 'pt_1', 'transactions']],
    ['STATION_HAS_RECORDS', ['stations', 'sta_1']],
    ['LOCAL_CONTROLLER_CA_NOT_CONFIGURED', ['local-controllers', 'sta_1']],
    ['LOCAL_CONTROLLER_SETUP_UNAVAILABLE', ['local-controllers', 'sta_1']],
  ])('reads the record again on %s, and nothing else', async (code, queryKey) => {
    queryClient.setQueryData(queryKey, 'old');
    queryClient.setQueryData(['drivers'], 'old');
    await act(new ApiError(409, { error: 'x', code }));
    expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['drivers'])?.isInvalidated).toBe(false);
  });

  it('reads nothing again when the answer was lost', async () => {
    queryClient.setQueryData(['stations', 'sta_1'], 'old');
    await act(new TypeError('Failed to fetch'));
    expect(queryClient.getQueryState(['stations', 'sta_1'])?.isInvalidated).toBe(false);
  });
});
