// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';

/** The longest serial number a BootNotification takes (OCPP 1.6 and 2.1). */
export const BOOT_SERIAL_NUMBER_MAX = 25;

/**
 * A serial number a BootNotification takes. A longer one is refused by the OCPP server and the
 * station never connects, so it is cut and ends with a hash of the whole: two long ones with
 * the same start stay different.
 */
export function bootSerialNumber(serialNumber: string): string {
  if (serialNumber.length <= BOOT_SERIAL_NUMBER_MAX) return serialNumber;
  const hash = createHash('sha256').update(serialNumber).digest('hex').slice(0, 8);
  return `${serialNumber.slice(0, BOOT_SERIAL_NUMBER_MAX - hash.length - 1)}-${hash}`;
}

/** The serial number of a simulated station that was given none. */
export function defaultSerialNumber(stationId: string): string {
  return bootSerialNumber(`SN-${stationId}`);
}
