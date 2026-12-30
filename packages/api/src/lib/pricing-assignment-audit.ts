// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  driverAuditLog,
  fleetAuditLog,
  insertAudits,
  pricingAssignmentAuditLog,
  siteAuditLog,
  stationAuditLog,
  type AuditDb,
} from '@evtivity/database';
import type { getAuditActor } from './audit-actor.js';
import type { PricingGroupUser } from './pricing-group-usage.js';

const SCOPES = [
  {
    kind: 'stations',
    scope: 'station',
    id: 'stationId',
    table: stationAuditLog,
    idColumn: 'station_id',
  },
  { kind: 'sites', scope: 'site', id: 'siteId', table: siteAuditLog, idColumn: 'site_id' },
  {
    kind: 'drivers',
    scope: 'driver',
    id: 'driverId',
    table: driverAuditLog,
    idColumn: 'driver_id',
  },
  { kind: 'fleets', scope: 'fleet', id: 'fleetId', table: fleetAuditLog, idColumn: 'fleet_id' },
] as const;

/**
 * Tells the history of every station, site, driver and fleet of a deleted pricing group that it
 * lost the group, in the transaction of the delete. The name is kept: the group is gone, so its ID
 * alone says nothing to a reader.
 */
export async function auditLostPricingGroup(
  tx: AuditDb,
  group: { id: string; name: string },
  users: Record<PricingGroupUser, string[]>,
  actor: ReturnType<typeof getAuditActor>,
): Promise<void> {
  const before = { pricingGroupId: group.id, pricingGroupName: group.name };
  for (const { kind, scope, id, table, idColumn } of SCOPES) {
    const rows = users[kind].map((entityId) => ({
      entityId,
      entityIdSnapshot: entityId,
      ...actor,
    }));
    await insertAudits(
      tx,
      { table, idColumn },
      rows.map((row) => ({ ...row, action: 'pricing_assignment_changed', before })),
    );
    await insertAudits(
      tx,
      { table: pricingAssignmentAuditLog, idColumn: 'pricing_assignment_id' },
      rows.map((row) => ({
        ...row,
        action: 'deleted',
        before: { scope, [id]: row.entityId, pricingGroupId: group.id },
      })),
    );
  }
}
