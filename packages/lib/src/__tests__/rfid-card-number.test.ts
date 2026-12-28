// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import {
  normalizeRfidCardNumber,
  rfidCardNumberProblem,
  storedTokenValue,
} from '../rfid-card-number.js';

it('reads a number as it is printed', () => {
  expect(normalizeRfidCardNumber(' 04 A2\tB3 ')).toBe('04A2B3');
});

it.each([
  ['', 'required'],
  ['   ', 'required'],
  ['a b', 'length'],
  ['04 A2', null],
  ['A'.repeat(64), null],
  ['A'.repeat(65), 'length'],
  ['04:A2:B3', 'characters'],
  ['CARD-1', null],
])('%j: %s', (typed, problem) => {
  expect(rfidCardNumberProblem(typed)).toBe(problem);
});

it('stores the number the station sends', () => {
  expect(storedTokenValue('04 A2 B3 C4', 'ISO14443')).toBe('04A2B3C4');
  expect(storedTokenValue('E0 04 01', 'ISO15693')).toBe('E00401');
  expect(storedTokenValue(' DE ABC 1 ', 'eMAID')).toBe('DE ABC 1');
});
