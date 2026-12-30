// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  MutationCache,
  notifyManager,
  type Query,
  QueryCache,
  QueryClient,
} from '@tanstack/react-query';
import { keepLoadErrors } from './keep-load-error';
import { ApiError, getApiErrorCode } from './api';
import { requestSucceeded } from './unsaved-changes';

// The library tells the page through a timer that a write has started, and the browser hands a
// waiting second click over before the timer: the button was not off yet and the write went out
// twice (double-press.test.tsx). A microtask runs before any other click.
notifyManager.setScheduler(queueMicrotask);

/** The key of `GET /v1/portal/features` (`useFeatureFlags`). */
const FEATURES_QUERY_KEY = ['settings', 'features'] as const;

/** The refusals of a feature that was turned off, whose pages follow the feature flags. */
const FEATURE_OFF_CODES = new Set(['FLEET_DISABLED', 'SIM_FEATURE_DISABLED']);

/**
 * A feature was turned off since the flags loaded: read them again, so the pages that depend on it
 * (a fleet user's Fleets off page, the SIM pages) say so at once and show no old data.
 */
function refreshFlagsOnFeatureOff(err: unknown): void {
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
  if (!FEATURE_OFF_CODES.has(code ?? '')) return;
  void queryClient.invalidateQueries({ queryKey: FEATURES_QUERY_KEY });
}

const STATION_KEYS = [['stations']];
const TERMINAL_KEYS = [['payment-terminals']];
const LOCAL_CONTROLLER_KEYS = [['local-controllers']];

/** The refusals that say something the open page does not show yet, and what to read again. */
const CHANGED_CODES: ReadonlyMap<string, readonly string[][]> = new Map([
  ['STATION_OFFLINE', STATION_KEYS],
  ['STATION_NOT_FOUND', STATION_KEYS],
  ['STATION_REPORTED_FIELD_LOCKED', STATION_KEYS],
  ['STATION_HAS_RECORDS', STATION_KEYS],
  ['PAYMENT_TERMINAL_NOT_PAIRED', TERMINAL_KEYS],
  ['PAYMENT_TERMINAL_EVSE_TAKEN', TERMINAL_KEYS],
  ['PAYMENT_TERMINAL_HAS_TRANSACTIONS', TERMINAL_KEYS],
  ['PAYMENT_TERMINAL_HAS_SIM', TERMINAL_KEYS],
  ['TERMINAL_TRANSACTION_STATE', TERMINAL_KEYS],
  ['LOCAL_CONTROLLER_CA_NOT_CONFIGURED', LOCAL_CONTROLLER_KEYS],
  ['LOCAL_CONTROLLER_SETUP_UNAVAILABLE', LOCAL_CONTROLLER_KEYS],
]);

/**
 * An action refused because what it is about is gone (404), or because it is in another state than
 * the page shows (somebody else was first): read the page again, so it shows the state that caused the refusal.
 * Actions only: a load that failed would repeat itself.
 */
function refreshAfterRefusal(err: unknown): void {
  if (err instanceof ApiError && err.status === 404) {
    void queryClient.invalidateQueries();
    return;
  }
  for (const queryKey of CHANGED_CODES.get(getApiErrorCode(err) ?? '') ?? []) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

/**
 * A refresh that fails keeps what the page shows. Not when the server says that the record is gone
 * (404) or that this person may no longer read it (403): then its old data leaves the screen.
 */
function forgetWhatIsGone(err: unknown, query: Query<unknown, unknown>): void {
  if (!(err instanceof ApiError) || (err.status !== 403 && err.status !== 404)) return;
  if (query.state.data !== undefined) query.setState({ ...query.state, data: undefined });
}

export const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (err, query) => {
      refreshFlagsOnFeatureOff(err);
      forgetWhatIsGone(err, query);
    },
  }),
  mutationCache: new MutationCache({
    onError: (err) => {
      refreshFlagsOnFeatureOff(err);
      refreshAfterRefusal(err);
    },
    // Before the `onSuccess` of the save itself: a page that leaves there has nothing unsaved,
    // also after a second click on the button.
    onSuccess: requestSucceeded,
  }),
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
      refetchOnWindowFocus: false,
    },
  },
});

keepLoadErrors(queryClient.getQueryCache());
