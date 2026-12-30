// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The order of the roots against every kind of store a charger may have. Runs with whole
// installations: certificate-roots-table.test.ts.

import { describe, expect, it } from 'vitest';
import { nextRoot } from '../root-order.js';
import type { RootName, RootPlan } from '../root-order.js';

/** Sends what `nextRoot` says until it is done; `store` is what the charger really holds. */
function play(
  plan: RootPlan,
  keeps: 'all' | 'newest',
  before: RootName[],
): { store: RootName[]; end: string; without: number } {
  let store = [...before];
  const sent: RootName[] = [];
  let givenBack = false;
  let owes = false;
  let listed: RootName[] | null = null;
  // How many commands in a row the charger was without its present root.
  let without = 0;
  let most = 0;
  for (let i = 0; i < 20; i++) {
    const step = nextRoot(plan, { sent, givenBack, owes }, listed);
    if (step.do === 'settled') return { store, end: 'settled', without: most };
    if (step.do === 'fail') return { store, end: step.why, without: most };
    if (step.do === 'ask') {
      listed = [...store];
      if (plan.present != null && listed.includes(plan.present)) owes = false;
      continue;
    }
    store = keeps === 'all' ? [...new Set([...store, step.root])] : [step.root];
    if (step.do === 'give_back') givenBack = true;
    sent.push(step.root);
    owes = step.root !== plan.present && plan.present != null;
    listed = null;
    const has = plan.present == null || store.includes(plan.present);
    without = has ? 0 : without + 1;
    most = Math.max(most, without);
  }
  throw new Error('no end');
}

const plan = (over: Partial<RootPlan> = {}): RootPlan => ({
  present: 'server',
  presentProven: true,
  adds: ['next'],
  lists: true,
  ...over,
});

describe('nextRoot', () => {
  const plans: [string, RootPlan][] = [
    ['a root batch', plan()],
    ['an installation', plan({ adds: ['authority'] })],
    [
      'an installation behind a gateway',
      plan({ present: 'gateway', adds: ['server', 'authority'] }),
    ],
  ];
  const starts = (p: RootPlan): RootName[][] =>
    // Behind a gateway its root is listed, or nothing starts.
    p.present === 'gateway' ? [['gateway']] : [[], ['server']];

  it.each(plans)('%s leaves nobody without the present root', (_name, p) => {
    for (const lists of [true, false]) {
      if (!lists && p.present === 'gateway') continue;
      for (const keeps of ['all', 'newest'] as const) {
        for (const before of starts(p)) {
          const what = `lists ${String(lists)}, keeps ${keeps}, has ${before.join()}`;
          const { store, end, without } = play({ ...p, lists }, keeps, before);
          expect(store, what).toContain(p.present);
          expect(without, what).toBeLessThanOrEqual(1);
          if (keeps === 'all') {
            expect(end, what).toBe('settled');
            expect(store, what).toEqual(expect.arrayContaining(p.adds));
          } else {
            // One that lists none says nothing about it: the state of the root stays Not Known.
            expect(end, what).toBe(lists ? 'newest_only' : 'settled');
          }
        }
      }
    }
  });

  it('never replaces the built-in roots by another one than that of the connection', () => {
    expect(nextRoot(plan(), { sent: [], givenBack: false, owes: false }, [])).toEqual({
      do: 'install',
      root: 'server',
    });
  });

  it('sends nothing to a charger that needs nothing', () => {
    const nothing = plan({ adds: [] });
    const fresh = { sent: [], givenBack: false, owes: false };
    expect(nextRoot(nothing, fresh, [])).toEqual({ do: 'settled' });
    expect(nextRoot({ ...nothing, lists: false }, fresh, null)).toEqual({ do: 'settled' });
    expect(nextRoot(plan(), fresh, ['server', 'next'])).toEqual({ do: 'settled' });
    // Without a proof it gets the present one.
    const unproven = { ...nothing, presentProven: false };
    expect(nextRoot(unproven, fresh, [])).toEqual({ do: 'install', root: 'server' });
  });

  it('sends the present one again to a charger that stopped listing its roots', () => {
    const silent = plan({ lists: false });
    const sent: RootName[] = ['server', 'next'];
    expect(nextRoot(silent, { sent, givenBack: false, owes: true }, null)).toEqual({
      do: 'install',
      root: 'server',
    });
    expect(nextRoot(silent, { sent, givenBack: false, owes: false }, null)).toEqual({
      do: 'settled',
    });
  });

  it('says which root a charger accepted and does not list', () => {
    const sent: RootName[] = ['server'];
    expect(nextRoot(plan(), { sent, givenBack: false, owes: false }, [])).toEqual({
      do: 'fail',
      why: 'not_kept',
      root: 'server',
    });
    expect(nextRoot(plan(), { sent: ['next'], givenBack: false, owes: true }, ['server'])).toEqual({
      do: 'fail',
      why: 'not_kept',
      root: 'next',
    });
    expect(nextRoot(plan(), { sent: ['next', 'server'], givenBack: true, owes: true }, [])).toEqual(
      {
        do: 'fail',
        why: 'not_kept',
        root: 'server',
      },
    );
  });
});
