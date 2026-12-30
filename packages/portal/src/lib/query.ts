// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { notifyManager, type Query, QueryCache, QueryClient } from '@tanstack/react-query';
import { keepLoadErrors } from './keep-load-error';
import { ApiError } from './api';

// The library tells the page through a timer that a write has started, and the browser hands a
// waiting second click over before the timer: the button was not off yet and the write went out
// twice (double-press.test.tsx). A microtask runs before any other click.
notifyManager.setScheduler(queueMicrotask);

/**
 * A refresh that fails keeps what the page shows. Not when the server says that the record is gone
 * (404) or that this person may no longer read it (403): then its old data leaves the screen.
 */
function forgetWhatIsGone(err: unknown, query: Query<unknown, unknown>): void {
  if (!(err instanceof ApiError) || (err.status !== 403 && err.status !== 404)) return;
  if (query.state.data !== undefined) query.setState({ ...query.state, data: undefined });
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: forgetWhatIsGone }),
  defaultOptions: {
    // Without a network the library would keep a write and send it later, unseen: it fails at
    // once instead (query-client-guard.test.ts).
    mutations: { networkMode: 'always', retry: false },
    // Reads as well: a page without a connection says so and offers Retry. Left to wait, it showed
    // neither its data nor a message. The reconnect reads everything on the page again.
    queries: {
      networkMode: 'always',
      refetchOnReconnect: true,
      staleTime: 30_000,
      retry: 1,
    },
  },
});

keepLoadErrors(queryClient.getQueryCache());
