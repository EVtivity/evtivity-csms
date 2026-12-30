// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  BOOT_TRANSACTION_RUNNING_STATUSES,
  CABLE_ONLY_STATUSES,
  CONNECTOR_STATUSES,
  CONNECTOR_STATUS_DEFINITIONS,
  DOWN_STATUSES,
  DRIVER_STATUS_LABELS,
  ENERGY_STATUSES,
  IN_SESSION_STATUSES,
  IN_TRANSACTION_STATUSES,
  NOT_IDLE_BY_CAR_STATUSES,
  OPERATOR_STATUS_LABELS,
  PAUSED_STATUSES,
  PLUGGED_IN_STATUSES,
  REMOVAL_BLOCKING_STATUSES,
  STARTABLE_STATUSES,
  STATUS_COLORS,
  connectorIconName,
  connectorStatusClassName,
  driverStatusClassName,
  isStatusIn,
  statusSliceColor,
  ocpiEvseStatus,
  parseConnectorStatus,
  statusOfChargingState,
  statusOfOcpp,
  withStatusLabels,
} from '../index.js';
import { UI_LANGUAGES } from '../../languages.js';

const sorted = (group: readonly string[]): string[] => [...group].sort();

// Written out, not computed: each list as the CSMS decided it before the module existed.
describe('the groups of connector statuses', () => {
  it.each([
    ['energy flows', ENERGY_STATUSES, ['charging', 'discharging']],
    ['paused', PAUSED_STATUSES, ['idle', 'suspended_ev', 'suspended_evse']],
    [
      'in a session',
      IN_SESSION_STATUSES,
      ['charging', 'discharging', 'idle', 'suspended_ev', 'suspended_evse'],
    ],
    [
      'only plugged in',
      CABLE_ONLY_STATUSES,
      ['ev_connected', 'finishing', 'occupied', 'preparing'],
    ],
    [
      'plugged in',
      PLUGGED_IN_STATUSES,
      [
        'charging',
        'discharging',
        'ev_connected',
        'finishing',
        'idle',
        'occupied',
        'preparing',
        'suspended_ev',
        'suspended_evse',
      ],
    ],
    ['down', DOWN_STATUSES, ['faulted', 'unavailable']],
    [
      'startable',
      STARTABLE_STATUSES,
      ['available', 'ev_connected', 'finishing', 'occupied', 'preparing'],
    ],
    [
      'blocks a delete or retire',
      REMOVAL_BLOCKING_STATUSES,
      [
        'charging',
        'discharging',
        'ev_connected',
        'idle',
        'occupied',
        'preparing',
        'suspended_ev',
        'suspended_evse',
      ],
    ],
    [
      'maybe in a transaction',
      IN_TRANSACTION_STATUSES,
      [
        'charging',
        'discharging',
        'ev_connected',
        'idle',
        'occupied',
        'suspended_ev',
        'suspended_evse',
      ],
    ],
    [
      'running after a 1.6 boot',
      BOOT_TRANSACTION_RUNNING_STATUSES,
      ['charging', 'suspended_ev', 'suspended_evse'],
    ],
    [
      'idle, but not by the car',
      NOT_IDLE_BY_CAR_STATUSES,
      ['ev_connected', 'faulted', 'finishing', 'idle', 'suspended_evse'],
    ],
  ])('%s', (_name, group, expected) => {
    expect(sorted(group)).toEqual(expected);
  });

  it('knows no missing or foreign status', () => {
    for (const status of [null, undefined, '', 'SuspendedEV', 'toString']) {
      expect(isStatusIn(CONNECTOR_STATUSES, status)).toBe(false);
    }
  });
});

describe('the names of a status', () => {
  // Every connectorStatus of OCPP 1.6 and 2.x and every chargingState of 2.x.
  it.each([
    ['Available', 'available'],
    ['Preparing', 'preparing'],
    ['Charging', 'charging'],
    ['SuspendedEVSE', 'suspended_evse'],
    ['SuspendedEV', 'suspended_ev'],
    ['Finishing', 'finishing'],
    ['Reserved', 'reserved'],
    ['Unavailable', 'unavailable'],
    ['Faulted', 'faulted'],
    ['Occupied', 'occupied'],
    ['SomethingNew', 'unavailable'],
  ])('stores the OCPP status %s as %s', (ocpp, stored) => {
    expect(statusOfOcpp(ocpp)).toBe(stored);
  });

  it.each([
    ['EVConnected', 'ev_connected'],
    ['Charging', 'charging'],
    ['SuspendedEV', 'suspended_ev'],
    ['SuspendedEVSE', 'suspended_evse'],
    ['Idle', 'idle'],
    ['Discharging', 'discharging'],
    // A connector status is no charging state.
    ['Available', undefined],
    ['Occupied', undefined],
    ['Faulted', undefined],
  ])('stores the charging state %s as %s', (ocpp, stored) => {
    expect(statusOfChargingState(ocpp)).toBe(stored);
  });

  // Two views of the site layout looked for `suspendedev` and lost the car of a paused session.
  it('reads every status in the stored and the OCPP spelling', () => {
    for (const status of CONNECTOR_STATUSES) {
      expect(parseConnectorStatus(status)).toBe(status);
      expect(parseConnectorStatus(CONNECTOR_STATUS_DEFINITIONS[status].ocpp)).toBe(status);
    }
    expect(parseConnectorStatus('nonsense')).toBeNull();
    expect(parseConnectorStatus(null)).toBeNull();
  });

  it.each([
    [[], 'UNKNOWN'],
    [['available'], 'AVAILABLE'],
    [['finishing'], 'BLOCKED'],
    [['available', 'suspended_ev'], 'CHARGING'],
    [['available', 'reserved'], 'RESERVED'],
    [['charging', 'faulted'], 'OUTOFORDER'],
    [['unavailable'], 'INOPERATIVE'],
    [['something_else'], 'UNKNOWN'],
  ])('publishes %j as %s to roaming partners', (statuses, ocpi) => {
    expect(ocpiEvseStatus(statuses)).toBe(ocpi);
  });
});

describe('the display of a status', () => {
  // status, CSMS color, CSMS badge, driver badge, icon
  it.each([
    ['available', '#3b82f6', 'blue', 'green', 'check'],
    ['occupied', '#3b82f6', 'blue', 'blue', 'zap'],
    ['reserved', '#f97316', 'orange', 'orange', 'clock'],
    ['unavailable', '#64748b', 'slate', 'red', 'x'],
    ['faulted', '#ef4444', 'red', 'red', 'alert'],
    ['charging', '#22c55e', 'green', 'blue', 'zap'],
    ['preparing', '#06b6d4', 'cyan', 'cyan', 'plug'],
    ['suspended_ev', '#f59e0b', 'yellow', 'yellow', 'pause'],
    ['suspended_evse', '#f59e0b', 'yellow', 'yellow', 'pause'],
    ['finishing', '#8b5cf6', 'violet', 'violet', 'none'],
    ['idle', '#f59e0b', 'yellow', 'yellow', 'pause'],
    ['discharging', '#22c55e', 'green', 'blue', 'zap'],
    ['ev_connected', '#06b6d4', 'cyan', 'cyan', 'plug'],
  ] as const)('%s', (status, color, csms, driver, icon) => {
    expect(STATUS_COLORS[status]).toBe(color);
    expect(connectorStatusClassName(status)).toContain(`bg-${csms}-500 `);
    expect(driverStatusClassName(status)).toContain(`bg-${driver}-500 `);
    expect(connectorIconName(status)).toBe(icon);
  });

  it('names every status in every language, for operators and drivers', () => {
    for (const language of UI_LANGUAGES) {
      for (const status of CONNECTOR_STATUSES) {
        expect(OPERATOR_STATUS_LABELS[language][status].trim()).not.toBe('');
        expect(DRIVER_STATUS_LABELS[language][status].trim()).not.toBe('');
      }
    }
  });

  it('adds the words to the other texts of a language', () => {
    const texts = { common: { save: 'Save' }, status: { online: 'Online' } };
    expect(withStatusLabels(texts, { idle: 'Idle' })).toEqual({
      common: { save: 'Save' },
      status: { online: 'Online', idle: 'Idle' },
    });
  });
});

describe('statusSliceColor', () => {
  it('gives no two statuses of a chart the same color, in light and dark', () => {
    for (const dark of [false, true]) {
      const colors = [...CONNECTOR_STATUSES, 'offline', 'removed'].map((s) =>
        statusSliceColor(s, dark),
      );
      expect(new Set(colors).size, dark ? 'dark' : 'light').toBe(colors.length);
    }
    expect(statusSliceColor('available', false)).toBe(STATUS_COLORS.available);
    expect(statusSliceColor('unknown', true)).toBe('#6b7280');
    expect(statusSliceColor('offline', false)).toBe('#94a3b8');
    expect(statusSliceColor('offline', true)).toBe('#64748b');
  });
});
