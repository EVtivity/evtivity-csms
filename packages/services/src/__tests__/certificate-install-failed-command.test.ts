// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('@evtivity/database', async (original) => ({
  ...(await original<typeof import('@evtivity/database')>()),
  db: {},
}));

import { controllerSwitchOutcome, failedOutcome, switchProfile } from '../certificate-install.js';
import type { CommandContext } from '../certificate-install.js';

const failed = (errorCode: string) => ({
  commandId: 'c',
  error: `CALLERROR ${errorCode}: no`,
  callError: true,
});

describe('a command of an installation that failed', () => {
  // The station may use the profile at its next start: the CSMS must go on accepting it.
  it('is no refusal of the profile when the station may have stored it', () => {
    expect(failedOutcome('switch_profile', failed('InternalError'))).toBe('no_answer');
    expect(failedOutcome('switch_profile', failed('SecurityError'))).toBe('refused');
  });

  // N4: a Local Controller gets the switch as a DataTransfer.
  it('means the same from a Local Controller', () => {
    const said = (status?: string) =>
      controllerSwitchOutcome({ commandId: 'c', response: { status } }).outcome;
    expect(said('Accepted')).toBe('accepted');
    for (const status of ['Rejected', 'UnknownMessageId', 'UnknownVendorId']) {
      expect(said(status)).toBe('refused');
    }
    for (const status of ['Later', undefined]) expect(said(status)).toBe('no_answer');
    expect(controllerSwitchOutcome(failed('InternalError')).outcome).toBe('no_answer');
    expect(controllerSwitchOutcome(failed('SecurityError')).outcome).toBe('refused');
  });

  // The whole way of the command. A refusal would take profile 3 back from a controller that has it.
  it.each([
    [failed('InternalError'), 'no_answer'],
    [failed('SecurityError'), 'refused'],
    [{ commandId: 'c', response: { status: 'Later' } }, 'no_answer'],
    [{ commandId: 'c', response: { status: 'Accepted' } }, 'accepted'],
  ])('tells a Local Controller to use its certificate, and reads %j as %s', async (reply, is) => {
    // Every write finds its row; the run holds its place at the gate already.
    const tag = Object.assign(() => Promise.resolve([{ id: 'x' }]), {
      json: (value: unknown) => value,
      begin: (work: (tx: unknown) => unknown) => work(tag),
    });
    const send = vi.fn(() => Promise.resolve(reply));
    const outcome = await switchProfile({
      sql: tag,
      row: { id: 'cin_1', version: 1, station_id: 'sta_1', progress: { changing: 'now' } },
      context: {
        station: { id: 'sta_1', stationId: 'LC-1', securityProfile: 2 },
        facts: { station: { controller: true, protocol: 'ocpp2.1' } },
      },
      send,
      log: { warn: vi.fn() },
    } as unknown as CommandContext);
    expect(send.mock.calls).toEqual([
      ['LC-1', 'DataTransfer', { vendorId: 'com.evtivity.lc', messageId: 'UseCertificate' }],
    ]);
    expect(outcome.outcome).toBe(is);
  });

  it('stays a refusal for a command that leaves nothing to accept', () => {
    expect(failedOutcome('check_support', failed('InternalError'))).toBe('refused');
  });
});
