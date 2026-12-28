// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ilike, or, sql, type Column, type SQL } from 'drizzle-orm';
import { containsPattern } from './like-pattern.js';

const SEPARATORS = '[^[:alnum:]]*';

/**
 * A POSIX regular expression that finds a station ID as a person says or types
 * it: `cs 955`, `CS955` and `cs-0955` all find `CS-0955`. Upper and lower case,
 * spaces, dashes and other separators, and leading zeros of a number do not
 * count. The digits of one number stay together, so `955` does not find
 * `CS-19-55`. Null when the text holds fewer than two letters or digits,
 * or a character that separates nothing (`50%`): that text is searched as typed.
 *
 * It holds only letters, digits, the separator class and the end of a number,
 * so nothing of the text is read as a pattern.
 */
export function looseStationIdPattern(text: string): string | null {
  if (!/^[\p{L}\p{N}\s\-_.:/#]*$/u.test(text)) return null;
  const runs = text.match(/\p{N}+|\p{L}/gu) ?? [];
  if (runs.join('').length < 2) return null;
  return runs.map((run) => (/^[0-9]+$/.test(run) ? numberPattern(run) : run)).join(SEPARATORS);
}

/**
 * A number with or without its leading zeros. Typed with them it is the whole
 * number, so `0001` does not find `1293`. Typed without them it may be the
 * start of a longer one, so the list narrows while a person types.
 */
function numberPattern(digits: string): string {
  const typedInFull = digits.length > 1 && digits.startsWith('0');
  return `0*${digits.replace(/^0+(?=.)/, '')}${typedInFull ? '(?![0-9])' : ''}`;
}

/**
 * The search condition over a station ID: the literal text (as every list
 * search), or the ID as a person says it (`looseStationIdPattern`). One regular
 * expression per row, about the cost of the ILIKE beside it.
 */
export function stationIdMatches(column: Column, search: string): SQL {
  const literal = ilike(column, containsPattern(search));
  const loose = looseStationIdPattern(search);
  return loose == null ? literal : (or(literal, sql`${column} ~* ${loose}`) as SQL);
}
