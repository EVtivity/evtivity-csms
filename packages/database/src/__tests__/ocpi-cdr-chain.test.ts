// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ db: {} }));

import { chargeAndCreditIds, nextCdrStep, type ChainCdr } from '../lib/ocpi-cdr-chain.js';

const charge = (n: number, over: Partial<ChainCdr> = {}): ChainCdr => ({
  id: n * 2 - 1,
  ocpiCdrId: `O${String(n)}`,
  isCredit: false,
  creditedCdrId: null,
  pushStatus: 'pending',
  maybeDelivered: false,
  heldAt: null,
  ...over,
});
const credit = (n: number, over: Partial<ChainCdr> = {}): ChainCdr => ({
  ...charge(n),
  id: n * 2,
  ocpiCdrId: `C${String(n)}`,
  isCredit: true,
  creditedCdrId: `O${String(n)}`,
  ...over,
});

describe('nextCdrStep', () => {
  it('sends charge, credit and new charge one after the other', () => {
    expect(nextCdrStep([charge(1)], 'O1')).toBe('send');
    const sent = charge(1, { pushStatus: 'sent', maybeDelivered: true });
    expect(nextCdrStep([sent, credit(1), charge(2)], 'C1')).toBe('send');
    expect(nextCdrStep([sent, credit(1), charge(2)], 'O2')).toBe('waiting_for_credit');
    expect(nextCdrStep([sent, credit(1, { pushStatus: 'sent' }), charge(2)], 'O2')).toBe('send');
  });

  it('drops a charge the partner refused together with its credit', () => {
    const chain = [charge(1, { pushStatus: 'failed' }), credit(1), charge(2)];
    expect(nextCdrStep(chain, 'C1')).toBe('drop');
    expect(nextCdrStep(chain, 'O1')).toBe('drop');
    expect(chargeAndCreditIds(chain, 'C1')).toEqual([1, 2]);
  });

  it('never drops a charge that may be at the partner', () => {
    const chain = [charge(1, { pushStatus: 'failed', maybeDelivered: true }), credit(1), charge(2)];
    expect(nextCdrStep(chain, 'O1')).toBe('send');
    expect(nextCdrStep(chain, 'C1')).toBe('waiting_for_original');
    expect(nextCdrStep(chain, 'O2')).toBe('waiting_for_credit');
  });

  it('looks only at charges before this one', () => {
    const chain = [
      charge(1, { pushStatus: 'failed', maybeDelivered: true }),
      credit(1),
      charge(2),
      credit(2),
      charge(3),
    ];
    // O1 does not wait for the credit of O2: that was the deadlock.
    expect(nextCdrStep(chain, 'O1')).toBe('send');
  });

  it('holds a credit of an earlier version, and settles free the next charge', () => {
    const sent = charge(1, { pushStatus: 'sent' });
    expect(nextCdrStep([sent, credit(1, { heldAt: new Date() }), charge(2)], 'C1')).toBe('held');
    const settled = [sent, credit(1, { pushStatus: 'settled_outside' }), charge(2)];
    expect(nextCdrStep(settled, 'O2')).toBe('send');
    expect(nextCdrStep(settled, 'C1')).toBe('done');
    // A charge that failed before the settlement never goes out after it.
    const failed = charge(1, { pushStatus: 'failed', maybeDelivered: true });
    expect(
      nextCdrStep([failed, credit(1, { pushStatus: 'settled_outside' }), charge(2)], 'O1'),
    ).toBe('drop');
  });
});

// Every order of answers over two corrections, with the operator correcting
// before or after the CDR was tried. `lost`: the partner stored it, the answer
// did not arrive. A repeat of a CDR the partner has is answered as ours.
describe('two corrections, every order of failures', () => {
  type Answer = 'takes' | 'refuses' | 'loses answer' | 'fails unstored';
  const ANSWERS: Answer[] = ['takes', 'refuses', 'loses answer', 'fails unstored'];
  const IDS = ['O1', 'C1', 'O2', 'C2', 'O3'];

  class World {
    chain: ChainCdr[] = [charge(1)];
    partner: string[] = [];
    tried = new Set<string>();
    constructor(private readonly first: Partial<Record<string, Answer>>) {}

    private get(id: string): ChainCdr {
      const cdr = this.chain.find((c) => c.ocpiCdrId === id);
      if (cdr == null) throw new Error(id);
      return cdr;
    }

    /** One push of a CDR, as `pushCdr` takes it. */
    push(id: string): void {
      const cdr = this.get(id);
      const step = nextCdrStep(this.chain, id);
      if (step === 'drop') {
        for (const rowId of chargeAndCreditIds(this.chain, id)) {
          const row = this.chain.find((c) => c.id === rowId);
          if (row != null) row.pushStatus = 'not_needed';
        }
      }
      if (step !== 'send') return;
      const mayHave = cdr.maybeDelivered;
      cdr.maybeDelivered = true;
      // The first answer of the scenario; the partner works on the next try.
      const answer = this.tried.has(id) ? 'takes' : (this.first[id] ?? 'takes');
      this.tried.add(id);
      if (answer === 'takes') {
        if (!this.partner.includes(id)) this.partner.push(id);
        cdr.pushStatus = 'sent';
      } else {
        if (answer === 'loses answer' && !this.partner.includes(id)) this.partner.push(id);
        cdr.pushStatus = 'failed';
        if (answer === 'refuses' && !mayHave) cdr.maybeDelivered = false;
      }
      this.check();
    }

    /** What the sweep and the jobs do with everything pending. */
    run(): void {
      for (let i = 0; i < 10; i++) {
        for (const c of this.chain) if (c.pushStatus === 'pending') this.push(c.ocpiCdrId);
      }
    }

    correct(n: number): void {
      this.chain.push(credit(n), charge(n + 1));
    }

    /** Never two charges at the partner without the credit of the first between them. */
    check(): void {
      let open: string | null = null;
      for (const id of this.partner) {
        if (id.startsWith('O')) {
          if (open != null) throw new Error(`two charges: ${this.partner.join(' ')}`);
          open = id;
        } else if (open === `O${id.slice(1)}`) open = null;
        else throw new Error(`credit without its charge: ${this.partner.join(' ')}`);
      }
    }
  }

  const scenarios = ANSWERS.flatMap((o1) =>
    ANSWERS.flatMap((c1) =>
      ANSWERS.flatMap((o2) =>
        ANSWERS.flatMap((c2) => ANSWERS.map((o3) => [o1, c1, o2, c2, o3] as const)),
      ),
    ),
  );

  it.each([
    ['the operator corrects after each try', [true, true]],
    ['the operator corrects before anything was tried', [false, false]],
    ['the first correction comes before a try', [false, true]],
    ['the second correction comes before a try', [true, false]],
  ] as const)('ends with exactly the last charge open when %s', (_name, runs) => {
    for (const answers of scenarios) {
      const world = new World(Object.fromEntries(IDS.map((id, i) => [id, answers[i]])));
      if (runs[0]) world.run();
      world.correct(1);
      if (runs[1]) world.run();
      world.correct(2);
      world.run();
      // Whatever is stuck shows Failed, and Retry Push moves it on.
      for (let i = 0; i < IDS.length; i++) {
        const stuck = world.chain.filter((c) => c.pushStatus === 'failed');
        const waiting = world.chain.some((c) => c.pushStatus === 'pending');
        expect(waiting && stuck.length === 0, answers.join()).toBe(false);
        for (const c of stuck) c.pushStatus = 'pending';
        world.run();
      }
      const net = world.partner.filter(
        (id) => id.startsWith('O') && !world.partner.includes(`C${id.slice(1)}`),
      );
      expect(net, answers.join()).toEqual(['O3']);
      expect(world.chain.filter((c) => ['pending', 'failed'].includes(c.pushStatus))).toEqual([]);
    }
  });

  it('goes on after Settled Outside when the partner never takes a credit', () => {
    const world = new World({});
    world.run();
    world.correct(1);
    const c1 = world.chain.find((c) => c.ocpiCdrId === 'C1');
    if (c1 == null) throw new Error('C1');
    c1.pushStatus = 'failed';
    world.run();
    expect(world.partner).toEqual(['O1']);
    c1.pushStatus = 'settled_outside';
    expect(nextCdrStep(world.chain, 'O2')).toBe('send');
  });
});
