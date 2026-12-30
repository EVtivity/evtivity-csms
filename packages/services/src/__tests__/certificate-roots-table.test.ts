// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every kind of charger, and a Local Controller, against every run that brings it a root, with one message lost anywhere and
// the certificate of the server changed at any point at which the page allows it. Two things hold
// always: a charger the page calls ready comes back after the change, and no run ends or restarts a
// charger without the root of its connection. The same with real simulators: worker
// certificate-server-roots.integration.test.ts.

import { describe, expect, it } from 'vitest';
import { RootCharger } from './helpers/root-charger.js';
import type { Act, Fault, Kind, Work } from './helpers/root-charger.js';

function kindsOf(options: { [K in keyof Kind]: readonly Kind[K][] }): Kind[] {
  const kinds: Kind[] = [];
  for (const protocol of options.protocol) {
    for (const keeps of options.keeps) {
      for (const lists of options.lists) {
        for (const reads of options.reads) {
          for (const connects of options.connects) {
            kinds.push({ protocol, keeps, lists, reads, connects });
          }
        }
      }
    }
  }
  return kinds;
}

const KINDS = kindsOf({
  protocol: ['ocpp1.6', 'ocpp2.0.1', 'ocpp2.1'],
  keeps: ['all', 'newest'],
  lists: [true, false],
  reads: ['at once', 'at its start'],
  connects: ['directly', 'through a gateway'],
});
KINDS.push({
  protocol: 'ocpp2.1',
  keeps: 'all',
  lists: true,
  reads: 'at once',
  connects: 'directly',
  controller: true,
});
const WORKS: Work[] = ['root batch', 'install', 'renewal'];
const FAULTS: Fault[] = ['answer lost', 'command lost', 'worker died', 'never lists again'];
/** No run sends more commands than this. */
const MOST = 12;

/**
 * Plays a run; the server certificate changes after `changeAt` looks, an operator acts after
 * `act.at`. Null: the certificate could not change.
 */
function play(
  kind: Kind,
  work: Work,
  fault: { at: number; what: Fault } | null,
  changeAt: number | null,
  act: { at: number; what: Act } | null = null,
): RootCharger | null {
  const charger = new RootCharger(kind, work, fault);
  const say = (): string => charger.trail.join(', ');
  for (let look = 0; !charger.final; look++) {
    if (look > 200) throw new Error(`no end: ${say()}`);
    if (look === changeAt) {
      if (charger.page('N') !== 'proven') return null;
      expect(charger.comesBack('connection') || kind.connects !== 'directly', say()).toBe(true);
      charger.changeServer();
    }
    if (look === act?.at) charger.act(act.what);
    else charger.look();
    // One that keeps every root is never without the one of its connection, whatever it lists.
    if (kind.keeps === 'all') {
      expect([charger.comesBack('connection'), charger.comesBack('power')], say()).toEqual([
        true,
        true,
      ]);
    }
  }
  if (changeAt != null && !say().includes('server certificate changed')) {
    if (charger.page('N') !== 'proven') return null;
    charger.changeServer();
  }
  expect([charger.comesBack('connection'), charger.comesBack('power')], say()).toEqual([
    true,
    true,
  ]);
  return charger;
}

describe.each(WORKS)('%s', (work) => {
  // A client certificate reaches no server through a gateway.
  const kinds = KINDS.filter((k) => work !== 'renewal' || k.connects === 'directly');

  it.each(kinds)(
    '$protocol, keeps $keeps, lists $lists, reads $reads, connects $connects, controller $controller',
    (kind) => {
      const faults = [
        null,
        ...Array.from({ length: MOST }, (_, at) => FAULTS.map((what) => ({ at, what }))).flat(),
      ];
      let changed = 0;
      for (const fault of faults) {
        const undisturbed = play(kind, work, fault, null);
        const looks = 60;
        for (let changeAt = 0; changeAt < looks; changeAt++) {
          if (play(kind, work, fault, changeAt) != null) changed += 1;
        }
        if (fault == null) expect(undisturbed?.outcome).toBe(expected(kind, work));
      }
      // The table is worth something only when the page does allow the change.
      const allows = work === 'root batch' && kind.lists && kind.keeps === 'all';
      expect(changed > 0).toBe(allows);
    },
  );

  it.each(kinds)(
    'an operator acts: $protocol, keeps $keeps, lists $lists, reads $reads, connects $connects, controller $controller',
    (kind) => {
      const acts: Act[] = work === 'root batch' ? ['revoke', 'cancel', 'remove'] : ['revoke'];
      const faults = Array.from({ length: MOST }, (_, at) => FAULTS.map((what) => ({ at, what })));
      for (const what of acts) {
        for (const fault of [null, ...faults.flat()]) {
          for (let at = 0; at < 30; at++) {
            // `play` checks that the charger can come back at the end.
            const charger = play(kind, work, fault, null, { at, what });
            const trail = charger?.trail ?? [];
            const acted = trail.indexOf(what);
            if (acted === -1) break;
            const later = trail.slice(acted).join(', ');
            const forbidden = what === 'revoke' ? 'request_certificate' : 'install_next_root';
            expect(later, trail.join(', ')).not.toContain(forbidden);
          }
        }
      }
    },
  );
});

/** How a run ends when nothing goes wrong. */
function expected(kind: Kind, work: Work): string {
  const refused = !kind.lists || (kind.protocol === 'ocpp1.6' && work === 'install');
  if (kind.connects !== 'directly' && refused) return '-> failed gateway_ends_encryption';
  if (kind.lists && kind.keeps === 'newest') return '-> failed newest_root_only';
  return work === 'root batch' ? '-> done' : '-> requested';
}
