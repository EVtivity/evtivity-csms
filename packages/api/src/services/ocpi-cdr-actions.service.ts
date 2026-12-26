// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What an operator does to one open CDR of ours, for the routes of one CDR and
// of every held credit of a partner.

import type { FastifyRequest } from 'fastify';
import {
  claimCdrPushRetry,
  db,
  sessionAuditLog,
  settleCreditOutside,
  writeAudit,
} from '@evtivity/database';
import type { getAuditActor } from '../lib/audit-actor.js';
import { publishOcpiCdrRequest } from '../lib/ocpi-cdr-request.js';

export interface CdrAuditor {
  actor: ReturnType<typeof getAuditActor>;
  log: FastifyRequest['log'];
}

/** Pushes a failed CDR again or sends a held credit; audited. */
export async function pushCdrAgain(id: string, { actor, log }: CdrAuditor) {
  const result = await claimCdrPushRetry(id);
  if (result.status !== 'claimed') return result;
  await writeAudit(
    { table: sessionAuditLog, idColumn: 'session_id' },
    {
      entityId: result.chargingSessionId,
      entityIdSnapshot: result.chargingSessionId,
      action: 'cdr_push_retried',
      ...actor,
      before: { cdrId: id, pushStatus: result.held ? 'held' : 'failed' },
      after: { cdrId: id, pushStatus: 'pending' },
      facts: { partnerId: result.partnerId },
      notes: null,
    },
    db,
    log,
  );
  await publishOcpiCdrRequest({ cdrId: id, retry: result.retry });
  return result;
}

/** Ends a credit without sending it, and lets the session's next CDR go; audited. */
export async function settleCdrOutside(id: string, reason: string, { actor, log }: CdrAuditor) {
  const result = await settleCreditOutside(id);
  if (result.status !== 'settled') return result;
  await writeAudit(
    { table: sessionAuditLog, idColumn: 'session_id' },
    {
      entityId: result.chargingSessionId,
      entityIdSnapshot: result.chargingSessionId,
      action: 'cdr_settled_outside',
      ...actor,
      before: { cdrId: id, pushStatus: result.before },
      after: { cdrId: id, pushStatus: 'settled_outside' },
      facts: { partnerId: result.partnerId },
      notes: reason,
    },
    db,
    log,
  );
  // The CDR that waited for this credit goes now.
  await publishOcpiCdrRequest({ cdrId: id });
  return result;
}
