// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The gate before a charger is told to change to its certificate.

import { describe, expect, it } from 'vitest';
import {
  MAX_CHANGING,
  controllerGate,
  freeRenewals,
  outageGate,
  waitAfterLoss,
} from '../certificate-gate.js';
import type { AllChanging, ControllerFacts, GateFacts } from '../certificate-gate.js';

const NOW = new Date('2027-03-01T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY);
const gate = (f: GateFacts) => outageGate(f, NOW);
const batch = { running: true, groupSize: 10, changing: 0, lost: 0 };
const everything = (over: Partial<AllChanging> = {}): AllChanging => ({
  changing: 0,
  moving: 0,
  missing: 0,
  lost: 0,
  lostSince: null,
  returned: 0,
  endingSoon: 0,
  largestGroup: 10,
  ...over,
});
const facts = (over: Partial<GateFacts> = {}): GateFacts => ({
  batch,
  certificateEnds: null,
  all: everything(),
  ...over,
});

describe('controllerGate (S17)', () => {
  const controllers = (over: Partial<ControllerFacts>) =>
    controllerGate(
      { moving: false, lost: false, certificateEnds: undefined, startedBy: 'operator', ...over },
      NOW,
    );
  const STARTS = ['operator', 'batch', 'automatic', 'setup_code'];

  it('never lets two change at once, whoever started it and however soon a certificate ends', () => {
    for (const startedBy of STARTS)
      for (const certificateEnds of [undefined, null, ago(-1), ago(-60)])
        for (const lost of [true, false])
          expect(controllers({ moving: true, lost, certificateEnds, startedBy })).toBe(
            'too_many_changing',
          );
    for (const startedBy of STARTS) expect(controllers({ startedBy })).toBeNull();
  });

  it('holds an installation back behind a lost one, but not the one after a setup code', () => {
    expect(STARTS.map((startedBy) => controllers({ lost: true, startedBy }))).toEqual([
      'charger_lost',
      'charger_lost',
      'charger_lost',
      null,
    ]);
  });

  it('never holds a renewal in its last days behind a lost one', () => {
    const renewal = (certificateEnds: Date | null) => controllers({ lost: true, certificateEnds });
    expect(renewal(ago(-60))).toBe('charger_lost');
    expect(renewal(ago(-1))).toBeNull();
    // Ended already.
    expect(renewal(null)).toBeNull();
  });
});

describe('outageGate', () => {
  it('lets a charger through while its batch runs and has a free place', () => {
    expect(gate(facts())).toBeNull();
    expect(gate(facts({ batch: { ...batch, changing: 9 } }))).toBeNull();
    expect(gate(facts({ batch: { ...batch, changing: 10 } }))).toBe('too_many_changing');
  });

  it('is closed for a batch that does not run', () => {
    expect(gate(facts({ batch: { ...batch, running: false } }))).toBe('batch_not_running');
  });

  it('is closed for everybody while one charger did not come back, of any batch or renewal', () => {
    const lost = everything({ changing: 1, lost: 1, lostSince: ago(1) });
    expect(gate(facts({ all: lost }))).toBe('charger_lost');
    expect(gate(facts({ batch: null, certificateEnds: ago(-30), all: lost }))).toBe('charger_lost');
  });

  it('counts all batches and automatic renewals together', () => {
    const all = (changing: number, largestGroup = 10) =>
      everything({ changing, moving: changing, largestGroup });
    expect(gate(facts({ all: all(MAX_CHANGING - 1) }))).toBeNull();
    expect(gate(facts({ all: all(MAX_CHANGING) }))).toBe('too_many_changing');
    expect(gate(facts({ batch: null, all: all(MAX_CHANGING, 0) }))).toBe('too_many_changing');
    // An operator who chose larger groups gets them.
    const large = { ...batch, groupSize: 50, changing: 30 };
    expect(gate(facts({ batch: large, all: all(30, 50) }))).toBeNull();
  });

  describe('automatic renewals after a loss', () => {
    /** How many more may change, with a loss some days ago and a certificate that ends in days. */
    const free = (lostDays: number, over: Partial<AllChanging> = {}, endsInDays = 40): number =>
      freeRenewals(
        everything({ changing: 1, lost: 1, lostSince: ago(lostDays), ...over }),
        ago(-endsInDays),
        NOW,
      );

    it('wait three days for an operator, then go on with one', () => {
      expect(free(2.9)).toBe(0);
      expect(free(3)).toBe(1);
      expect(free(3, { changing: 2, moving: 1 })).toBe(0);
      // A batch waits for ever: an operator started it and has to look.
      const old = everything({ changing: 1, lost: 1, lostSince: ago(100) });
      expect(gate(facts({ all: old }))).toBe('charger_lost');
    });

    it('start nobody while one is missing, whatever came back before', () => {
      expect(free(3, { returned: 31, moving: 4, missing: 1 })).toBe(0);
      const first = everything({ changing: 3, moving: 3, missing: 1 });
      expect(freeRenewals(first, ago(-40), NOW)).toBe(0);
    });

    it('double once as many came back, up to twenty', () => {
      const steps = [0, 1, 2, 3, 6, 7, 14, 15, 30, 31, 1000].map((returned) =>
        free(3, { returned }),
      );
      expect(steps).toEqual([1, 2, 2, 4, 4, 8, 8, 16, 16, 20, 20]);
    });

    it('wait for their share of the time left once it is less than 30 days', () => {
      // One charger alone: still three days. A hundred of them: a tenth of a day each.
      expect(waitAfterLoss(20, 1)).toBe(3 * DAY);
      expect(waitAfterLoss(20, 100)).toBe(0.1 * DAY);
      expect(waitAfterLoss(30, 100)).toBe(3 * DAY);
      expect(waitAfterLoss(13.9, 1)).toBe(0);
      expect(free(0.09, { endingSoon: 100 }, 20)).toBe(0);
      expect(free(0.11, { endingSoon: 100 }, 20)).toBe(1);
      // The last three days: all places, whatever was lost or is missing. They are lost otherwise.
      expect(free(0, { moving: 6, missing: 2, returned: 0 }, 2.9)).toBe(14);
      expect(free(0, { moving: 20 }, 2.9)).toBe(0);
      expect(free(0, { moving: 1, missing: 1 }, 3.1)).toBe(0);
      // Close to the end it does not wait, but it keeps to the step.
      expect(free(0.02, {}, 10)).toBe(1);
      expect(free(0.02, { moving: 1 }, 10)).toBe(0);
    });
  });
});
