// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Whether a charger has a root certificate: the one place that says so. That a charger accepted a
// root proves nothing: it may have thrown it away for the next one, or never read it. Every page,
// count, preview and run asks `rootState`. Pure; charger-server-roots.ts reads the facts.

/**
 * `proven`: it started after its last change, and listed the root after that or came back by it. One
 * that lists a root and has not started since may still go on with the roots it had read before.
 * `gone`: it listed its roots without it. `not_known`: everything else.
 */
export type RootState = 'proven' | 'gone' | 'not_known';

/** Times are of the moment before the question or the command went out. */
export interface RootFacts {
  /** The last time a root was sent to the charger or deleted on it, whatever came of it. */
  changedAt: Date | null;
  /** Its last BootNotification. */
  startedAt: Date | null;
  /** The last list of its roots, and the last one with this root. */
  rootsListedAt: Date | null;
  listedAt: Date | null;
  /** When the CSMS got to know the root; it compared no list before with it. */
  knownSince: Date | null;
  /**
   * It uses a new root from its next connection on and lists exactly what it uses: an EVtivity Local
   * Controller, whose software the CSMS knows. Any other device may read its roots at its start only.
   */
  readsAtOnce?: boolean;
  /** The last connection over TLS to the OCPP server itself, and whether by this root. */
  connection: { at: Date; thisRoot: boolean } | null;
}

const after = (time: Date | null, other: Date | null): boolean =>
  time != null && (other == null || time > other);

export function rootState(facts: RootFacts): RootState {
  const { changedAt, startedAt, rootsListedAt, listedAt, knownSince, connection, readsAtOnce } =
    facts;
  // A charger may read its roots only at its start: until then it goes on with the ones of before.
  const started = readsAtOnce === true || changedAt == null || after(startedAt, changedAt);
  const cameBack = connection?.thisRoot === true && after(connection.at, changedAt);
  if (started && cameBack) return 'proven';
  if (after(rootsListedAt, listedAt) && after(rootsListedAt, changedAt)) {
    return after(rootsListedAt, knownSince) ? 'gone' : 'not_known';
  }
  // Its store outlives a start, so a list from before one counts as well.
  const listed = after(listedAt, changedAt) && (readsAtOnce === true || after(listedAt, startedAt));
  return started && listed ? 'proven' : 'not_known';
}

/**
 * Whether the mark of an operator still counts, who saw the root on a charger that lists none. It is
 * no proof (`rootState` stays Not Known) and ends with the next change of its roots.
 */
export const checkedOnSite = (checkedAt: Date | null, changedAt: Date | null): boolean =>
  checkedAt != null && after(checkedAt, changedAt);
