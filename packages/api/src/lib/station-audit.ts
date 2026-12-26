// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';
import { db, stationAuditLog, writeAudit } from '@evtivity/database';
import { getAuditActor } from './audit-actor.js';
import type { AuditChange } from '@evtivity/database';

/** Station audit actions written by the request-scoped helper below. */
export type StationAuditAction = (typeof stationAuditLog.action.enumValues)[number];

export interface StationAuditChange<B, A> extends AuditChange<B, A> {
  notes?: string | null;
}

/**
 * Writes one `station_audit_log` row for an operator request, after the
 * mutation succeeded. Fail-open: writeAudit logs a failed insert at warn and
 * never throws, so the response is unaffected.
 */
export async function auditStationChange<B, A>(
  request: FastifyRequest,
  stationId: string,
  action: StationAuditAction,
  change: StationAuditChange<B, A>,
): Promise<void> {
  await writeAudit<unknown, unknown>(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: stationId,
      entityIdSnapshot: stationId,
      action,
      ...getAuditActor(request),
      before: change.before ?? null,
      after: change.after ?? null,
      facts: change.facts,
      notes: change.notes ?? null,
    },
    db,
    request.log,
  );
}
