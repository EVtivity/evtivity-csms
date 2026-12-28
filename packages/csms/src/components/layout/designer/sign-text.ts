// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The legend of a road sign broken into lines that fit the plate: the standard one
// of its country (`regions/road-signs.ts`), or the operator's own text.

/** Lines a plate holds at a readable size. */
const MAX_LINES = 3;
/** Characters a line holds at the standard legend size. */
const LINE_CHARS = 10;

/**
 * A legend broken into at most three lines by words (a word longer than a line
 * keeps its own). A text too long for that takes the shortest lines that hold
 * it, so no line is squeezed more than the others.
 */
export function signLines(text: string): string[] {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((w) => w !== '');
  for (let chars = LINE_CHARS; ; chars += 1) {
    const lines = linesOf(words, chars);
    if (lines.length <= MAX_LINES) return lines;
  }
}

function linesOf(words: readonly string[], chars: number): string[] {
  const lines: string[] = [];
  for (const word of words) {
    const last = lines.at(-1);
    if (last != null && last.length + 1 + word.length <= chars) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines;
}
