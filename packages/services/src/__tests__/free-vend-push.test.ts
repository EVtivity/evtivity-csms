// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one decision what a connecting station still has to get of the current
// Free Vend switch. The claims, locks, reads and sends run against the real
// database in OCPP 170-free-vend-switch and API 286-free-vend-switch.

import { describe, it, expect } from 'vitest';
import {
  decideFreeVendPush,
  type FreeVendMoment,
  type FreeVendPushRow,
} from '../free-vend-push.js';
import { takenVariables } from '../config-push.js';
import { createLimiter } from '../limiter.js';

const CONNECTED = new Date('2026-12-27T12:00:00Z');
const BOOTED = new Date('2026-12-27T12:00:02Z');
const BEFORE = new Date('2026-12-27T11:59:59Z');
const BETWEEN = new Date('2026-12-27T12:00:01Z');
const AFTER = new Date('2026-12-27T12:00:03Z');

const reconnect: FreeVendMoment = { connectedAt: CONNECTED, bootAt: null };
const boot: FreeVendMoment = { connectedAt: CONNECTED, bootAt: BOOTED };
const station = { siteSince: null, switchedAt: BEFORE };

const row = (
  status: FreeVendPushRow['status'],
  updatedAt = BEFORE,
  errorInfo: string | null = null,
  tookSome = false,
): FreeVendPushRow => ({ status, updatedAt, errorInfo, tookSome });

describe('decideFreeVendPush', () => {
  it.each([
    ['never got it', null, 'send', 'send'],
    ['no answer', row('failed'), 'send', 'send'],
    ['refused', row('rejected'), 'done', 'done'],
    ['refused one value before', row('rejected', BEFORE, null, true), 'done', 'check'],
    ['refused one value since the boot', row('rejected', AFTER, null, true), 'done', 'done'],
    ['sender of an earlier connection', row('pending', BEFORE), 'send', 'send'],
    ['sender of this connection', row('pending', BETWEEN), 'wait', 'wait'],
    ['took it before', row('accepted', BEFORE), 'done', 'check'],
    ['took it on this connection, then booted', row('accepted', BETWEEN), 'done', 'check'],
    ['took it since the boot', row('accepted', AFTER), 'done', 'done'],
  ] as const)('%s', (_name, given, onReconnect, onBoot) => {
    expect(decideFreeVendPush(given, station, reconnect, false)).toBe(onReconnect);
    expect(decideFreeVendPush(given, station, boot, false)).toBe(onBoot);
  });

  it('sends again after a boot that lost the values, once', () => {
    expect(decideFreeVendPush(row('accepted', BEFORE), station, boot, true)).toBe('send');
    expect(decideFreeVendPush(row('accepted', AFTER), station, boot, true)).toBe('done');
    const partly = (at: Date) => row('rejected', at, null, true);
    expect(decideFreeVendPush(partly(BEFORE), station, boot, true)).toBe('send');
    expect(decideFreeVendPush(partly(AFTER), station, boot, true)).toBe('done');
    // A refusal of everything stays final, whatever the station reports.
    expect(decideFreeVendPush(row('rejected', BEFORE), station, boot, true)).toBe('done');
  });

  it('counts no answer from before the station came to the site', () => {
    const moved = { ...station, siteSince: BETWEEN };
    expect(decideFreeVendPush(row('accepted', BEFORE), moved, reconnect, false)).toBe('send');
    expect(decideFreeVendPush(row('accepted', AFTER), moved, reconnect, false)).toBe('done');
  });

  it.each([
    'LocalPreAuthorize: Timeout waiting for response to ChangeConfiguration (abc)',
    'LocalPreAuthorize: No response within 35s',
    'LocalPreAuthorize: Rejected; FreeMode: Station offline, command queued',
  ])('before the switch time existed, "%s" was no refusal', (errorInfo) => {
    const refused = row('rejected', BEFORE, errorInfo);
    const legacy = { siteSince: null, switchedAt: null };
    expect(decideFreeVendPush(refused, legacy, reconnect, false)).toBe('send');
    expect(decideFreeVendPush(refused, station, reconnect, false)).toBe('done');
    const real = row('rejected', BEFORE, 'LocalPreAuthorize: Rejected');
    expect(decideFreeVendPush(real, legacy, reconnect, false)).toBe('done');
  });
});

describe('takenVariables', () => {
  const keys = ['LocalPreAuthorize', 'AllowOfflineTxForUnknownId'].map((key) => ({
    component: key,
    variable: key,
    value: 'true',
  }));
  const values = [
    { component: 'AuthCtrlr', variable: 'Enabled', value: 'false' },
    { component: 'TxCtrlr', variable: 'TxStartPoint', value: 'EVConnected' },
  ];
  const names = (...args: Parameters<typeof takenVariables>) =>
    takenVariables(...args).map((v) => v.variable);

  it('names what a station took of a template it refused in part', () => {
    expect(names('AllowOfflineTxForUnknownId: NotSupported', keys, '1.6')).toEqual([
      'LocalPreAuthorize',
    ]);
    expect(names('txctrlr.txstartpoint: Rejected', values, '2.1')).toEqual(['Enabled']);
  });

  it('is empty when the station refused every value or the whole command', () => {
    const all = 'LocalPreAuthorize: Rejected; AllowOfflineTxForUnknownId: NotSupported';
    expect(names(all, keys, '1.6')).toEqual([]);
    expect(names('CALLERROR NotSupported: no', values, '2.1')).toEqual([]);
    expect(names(null, values, '2.1')).toEqual([]);
  });
});

describe('createLimiter', () => {
  it('runs at most its number at once, all of them, in order, also after a failure', async () => {
    const limit = createLimiter(3);
    let running = 0;
    let most = 0;
    const started: number[] = [];
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        limit(async () => {
          started.push(i);
          most = Math.max(most, ++running);
          await Promise.resolve();
          await Promise.resolve();
          running--;
          if (i === 1) throw new Error('one fails');
          return i;
        }),
      ),
    );
    expect(most).toBe(3);
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(9);
  });
});
