// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import schema16 from '../../../../schemas/ocpp-1.6/BootNotification.json' with { type: 'json' };
import schema21 from '../../../../schemas/ocpp-2.1/BootNotificationRequest.json' with { type: 'json' };
import {
  BOOT_SERIAL_NUMBER_MAX,
  bootSerialNumber,
  defaultSerialNumber,
} from '../station-serial-number.js';

describe('the serial number of a simulated station', () => {
  it('is at most as long as BootNotification takes', () => {
    expect(schema16.properties.chargePointSerialNumber.maxLength).toBe(BOOT_SERIAL_NUMBER_MAX);
    expect(schema21.definitions.ChargingStationType.properties.serialNumber.maxLength).toBe(
      BOOT_SERIAL_NUMBER_MAX,
    );
    for (const length of [1, 21, 22, 23, 24, 128]) {
      expect(defaultSerialNumber('A'.repeat(length)).length).toBeLessThanOrEqual(25);
    }
  });

  it('stays SN- and the station ID while that fits', () => {
    expect(defaultSerialNumber('CS-0001')).toBe('SN-CS-0001');
    expect(defaultSerialNumber('A'.repeat(22))).toBe(`SN-${'A'.repeat(22)}`);
  });

  it('differs for long station IDs with the same start, and is the same each time', () => {
    const serials = ['1', '2', '3'].map((n) =>
      defaultSerialNumber(`BERLIN-HAUPTBAHNHOF-NORD-${n}`),
    );
    expect(new Set(serials).size).toBe(3);
    expect(defaultSerialNumber('BERLIN-HAUPTBAHNHOF-NORD-1')).toBe(serials[0]);
    expect(serials[0]).toMatch(/^SN-BERLIN-HAUPTB-[0-9a-f]{8}$/);
  });

  it('cuts a stored serial number that is too long as well', () => {
    expect(bootSerialNumber('SN-2026-0001')).toBe('SN-2026-0001');
    expect(bootSerialNumber('X'.repeat(26))).toHaveLength(25);
  });
});
