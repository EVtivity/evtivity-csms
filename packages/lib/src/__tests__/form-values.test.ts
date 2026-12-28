// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { hasEmailShape, isEmailAddress } from '../email-address.js';
import { isVehicleYear, vehicleYearOptions } from '../vehicle-year.js';

it.each([
  ['anna@example.com', true],
  // A phone keyboard adds a space after a suggested address.
  ['anna@example.com ', true],
  ['a@b@c.de', false],
  ['anna@', false],
  ['anna@example', false],
])('email address %j: %s', (text, ok) => {
  expect(isEmailAddress(text)).toBe(ok);
});

it('takes the model years from 1990 to next year', () => {
  const now = new Date('2026-12-27T12:00:00Z');
  expect(
    ['1989', '1990', '2027', '2028', '0000', '20'].filter((y) => isVehicleYear(y, now)),
  ).toEqual(['1990', '2027']);
  expect(vehicleYearOptions(now).at(0)).toBe('2027');
  expect(vehicleYearOptions(now).at(-1)).toBe('2010');
});

it('checks the driver email shape as the reference pattern, in linear time', () => {
  const reference = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  for (const value of [
    'a@b.c',
    'a@.b.c',
    'a@b.',
    'a@.b',
    'a@b..c',
    '@b.c',
    'a@@b.c',
    'a@b.c@d',
    'a b@c.d',
    'a@b\t.c',
    'x.y@z',
  ]) {
    expect(hasEmailShape(value), value).toBe(reference.test(value));
  }
  const alphabet = ['a', '.', '@', ' ', '!'];
  let seed = 5;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed;
  };
  for (let n = 0; n < 20_000; n++) {
    let value = '';
    const length = next() % 10;
    for (let k = 0; k < length; k++) value += alphabet[next() % alphabet.length] ?? '';
    expect(hasEmailShape(value), JSON.stringify(value)).toBe(reference.test(value));
  }
  const started = performance.now();
  expect(hasEmailShape(`!@!.${'!.'.repeat(100_000)}@`)).toBe(false);
  // No address is longer than 254 characters.
  expect(hasEmailShape(`a@${'b.'.repeat(100_000)}`)).toBe(false);
  expect(performance.now() - started).toBeLessThan(50);
});

// The apps had 13 checks of their own, and they did not agree.
it('finds no other check of an email address in any package', () => {
  const packages = join(dirname(fileURLToPath(import.meta.url)), '../../..');
  // A regular expression with something but no `@` before and after an `@`.
  const ownCheck = /(?:\[\^[^\]]*@[^\]]*\]|\\S)\+@(?:\[\^[^\]]*\]|\\S)\+/;
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        return /^(?:__tests__|__integration__|generated|dist|node_modules)$/.test(entry.name)
          ? []
          : sources(path);
      }
      return /\.tsx?$/.test(entry.name) ? [path] : [];
    });
  const files = readdirSync(packages)
    .filter((name) => existsSync(join(packages, name, 'src')))
    .flatMap((name) => sources(join(packages, name, 'src')));
  expect(ownCheck.test('/^\\S+@\\S+$/')).toBe(true);
  expect(ownCheck.test('/^[^\\s@]+@[^\\s@]+$/')).toBe(true);
  expect(
    files
      .filter((path) => ownCheck.test(readFileSync(path, 'utf8')))
      .map((p) => relative(packages, p)),
  ).toEqual([]);
});
