// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

const PAGES: Record<string, string> = import.meta.glob(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});
const LISTS: Record<string, string> = import.meta.glob('../../pages/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('what a page shows', () => {
  // The message of an error object is English and for developers ("API error 0"): a page takes
  // the text from getErrorMessage, which knows every code in every language.
  it('is never the message of an error object', () => {
    const raw = Object.entries(PAGES)
      .filter(([, text]) => /\b(?:err|error|e)\.message\b/.test(text))
      .map(([file]) => file);
    expect(raw).toEqual([]);
  });

  // useUrlFilters keeps the filters of a list page in its address, so a reload, Back and a shared
  // link keep them.
  it('keeps the filters of every list page in its address', () => {
    const lost = Object.entries(LISTS)
      .filter(([, text]) => text.includes('usePaginatedQuery') && text.includes('useUrlSearch'))
      .filter(([, text]) => /const \[\w*[fF]ilter\w*, \w+\] = useState/.test(text))
      .map(([file]) => file);
    expect(lost).toEqual([]);
  });
});
