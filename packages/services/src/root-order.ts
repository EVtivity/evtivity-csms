// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which root goes to a charger next, so that it never stays without the one of its present
// connection. Some chargers keep only the newest root, without a word: one that lists its roots is
// asked after each one it got, and one that lists none gets the root of its connection before the
// others and again after them. Pure; both kinds of run ask it.

/** `server`: of the OCPP server now. `next`: of the batch Install Server Root. */
export type RootName = 'server' | 'authority' | 'next' | 'gateway';

export interface RootPlan {
  /** The root of the present connection; null when the CSMS does not know it. */
  present: 'server' | 'gateway' | null;
  /** `rootState` calls the present root Proven, so it may stay unlisted while nothing is added. */
  presentProven: boolean;
  /** The other roots it needs, in this order. */
  adds: RootName[];
  /** The charger lists its roots. */
  lists: boolean;
}

export interface RootProgress {
  /** Accepted, or sent several times without an answer: the charger may have it. */
  sent: readonly RootName[];
  /** It lost the present root to another one and accepted it again. */
  givenBack: boolean;
  /** Another root went out since it was seen with the present one, answered or not. */
  owes: boolean;
}

export type RootStep =
  | { do: 'ask' }
  | { do: 'install'; root: RootName }
  | { do: 'give_back'; root: 'server' | 'gateway' }
  /** It accepted the root and does not list it. */
  | { do: 'fail'; why: 'not_kept'; root: RootName }
  /** It keeps the newest root only: the present one is back, the others are gone. */
  | { do: 'fail'; why: 'newest_only' }
  | { do: 'settled' };

/** `listed`: the roots in the answer the charger just gave; null when it was not asked yet. */
export function nextRoot(
  plan: RootPlan,
  { sent, givenBack, owes }: RootProgress,
  listed: readonly RootName[] | null,
): RootStep {
  return plan.lists
    ? withList(plan, { sent, givenBack, owes }, listed)
    : withoutList(plan, sent, owes);
}

function withList(
  { present, presentProven, adds }: RootPlan,
  { sent, givenBack, owes }: RootProgress,
  listed: readonly RootName[] | null,
): RootStep {
  if (listed == null) return { do: 'ask' };
  const missing = adds.filter((root) => !listed.includes(root));
  if (present != null && !listed.includes(present)) {
    if (owes) {
      return givenBack
        ? { do: 'fail', why: 'not_kept', root: present }
        : { do: 'give_back', root: present };
    }
    // The first root it gets may replace the built-in ones, by which it trusts the server now.
    if (missing.length > 0 || !presentProven) {
      return sent.includes(present)
        ? { do: 'fail', why: 'not_kept', root: present }
        : { do: 'install', root: present };
    }
  }
  const [root] = missing;
  if (root == null) return { do: 'settled' };
  // The next one would push the present one out again.
  if (givenBack) return { do: 'fail', why: 'newest_only' };
  return sent.includes(root) ? { do: 'fail', why: 'not_kept', root } : { do: 'install', root };
}

function withoutList(
  { present, presentProven, adds }: RootPlan,
  sent: readonly RootName[],
  owes: boolean,
): RootStep {
  const root = adds.find((one) => !sent.includes(one));
  // First, because the first root it gets may replace the built-in ones by which it trusts the
  // server; and last, because it may keep only the newest one.
  const unsent = (root != null || !presentProven) && present != null && !sent.includes(present);
  if (unsent) return { do: 'install', root: present };
  if (root != null) return { do: 'install', root };
  return owes && present != null ? { do: 'install', root: present } : { do: 'settled' };
}
