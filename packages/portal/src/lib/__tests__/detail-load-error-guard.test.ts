// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

// "Not found" is true for a 404 and an id of the wrong form (400) only. The page of a record that did not load is `DetailLoadError`,
// which says it for these and offers Retry for every other error.

const PAGES: Record<string, string> = import.meta.glob(
  ['../../pages/**/*.tsx', '!**/__tests__/**'],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

/** Public pages with a design of their own, which make the same difference. */
const OWN_ERROR_PAGE = new Set<string>(['ChargerDetail.tsx', 'LocationDetail.tsx']);
/** Texts that name something missing, but not the record of the page. */
const OTHER_TEXTS = new Set<string>([
  'common.pageNotFound',
  'charger.notFound',
  'guestSession.notFound',
]);

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

describe('the page of a record that did not load', () => {
  it('finds the pages', () => {
    expect(Object.keys(PAGES).length).toBeGreaterThan(20);
  });

  it('is DetailLoadError on every detail page', () => {
    const without = Object.entries(PAGES)
      .filter(
        ([path, source]) => path.endsWith('Detail.tsx') && !source.includes('<DetailLoadError'),
      )
      .map(([path]) => nameOf(path))
      .filter((name) => !OWN_ERROR_PAGE.has(name));
    expect(without).toEqual([]);
  });

  it('never says "not found" with a text of its own', () => {
    const own = Object.entries(PAGES).flatMap(([path, source]) =>
      [...source.matchAll(/\bt\(\s*'([\w.]*notFound)'/gi)]
        .map((match) => match[1] ?? '')
        .filter((key) => !OTHER_TEXTS.has(key))
        .map((key) => `${nameOf(path)} ${key}`),
    );
    expect(own).toEqual([]);
  });
});
