// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

const SOURCES: Record<string, string> = import.meta.glob(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The opening tag at `start`: up to the `>` outside braces that is no part of `=>`. */
function openingTag(source: string, start: number): string {
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') depth -= 1;
    if (source[i] === '>' && depth === 0) return source.slice(start, i + 1);
  }
  return source.slice(start);
}

function hiddenReasons(source: string): string[] {
  return [...source.matchAll(/<\w*Button\b/g)]
    .map((match) => openingTag(source, match.index))
    .filter((tag) => {
      const disabled = /\bdisabled=\{([^}]+)\}/.exec(tag)?.[1];
      const title = /\btitle=\{\s*([^?}]+?)\s*\?(?!\?)/.exec(tag)?.[1];
      // The condition that disables the button also picks its title: the title is the reason.
      return disabled != null && title != null && disabled.includes(title.replace(/^!/, ''));
    });
}

describe('the reason of a disabled button', () => {
  it('finds a title that is the reason', () => {
    const tag = '<AddButton disabled={!on} onClick={() => go()} title={on ? undefined : t("x")} />';
    expect(hiddenReasons(tag)).toHaveLength(1);
    expect(hiddenReasons('<AddButton disabled={!on} title={compact ? label : t("x")} />')).toEqual(
      [],
    );
  });

  // A disabled button takes no mouse, so its title never shows. Use `DisabledWithReason`.
  it('stands in the shared tooltip, never in the title of the button', () => {
    const found = Object.entries(SOURCES).flatMap(([file, source]) =>
      hiddenReasons(source).map((tag) => `${file}: ${tag.slice(0, 60)}`),
    );
    expect(found).toEqual([]);
  });
});
