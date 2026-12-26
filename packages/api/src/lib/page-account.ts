// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply, FastifyRequest } from 'fastify';
import { PAGE_ACCOUNT_HEADER, SESSION_ACCOUNT_CHANGED } from '@evtivity/lib/page-account';

const HEADER = PAGE_ACCOUNT_HEADER.toLowerCase();
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Refuses a write from a page that was loaded for another account than the session it
 * sends: the tab is from before someone else signed in on this browser. True when
 * refused. A client that sends no header (the mobile app, an API key, a page of an older
 * release) is not checked.
 */
export async function refusedForPageAccount(
  request: FastifyRequest,
  reply: FastifyReply,
  accountId: string,
): Promise<boolean> {
  const page = request.headers[HEADER];
  if (typeof page !== 'string' || page === accountId || READ_METHODS.has(request.method)) {
    return false;
  }
  await reply.status(409).send({
    error: 'This page belongs to another sign-in. Load it again.',
    code: SESSION_ACCOUNT_CHANGED,
  });
  return true;
}
