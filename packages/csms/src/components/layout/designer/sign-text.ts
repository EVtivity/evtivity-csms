// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The legend of a road sign broken into lines that fit the plate: the standard one
// of its country (`regions/road-signs.ts`), or the operator's own text.

/** The longest sign text kept. */
export const SIGN_TEXT_MAX = 40;
/** Lines a plate holds at a readable size. */
const MAX_LINES = 3;
/** Characters a line holds at the standard legend size. */
const LINE_CHARS = 10;

/** A legend broken into at most three lines by words (a word longer than a line keeps its own). */
export function signLines(text: string): string[] {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((w) => w !== '');
  const lines: string[] = [];
  for (const word of words) {
    const last = lines.at(-1);
    if (last != null && last.length + 1 + word.length <= LINE_CHARS) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  if (lines.length <= MAX_LINES) return lines;
  return [...lines.slice(0, MAX_LINES - 1), lines.slice(MAX_LINES - 1).join(' ')];
}
