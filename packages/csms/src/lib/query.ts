// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { getApiErrorCode } from './api';
import { requestSucceeded } from './unsaved-changes';

/** The key of `GET /v1/portal/features` (`useFeatureFlags`). */
const FEATURES_QUERY_KEY = ['settings', 'features'] as const;

/**
 * A 403 FLEET_DISABLED means the Fleets feature was turned off since the flags
 * loaded: read them again, so the pages that depend on it (a fleet user's
 * Fleets off page) follow at once.
 */
function refreshFlagsOnFleetsOff(err: unknown): void {
  const code = getApiErrorCode(err);
  if (code === 'FLEET_USER_NO_FLEETS') {
    // The fleet user's last fleet went away: read its fleets again, so the
    // No Fleets page shows at once. Loaded on use: auth.ts imports this module.
    void import('./auth').then(({ useAuth }) => useAuth.getState().refreshAccess());
    return;
  }
  if (code === 'FLEET_NOT_FOUND') {
    // The fleet was taken from the signed-in fleet user: read its fleets again, so the page
    // says No Access at once instead of failing tab by tab.
    void import('./auth').then(({ useAuth }) => {
      if (useAuth.getState().accessScope === 'fleets') return useAuth.getState().refreshAccess();
      return undefined;
    });
    return;
  }
  if (code !== 'FLEET_DISABLED') return;
  void queryClient.invalidateQueries({ queryKey: FEATURES_QUERY_KEY });
}

export const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError: refreshFlagsOnFleetsOff }),
  mutationCache: new MutationCache({
    onError: refreshFlagsOnFleetsOff,
    // Before the `onSuccess` of the save itself: a page that leaves there has nothing unsaved,
    // also after a second click on the button.
    onSuccess: requestSucceeded,
  }),
  defaultOptions: {
    // Without a network the library would keep a write and send it later, unseen: it fails at
    // once instead (query-client-guard.test.ts).
    mutations: { networkMode: 'always', retry: false },
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});
