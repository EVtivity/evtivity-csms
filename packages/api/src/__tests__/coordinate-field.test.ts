// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { assertWholePosition, coordinateField } from '../lib/coordinate-field.js';

it('trims a coordinate and refuses one out of range', () => {
  expect(coordinateField('latitude').parse(' 48.1 ')).toBe('48.1');
  expect(coordinateField('latitude').parse('  ')).toBe('');
  expect(coordinateField('latitude').safeParse('95').success).toBe(false);
  expect(coordinateField('longitude').safeParse('north').success).toBe(false);
});

it('takes a whole position, none, and a change of one axis of a whole one', () => {
  const stored = { latitude: '48.1', longitude: '11.5' };
  expect(() => assertWholePosition({})).not.toThrow();
  expect(() => assertWholePosition({ latitude: null, longitude: null }, stored)).not.toThrow();
  expect(() => assertWholePosition({ latitude: '48.2' }, stored)).not.toThrow();
  expect(() => assertWholePosition({ latitude: '48.2', longitude: '11.6' })).not.toThrow();
  // An old half position does not stop a change of something else.
  expect(() => assertWholePosition({}, { latitude: '48.1', longitude: null })).not.toThrow();
});

it('refuses half a position', () => {
  const stored = { latitude: '48.1', longitude: '11.5' };
  expect(() => assertWholePosition({ latitude: null }, stored)).toThrow(/Latitude is missing/);
  expect(() => assertWholePosition({ latitude: '48.1' })).toThrow(/Longitude is missing/);
});
