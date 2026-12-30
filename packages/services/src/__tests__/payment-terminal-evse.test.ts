// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { terminalStartEvse } from '../payment-terminal-evse.js';

describe('terminalStartEvse (security case 269)', () => {
  it('starts on the connector of the payment', () => {
    expect(terminalStartEvse(2, 2, [1, 2])).toBe(2);
    expect(terminalStartEvse(null, 2, [1, 2])).toBe(2);
  });

  it('never starts on another connector than the one of the payment', () => {
    // Of another station or out of service: another payment may wait for the others.
    expect(terminalStartEvse(null, 7, [1, 2])).toBeNull();
    expect(terminalStartEvse(null, 7, [3])).toBeNull();
    // The terminal was paired to another connector meanwhile.
    expect(terminalStartEvse(2, 1, [1, 2])).toBeNull();
  });

  it('without one takes the paired or the only EVSE, else lets the station decide (0)', () => {
    expect(terminalStartEvse(2, null, [1, 2])).toBe(2);
    expect(terminalStartEvse(null, null, [3])).toBe(3);
    expect(terminalStartEvse(null, null, [1, 2])).toBe(0);
    expect(terminalStartEvse(null, null, [])).toBe(0);
  });
});
