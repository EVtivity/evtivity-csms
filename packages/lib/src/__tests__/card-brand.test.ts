// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { formatCardBrand } from '../card-brand.js';

it('writes a brand as it is printed on the credit card', () => {
  expect(formatCardBrand('visa')).toBe('Visa');
  expect(formatCardBrand(null)).toBe('');
});
