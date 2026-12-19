// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { runAfterCommit } from '@evtivity/lib/csms-event-announcer';

/** The part of a postgres.js client this needs. */
interface BeginClient {
  begin: (...args: never[]) => Promise<unknown>;
}

/**
 * Makes every transaction of this client hold the operator refresh notices
 * (`announceCsmsEvent`) announced inside it until it commits, and drop them on
 * a rollback. drizzle's `db.transaction` begins through `client.begin`, so one
 * wrap here covers every transaction of the process; postgres.js offers no
 * commit hook to attach this to instead.
 */
export function holdNoticesUntilCommit<C extends BeginClient>(client: C): C {
  const begin = client.begin.bind(client) as (...args: unknown[]) => Promise<unknown>;
  client.begin = (...args: unknown[]) => runAfterCommit(() => begin(...args));
  return client;
}
