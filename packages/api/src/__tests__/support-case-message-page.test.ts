// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  caseMessagePageQuery,
  CASE_MESSAGE_PAGE_SIZE,
  foreignTransactionPattern,
  visibleMessageCondition,
} from '../lib/support-case-message-page.js';

describe('caseMessagePageQuery', () => {
  it('defaults to page 1 of the newest 20 messages', () => {
    expect(caseMessagePageQuery.parse({})).toEqual({ page: 1, limit: CASE_MESSAGE_PAGE_SIZE });
    expect(CASE_MESSAGE_PAGE_SIZE).toBe(20);
  });

  it('refuses a page size above 100 and a page below 1', () => {
    expect(caseMessagePageQuery.safeParse({ limit: 101 }).success).toBe(false);
    expect(caseMessagePageQuery.safeParse({ page: 0 }).success).toBe(false);
    expect(caseMessagePageQuery.parse({ page: '2', limit: '100' })).toEqual({
      page: 2,
      limit: 100,
    });
  });
});

describe('foreignTransactionPattern', () => {
  it('is null without foreign transactions', () => {
    expect(foreignTransactionPattern([])).toBeNull();
  });

  it('names each transaction as "session <id>" at a word start, escaped, not as a prefix', () => {
    expect(foreignTransactionPattern(['tx-1', 'a.b+c'])).toBe(
      '\\ysession (tx-1|a\\.b\\+c)(?![A-Za-z0-9_-])',
    );
  });
});

describe('visibleMessageCondition', () => {
  it('adds no condition for a case without foreign sessions', () => {
    expect(
      visibleMessageCondition({ sessionIds: new Set(), transactionIds: new Set() }),
    ).toBeUndefined();
  });

  it('adds a condition when the case names a foreign session or transaction', () => {
    expect(
      visibleMessageCondition({ sessionIds: new Set(['ses_1']), transactionIds: new Set() }),
    ).toBeDefined();
    expect(
      visibleMessageCondition({ sessionIds: new Set(), transactionIds: new Set(['tx-1']) }),
    ).toBeDefined();
  });
});
