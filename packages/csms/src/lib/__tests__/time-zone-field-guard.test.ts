// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

/**
 * Every date-time and day field of the CSMS shows and reads the user's time
 * zone (`useUserTimezone`), the zone every list shows, through the helpers of
 * `@evtivity/lib/timezone` (`toZonedInput`, `fromZonedInput`, `zonedInputToIso`,
 * `zonedDay`, `zonedDayStart`, `zonedDayEnd`). The reservation form filled its
 * fields in UTC and read them in the browser's zone, so every save moved the
 * reservation. This guard fails on the ways a field leaves that zone.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.{ts,tsx}', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** `<path>` with the reason its wall clock is not a field of the user. */
const ALLOWED: Record<string, string> = {
  'components/charts/PopularTimesChart.tsx': 'highlights the current hour of a weekly chart',
};

const PATTERNS: Array<[RegExp, string]> = [
  [/\.slice\(0, 16\)/, 'cuts a UTC timestamp into a field value: use toZonedInput'],
  [/\.toISOString\(\)\.split\(/, 'takes the UTC day: use zonedDay'],
  [/new Date\(\)\.toISOString\(\)\.slice\(/, 'takes the UTC day: use zonedDay'],
  [/T00:00:00`\)/, 'starts a day in the browser zone: use zonedDayStart'],
  [/T23:59:59(?:\.999)?`\)/, 'ends a day in the browser zone: use zonedDayEnd'],
  [/\.getHours\(\)/, 'formats a time in the browser zone: use toZonedInput'],
  [/toLocaleDateString\('en-CA'/, 'takes the browser day: use zonedDay'],
];

function problems(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const found = PATTERNS.filter(([pattern]) => pattern.test(code)).map(([, why]) => why);
  if (/<DateTime(?:Input|RangeControl)\b/.test(code)) {
    // A field value (component state or a form field) read by the browser's clock.
    const state = [...code.matchAll(/const \[(\w+), set\w+\] = useState/g)].map((m) => m[1]);
    for (const match of code.matchAll(/new Date\(([\w.]+)\)/g)) {
      const name = match[1] ?? '';
      if (state.includes(name) || /^form\./.test(name)) {
        found.push(`new Date(${name}) reads a field in the browser zone: use fromZonedInput`);
      }
    }
  }
  // A cleared field reads as an Invalid Date, and its toISOString() throws while rendering.
  const read = [...code.matchAll(/const (\w+) =[^;]*?\bfromZonedInput\(/g)].map((m) => m[1]);
  if (
    /fromZonedInput\([^;]*?\)\.toISOString\(\)/.test(code) ||
    read.some((name) => new RegExp(`\\b${name ?? ''}\\.toISOString\\(`).test(code))
  ) {
    found.push('toISOString() of a field that may be empty throws: use isoOrNull');
  }
  return found;
}

describe('time zone of date and time fields', () => {
  it('reads and writes every field in the user zone', () => {
    const offenders = Object.entries(SOURCES)
      .map(
        ([path, source]) =>
          [path.replace(/^\.\.\/\.\.\//, '').replace(/^\.\.\//, 'lib/'), problems(source)] as const,
      )
      .filter(([file, found]) => found.length > 0 && ALLOWED[file] == null)
      .map(([file, found]) => `${file}: ${found.join('; ')}`);
    expect(Object.keys(SOURCES).length).toBeGreaterThan(300);
    expect(offenders).toEqual([]);
  });

  it('finds each way a field leaves the zone', () => {
    expect(problems('setX(new Date(r.startsAt).toISOString().slice(0, 16))')).toHaveLength(1);
    expect(problems('setX(r.startedAt.slice(0, 16))')).toHaveLength(1);
    expect(problems('new Date(`${day}T23:59:59.999`).toISOString()')).toHaveLength(1);
    const form = 'const [until, setUntil] = useState(""); <DateTimeInput value={until} />';
    expect(problems(`${form} new Date(until).toISOString()`)).toHaveLength(1);
    expect(problems(`${form} new Date(form.startedAt)`)).toHaveLength(1);
    expect(problems(`${form} fromZonedInput(until, timezone); new Date(row.at)`)).toEqual([]);
    expect(problems('const end = fromZonedInput(to, tz); q(end.toISOString())')).toHaveLength(1);
    expect(problems('const end = fromZonedInput(to, tz); q(isoOrNull(end))')).toEqual([]);
    expect(problems('// new Date(x).toISOString().slice(0, 16)')).toEqual([]);
  });
});
