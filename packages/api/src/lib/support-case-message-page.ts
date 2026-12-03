// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { and, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { supportCaseMessages } from '@evtivity/database';
import type { ForeignSessionRefs } from './support-case-redaction.js';

/** Messages per page of a support case thread when the caller sends no `limit`. */
export const CASE_MESSAGE_PAGE_SIZE = 20;

/**
 * Message paging of the support case detail routes. Page 1 holds the newest
 * messages; each page is returned oldest first, as the thread reads.
 */
export const caseMessagePageQuery = z.object({
  page: z.coerce
    .number()
    .int()
    .min(1)
    .default(1)
    .describe('Message page (1-based); page 1 holds the newest messages'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(CASE_MESSAGE_PAGE_SIZE)
    .describe('Messages per page (max 100)'),
});

export type CaseMessagePageQuery = z.infer<typeof caseMessagePageQuery>;

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/**
 * The Postgres regular expression of a system message naming one of these
 * transaction ids as `session <id>` (the refund messages), the same match as
 * `messageReferencesForeignSession`.
 */
export function foreignTransactionPattern(transactionIds: Iterable<string>): string | null {
  const ids = [...transactionIds].map((id) => id.replace(REGEX_SPECIAL, '\\$&'));
  if (ids.length === 0) return null;
  return `\\ysession (${ids.join('|')})(?![A-Za-z0-9_-])`;
}

/**
 * Leaves out the messages that name a session of another site, in SQL, so a
 * page and the total count only what a site-restricted operator may see.
 * Undefined (no condition) when the case references no foreign session.
 */
export function visibleMessageCondition(foreign: ForeignSessionRefs): SQL | undefined {
  const terms: SQL[] = [...foreign.sessionIds].map(
    (id) => sql`strpos(${supportCaseMessages.body}, ${id}) = 0`,
  );
  const pattern = foreignTransactionPattern(foreign.transactionIds);
  if (pattern != null) {
    terms.push(
      sql`NOT (${supportCaseMessages.senderType} = 'system' AND ${supportCaseMessages.body} ~ ${pattern})`,
    );
  }
  return terms.length === 0 ? undefined : and(...terms);
}
