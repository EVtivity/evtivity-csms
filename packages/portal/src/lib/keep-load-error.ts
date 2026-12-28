// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Query, QueryCache } from '@tanstack/react-query';

/**
 * Keeps the error of a query that has nothing to show while it is read again. The library sets
 * such a query back to loading, so with every live event the message and its Retry gave way to
 * "Loading..." and came back. A page that is opened again starts with loading.
 */
export function keepLoadErrors(cache: QueryCache): void {
  const failed = new WeakMap<Query, unknown>();
  cache.subscribe((event) => {
    const query = event.query as Query;
    if (event.type === 'observerAdded' && query.getObserversCount() === 1) {
      // Nobody saw an earlier message.
      failed.delete(query);
      return;
    }
    if (event.type !== 'updated') return;
    const { action } = event;
    if (action.type === 'error') failed.set(query, action.error);
    else if (action.type === 'success') failed.delete(query);
    else if (action.type === 'fetch' && query.state.data === undefined && failed.has(query)) {
      const error = failed.get(query) as Error;
      query.setState({ ...query.state, status: 'error', error });
    }
  });
}
