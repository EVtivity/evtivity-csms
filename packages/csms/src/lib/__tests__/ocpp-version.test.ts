// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { ocppVersionLabel } from '../ocpp-version';

it.each([
  ['ocpp1.6', 'OCPP 1.6'],
  ['ocpp2.0.1', 'OCPP 2.0.1'],
  ['ocpp2.1', 'OCPP 2.1'],
  ['something', 'something'],
  ['', null],
  [null, null],
])('writes %s as %s', (protocol, label) => {
  expect(ocppVersionLabel(protocol)).toBe(label);
});
