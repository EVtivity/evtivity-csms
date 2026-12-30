// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a sign-in settles. The SQL itself: 297-station-security-changes (integration).

import { describe, expect, it } from 'vitest';
import {
  confirmStationPassword,
  noteStationRestart,
} from '../server/middleware/station-passwords.js';

function fake(inUse: string | null, offered: string[], running = false) {
  const updates: { text: string; values: unknown[] }[] = [];
  const tag = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const text = strings.join('?');
    if (text.trimStart().startsWith('UPDATE')) {
      updates.push({ text, values });
      return Promise.resolve([]);
    }
    return Promise.resolve(
      text.includes('FROM charging_stations')
        ? [{ basic_auth_password_hash: inUse }]
        : [{ offered, running }],
    );
  };
  const sql = Object.assign(tag, { begin: (work: (tx: typeof tag) => unknown) => work(tag) });
  const confirm = (used: string) => confirmStationPassword(sql as never, 'sta_1', used, true);
  const settled = () => updates.find((u) => u.text.includes('station_security_changes'))?.values;
  const nowInUse = () => updates.find((u) => u.text.includes('charging_stations'))?.values[0];
  return { confirm, settled, nowInUse, updates };
}

// N1: only a restart shows that the station has not taken the new password. Without a reason that
// says so, a Reset of the CSMS must (297-station-security-changes, integration).
describe('noteStationRestart', () => {
  it.each<[string | null, boolean]>([
    ['PowerUp', true],
    ['RemoteReset', true],
    ['ScheduledReset', true],
    ['Watchdog', true],
    ['Triggered', false],
    ['Unknown', false],
    // OCPP 1.6 gives none.
    [null, false],
  ])('the reason %s alone proves a restart: %s', async (reason, proves) => {
    const values: unknown[] = [];
    const sql = (_text: TemplateStringsArray, ...given: unknown[]) => {
      values.push(...given);
      return Promise.resolve([]);
    };
    await noteStationRestart(sql as never, 'sta_1', reason);
    expect(values).toEqual(['sta_1', proves]);
  });
});

describe('confirmStationPassword', () => {
  it('writes nothing for the password in use when none is offered', async () => {
    const station = fake('old', []);
    expect(await station.confirm('old')).toEqual({ confirmed: true });
    expect(station.updates).toEqual([]);
  });

  // M4: its restart or its answer may still come.
  it('keeps every offered password after a sign-in with the old one', async () => {
    const station = fake('old', ['new']);
    expect(await station.confirm('old')).toEqual({ confirmed: true });
    expect(station.nowInUse()).toBeUndefined();
    expect(station.settled()?.[0]).toEqual(['new']);
    // From here on a restart counts.
    expect(station.settled()?.[2]).toBe(true);
  });

  it('counts no sign-in while a change runs', async () => {
    const station = fake('old', ['new'], true);
    await station.confirm('old');
    expect(station.settled()?.[2]).toBe(false);
  });

  it('keeps only what was offered after the one the station uses', async () => {
    const station = fake('old', ['first', 'second', 'third']);
    expect(await station.confirm('second')).toEqual({ confirmed: true });
    expect(station.nowInUse()).toBe('second');
    expect(station.settled()?.[0]).toEqual(['third']);
  });

  it('names what counts now when the password was replaced', async () => {
    const station = fake('replaced', ['x']);
    expect(await station.confirm('old')).toEqual({
      confirmed: false,
      accepted: ['replaced', 'x'],
    });
    expect(station.updates).toEqual([]);
  });
});
