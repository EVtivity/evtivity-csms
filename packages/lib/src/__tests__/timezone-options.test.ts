// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { isValidTimezone } from '../timezone.js';
import { timezoneLabel, timezoneOptions } from '../timezone-options.js';

it('names the North American zones in the language of the reader', () => {
  expect(timezoneLabel('America/New_York', 'en')).toBe('Eastern Time (New York)');
  expect(timezoneLabel('America/New_York', 'de')).toBe(
    'Nordamerikanische Ostküstenzeit (New York)',
  );
  expect(timezoneLabel('Europe/Berlin', 'de')).toBe('Berlin');
});

it('offers real zones, each once, and keeps a stored one that is not listed', () => {
  const values = timezoneOptions('en').map((o) => o.value);
  expect(values.filter((v) => !isValidTimezone(v))).toEqual([]);
  expect(new Set(values).size).toBe(values.length);
  expect(timezoneOptions('en', 'Asia/Almaty').at(0)).toEqual({
    value: 'Asia/Almaty',
    label: 'Asia/Almaty',
  });
  expect(timezoneOptions('en', 'Europe/Berlin')).toHaveLength(values.length);
});
