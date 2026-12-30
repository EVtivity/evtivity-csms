// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { modelForMake } from '../vehicle-model.js';

const OPTIONS = [
  { make: 'BMW', model: 'i4' },
  { make: 'Tesla', model: 'Model 3' },
];

describe('modelForMake', () => {
  it('drops a listed model of another make and keeps every other one', () => {
    expect(modelForMake('i4', 'Tesla', OPTIONS)).toBe('');
    expect(modelForMake('i4', ' bmw ', OPTIONS)).toBe('i4');
    expect(modelForMake('My conversion', 'Tesla', OPTIONS)).toBe('My conversion');
    expect(modelForMake('', 'Tesla', OPTIONS)).toBe('');
    expect(modelForMake('i4', 'Tesla', [])).toBe('i4');
  });
});
