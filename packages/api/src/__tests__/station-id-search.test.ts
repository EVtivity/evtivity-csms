// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { looseStationIdPattern } from '../lib/station-id-search.js';

// The POSIX class of PostgreSQL, in the form JavaScript reads.
function finds(search: string, stationId: string): boolean {
  const pattern = looseStationIdPattern(search);
  if (pattern == null) throw new Error('no pattern');
  return new RegExp(pattern.replaceAll('[^[:alnum:]]', '[^\\p{L}\\p{N}]'), 'iu').test(stationId);
}

describe('looseStationIdPattern', () => {
  it('searches a text with a character that separates nothing as typed', () => {
    expect(looseStationIdPattern('50%')).toBeNull();
  });

  it.each(['cs 955', 'CS955', 'cs-0955', 'cs_00955', '955', '0955', 'c s 955'])(
    'finds CS-0955 by "%s"',
    (search) => {
      expect(finds(search, 'CS-0955')).toBe(true);
    },
  );

  it('finds a name without its separators', () => {
    expect(finds('beachparking 1', 'BEACH-PARKING-01')).toBe(true);
    expect(finds('evb p1539', 'EVB-P1539-0042')).toBe(true);
  });

  it('keeps the digits of a number together', () => {
    expect(finds('955', 'CS-19-55')).toBe(false);
    expect(finds('cs 955', 'CS-1955')).toBe(false);
    expect(finds('cs 95', 'CS-0095')).toBe(true);
  });

  it('reads no part of the text as a pattern', () => {
    expect(looseStationIdPattern('.*(a|b)[1]$')).toBeNull();
    expect(looseStationIdPattern('a.b-1')).toBe('a[^[:alnum:]]*b[^[:alnum:]]*0*1');
    expect(looseStationIdPattern('%')).toBeNull();
    expect(looseStationIdPattern('-1')).toBeNull();
  });
});
