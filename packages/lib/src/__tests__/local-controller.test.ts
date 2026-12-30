// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  LOCAL_CONTROLLER_DNS_NAME,
  isCompatibleLocalControllerVersion,
  isServedHost,
  memberListData,
  memberListHash,
  parseHeldMessages,
  parseQueuedMessages,
  throughLocalController,
} from '../local-controller.js';

describe('isServedHost', () => {
  const served = ['csms.example.com', '*.Chargers.example', 'localhost'];
  it.each(['csms.example.com', 'CSMS.example.com', 'ocpp.chargers.example', 'localhost'])(
    'knows %s',
    (name) => {
      expect(isServedHost(name, served)).toBe(true);
    },
  );
  it.each(['lc.example.com', 'chargers.example', 'lc1.site.chargers.example', 'other'])(
    'does not take %s for one: a wildcard is one label',
    (name) => {
      expect(isServedHost(name, served)).toBe(false);
    },
  );
});

describe('local controller values', () => {
  it('accepts versions in the range and refuses the rest, fail closed', () => {
    for (const version of ['0.1.57', 'v0.1.57-beta.1', '0.1.58']) {
      expect(isCompatibleLocalControllerVersion(version), version).toBe(true);
    }
    for (const version of ['0.1.54', '0.1.56', '0.1.56-beta.9', '']) {
      expect(isCompatibleLocalControllerVersion(version), version).toBe(false);
    }
    expect(isCompatibleLocalControllerVersion('0.2.0')).toBe(false);
    expect(isCompatibleLocalControllerVersion('1.0.0')).toBe(false);
    expect(isCompatibleLocalControllerVersion('garbage')).toBe(false);
    expect(isCompatibleLocalControllerVersion(null)).toBe(false);
  });

  it('sends the member list sorted and unique with one hash per set', () => {
    expect(memberListData(['CS2', 'CS1', 'CS2'])).toEqual({
      schemaVersion: 1,
      members: ['CS1', 'CS2'],
    });
    expect(memberListHash(['CS2', 'CS1'])).toBe(memberListHash(['CS1', 'CS2']));
    expect(memberListHash(['CS1'])).not.toBe(memberListHash(['CS1', 'CS2']));
  });

  it('takes only a plain lowercase hostname as the DNS name', () => {
    expect(LOCAL_CONTROLLER_DNS_NAME.test('lc01.site.example')).toBe(true);
    expect(LOCAL_CONTROLLER_DNS_NAME.test('*.site.example')).toBe(false);
    expect(LOCAL_CONTROLLER_DNS_NAME.test('10.0.0.1')).toBe(false);
    expect(LOCAL_CONTROLLER_DNS_NAME.test('localhost')).toBe(false);
    expect(LOCAL_CONTROLLER_DNS_NAME.test('LC01.site.example')).toBe(false);
  });
});

describe('held messages report', () => {
  it('reads a valid report and normalizes the times', () => {
    expect(
      parseHeldMessages({
        schemaVersion: 1,
        held: [{ stationId: 'CS-1', count: 2, oldestAt: '2026-12-15T01:00:00+01:00' }],
      }),
    ).toEqual([{ stationId: 'CS-1', count: 2, oldestAt: '2026-12-15T00:00:00.000Z' }]);
    expect(parseHeldMessages({ schemaVersion: 1, held: [] })).toEqual([]);
  });

  it.each([
    ['no data', null],
    ['an array', []],
    ['another schema version', { schemaVersion: 2, held: [] }],
    ['no list', { schemaVersion: 1 }],
    [
      'an empty station id',
      { schemaVersion: 1, held: [{ stationId: '', count: 1, oldestAt: '2026-12-15T00:00:00Z' }] },
    ],
    [
      'a zero count',
      { schemaVersion: 1, held: [{ stationId: 'CS', count: 0, oldestAt: '2026-12-15T00:00:00Z' }] },
    ],
    [
      'a fractional count',
      {
        schemaVersion: 1,
        held: [{ stationId: 'CS', count: 1.5, oldestAt: '2026-12-15T00:00:00Z' }],
      },
    ],
    ['a bad time', { schemaVersion: 1, held: [{ stationId: 'CS', count: 1, oldestAt: 'soon' }] }],
    [
      'more entries than members',
      {
        schemaVersion: 1,
        held: Array.from({ length: 201 }, (_, i) => ({
          stationId: `CS-${String(i)}`,
          count: 1,
          oldestAt: '2026-12-15T00:00:00Z',
        })),
      },
    ],
  ])('refuses %s', (_name, data) => {
    expect(parseHeldMessages(data)).toBeNull();
  });
});

describe('queued messages of a held messages report (CSMS review L3)', () => {
  it('reads the optional list, empty when absent', () => {
    expect(parseQueuedMessages({ schemaVersion: 1, held: [] })).toEqual([]);
    expect(
      parseQueuedMessages({
        schemaVersion: 1,
        held: [],
        queued: [{ stationId: 'CS-1', count: 3 }],
      }),
    ).toEqual([{ stationId: 'CS-1', count: 3 }]);
  });

  it.each([
    ['not a list', { queued: {} }],
    ['an empty station id', { queued: [{ stationId: '', count: 1 }] }],
    ['a zero count', { queued: [{ stationId: 'CS', count: 0 }] }],
    ['a fractional count', { queued: [{ stationId: 'CS', count: 1.5 }] }],
    [
      'too many members',
      { queued: Array.from({ length: 201 }, (_, i) => ({ stationId: `S${String(i)}`, count: 1 })) },
    ],
  ])('refuses %s', (_name, data) => {
    expect(parseQueuedMessages(data)).toBeNull();
  });
});

describe('throughLocalController', () => {
  it('knows the controller by its name in the Via header, among other hops too', () => {
    expect(throughLocalController('1.1 evtivity-local-controller')).toBe(true);
    expect(throughLocalController('1.1 google, 1.1  Evtivity-Local-Controller (v0.1.58)')).toBe(
      true,
    );
  });

  it('says nothing for a direct station and for any other proxy', () => {
    for (const via of [
      undefined,
      '',
      '1.1 google',
      '1.1 vegur, 1.0 fred',
      'evtivity-local-controller',
    ]) {
      expect(throughLocalController(via)).toBe(false);
    }
  });
});
