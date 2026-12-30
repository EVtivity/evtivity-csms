// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { OCPP21_CONFIG_DEFAULTS } from '../lib/css-config-defaults.js';

describe('OCPP21_CONFIG_DEFAULTS', () => {
  // The simulator fills both on boot: its slot in use and the profile of the station. A value from
  // here would stay, and no change of the address or the security profile would find the slot.
  it('leaves the network priority and the security profile to the simulator', () => {
    expect(OCPP21_CONFIG_DEFAULTS).not.toHaveProperty([
      'OCPPCommCtrlr.NetworkConfigurationPriority',
    ]);
    expect(OCPP21_CONFIG_DEFAULTS).not.toHaveProperty(['SecurityCtrlr.SecurityProfile']);
  });
});
