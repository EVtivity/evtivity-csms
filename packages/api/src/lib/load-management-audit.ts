// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';
import { db, siteAuditLog, stationAuditLog, writeAudit } from '@evtivity/database';
import type { AuditChange, LoadTreeWriteContext } from '@evtivity/database';
import { getAuditActor } from './audit-actor.js';

/**
 * Site audit row for a load management change (configuration, panel, circuit,
 * unmanaged load). Fail-open: writeAudit logs and continues.
 */
export async function writeSiteLoadManagementAudit<B, A>(
  request: FastifyRequest,
  siteId: string,
  change: AuditChange<B, A> & { notes: string },
): Promise<void> {
  await writeAudit<unknown, unknown>(
    { table: siteAuditLog, idColumn: 'site_id' },
    {
      entityId: siteId,
      entityIdSnapshot: siteId,
      action: 'load_management_changed',
      ...getAuditActor(request),
      before: change.before,
      after: change.after,
      facts: change.facts,
      notes: change.notes,
    },
    db,
    request.log,
  );
}

/** Station `updated` audit row for a load management field of the station. */
export async function writeStationLoadAudit<B, A>(
  request: FastifyRequest,
  stationId: string,
  change: AuditChange<B, A> & { notes: string },
): Promise<void> {
  await writeAudit<unknown, unknown>(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: stationId,
      entityIdSnapshot: stationId,
      action: 'updated',
      ...getAuditActor(request),
      before: change.before,
      after: change.after,
      facts: change.facts,
      notes: change.notes,
    },
    db,
    request.log,
  );
}

/**
 * The caller of a panel or circuit write (`@evtivity/database` load
 * management tree writer, which records the site audit row).
 */
export function loadTreeContext(request: FastifyRequest): LoadTreeWriteContext {
  return { ...getAuditActor(request), logger: request.log };
}
