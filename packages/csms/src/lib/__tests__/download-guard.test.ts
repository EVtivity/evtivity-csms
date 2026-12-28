// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';

// A plain `fetch` has no renewal of an expired session and hands an error answer on as if it were
// the file. Everything outside `lib/` reads the API through `api`, `sessionFetch` or
// `downloadApiFile`.

const SOURCES: Record<string, string> = import.meta.glob(
  ['../../**/*.{ts,tsx}', '!../../lib/**', '!**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

/** A file of the app itself, and the sample code of the API keys page. */
const ALLOWED = ["fetch('/evtivity-logo.svg')", 'const response = await fetch("${apiUrl}'];

it('calls no plain fetch outside lib', () => {
  const calls = Object.entries(SOURCES).flatMap(([file, source]) =>
    source
      .split('\n')
      .filter((line) => /(?<![\w.])fetch\(/.test(line) && !ALLOWED.some((a) => line.includes(a)))
      .map((line) => `${file}: ${line.trim()}`),
  );
  expect(Object.keys(SOURCES).length).toBeGreaterThan(50);
  expect(calls).toEqual([]);
});

it('takes no failed read for an empty answer', () => {
  // A read that fails is not "no record" and not "an empty list": the page says that it failed.
  const offences = Object.entries(SOURCES)
    .filter(([, source]) => /\.catch\(\s*\(\) => (?:null|\[\])/.test(source))
    .map(([file]) => file);
  expect(offences).toEqual([]);
});
