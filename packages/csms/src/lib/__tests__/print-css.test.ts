// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The print utility classes in index.css. jsdom does not evaluate media
// queries, so the rules are read from the stylesheet itself.

import { describe, it, expect } from 'vitest';
import css from '../../index.css?raw';

/** The bodies of every top-level `@media <query> { ... }` block for one query. */
function mediaBlocks(query: string): string[] {
  const blocks: string[] = [];
  const head = `@media ${query} {`;
  let from = css.indexOf(head);
  while (from !== -1) {
    let depth = 1;
    let i = from + head.length;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      i += 1;
    }
    blocks.push(css.slice(from + head.length, i - 1));
    from = css.indexOf(head, i);
  }
  return blocks;
}

/** The declarations of `selector` inside a CSS block, or null when it has no rule. */
function ruleBody(block: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|[\\s,}])${escaped}\\s*\\{([^}]*)\\}`).exec(block);
  return match?.[1] ?? null;
}

describe('print utility classes', () => {
  it('reads the stylesheet', () => {
    expect(css.length).toBeGreaterThan(1000);
  });

  it('prints no address after an app link', () => {
    for (const block of mediaBlocks('print')) {
      expect(ruleBody(block, 'a[href]::after')).toBeNull();
      expect(block).not.toMatch(/a\[href\][^{]*::after/);
    }
  });

  it('has no invoice print layout: the invoice Print button prints its PDF', () => {
    expect(css).not.toMatch(/invoice-print-area|\.print-only|\.print-hidden/);
  });
});
