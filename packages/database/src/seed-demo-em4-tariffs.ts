// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The AC tariffs of the discussion 64 demo garage (Tiefgarage Schlossberg,
// seed-demo-layout-plan.ts): three pricing groups, each with one AC tariff
// limited to that site and held to 8, 16 or 20 A. The drivers of six demo RFID
// cards get one group each, so their sessions there show different caps; at
// every other site the group has no tariff that applies, so those drivers keep
// their usual pricing. Each row is inserted only while it is missing and
// audited like the pricing routes do, so a rerun writes nothing.

import type postgres from 'postgres';
import { writeAudit } from './lib/audit.js';
import { pricingAssignmentAuditLog, pricingGroupAuditLog, tariffAuditLog } from './schema/audit.js';
import { EM4_DEMO_SITE_ID } from './seed-demo-layout-plan.js';

/** German VAT for the demo garage. */
export const EM4_TAX_RATE = '0.19';

export const EM4_DEMO_TARIFFS: ReadonlyArray<{
  groupId: string;
  tariffId: string;
  amps: number;
  /** Load management priority of the tariff: the faster tariff ranks higher. */
  loadPriority: number;
  /** The demo RFID cards whose drivers take this group. */
  tokens: readonly string[];
}> = [
  {
    groupId: 'pgr_demoem4amp08',
    tariffId: 'trf_demoem4amp08',
    amps: 8,
    loadPriority: 2,
    tokens: ['RFID-000001', 'RFID-000004'],
  },
  {
    groupId: 'pgr_demoem4amp16',
    tariffId: 'trf_demoem4amp16',
    amps: 16,
    loadPriority: 5,
    tokens: ['RFID-000002', 'RFID-000005'],
  },
  {
    groupId: 'pgr_demoem4amp20',
    tariffId: 'trf_demoem4amp20',
    amps: 20,
    loadPriority: 8,
    tokens: ['RFID-000003', 'RFID-000006'],
  },
];

function auditActor(actorUserId: string | null) {
  return {
    actor: actorUserId != null ? ('operator' as const) : ('system' as const),
    actorUserId,
  };
}

/** Seeds the groups, tariffs and driver assignments; returns how many rows it created. */
export async function seedEm4DemoTariffs(
  sql: postgres.Sql,
  actorUserId: string | null,
): Promise<number> {
  const [site] = await sql<{ id: string }[]>`SELECT id FROM sites WHERE id = ${EM4_DEMO_SITE_ID}`;
  if (site == null) return 0;
  const actor = auditActor(actorUserId);
  let created = 0;
  for (const t of EM4_DEMO_TARIFFS) {
    const name = `Tiefgarage Schlossberg AC ${String(t.amps)} A`;
    const groups = await sql<{ id: string }[]>`
      INSERT INTO pricing_groups (id, name, description)
      VALUES (${t.groupId}, ${name},
        ${`Demo data: AC charging at Tiefgarage Schlossberg held to ${String(t.amps)} A`})
      ON CONFLICT (id) DO NOTHING
      RETURNING id`;
    if (groups.length > 0) {
      created++;
      await writeAudit(
        { table: pricingGroupAuditLog, idColumn: 'pricing_group_id' },
        {
          entityId: t.groupId,
          entityIdSnapshot: t.groupId,
          action: 'created',
          ...actor,
          before: null,
          after: { id: t.groupId, name },
          notes: 'Demo data: pricing group created',
        },
      );
    }
    const tariffName = `AC ${String(t.amps)} A`;
    const tariffRows = await sql<{ id: string }[]>`
      INSERT INTO tariffs (id, pricing_group_id, name, price_per_kwh, charging_type, site_scope,
        max_current_a, load_priority, tax_rate)
      SELECT ${t.tariffId}, ${t.groupId}, ${tariffName}, '0.39', 'ac', 'selected', ${t.amps},
        ${t.loadPriority}, ${EM4_TAX_RATE}
      WHERE EXISTS (SELECT 1 FROM pricing_groups WHERE id = ${t.groupId})
      ON CONFLICT (id) DO NOTHING
      RETURNING id`;
    if (tariffRows.length > 0) {
      created++;
      await sql`
        INSERT INTO tariff_sites (tariff_id, site_id) VALUES (${t.tariffId}, ${EM4_DEMO_SITE_ID})
        ON CONFLICT DO NOTHING`;
      await writeAudit(
        { table: tariffAuditLog, idColumn: 'tariff_id' },
        {
          entityId: t.tariffId,
          entityIdSnapshot: t.tariffId,
          action: 'created',
          ...actor,
          before: null,
          after: {
            id: t.tariffId,
            pricingGroupId: t.groupId,
            name: tariffName,
            pricePerKwh: '0.39',
            chargingType: 'ac',
            siteScope: 'selected',
            siteIds: [EM4_DEMO_SITE_ID],
            maxCurrentA: t.amps,
            loadPriority: t.loadPriority,
            taxRate: EM4_TAX_RATE,
          },
          notes: 'Demo data: tariff created',
        },
      );
    }
    // A driver already in a pricing group keeps it.
    const assigned = await sql<{ driver_id: string }[]>`
      INSERT INTO pricing_group_drivers (pricing_group_id, driver_id)
      SELECT ${t.groupId}, dt.driver_id FROM driver_tokens dt
      WHERE dt.id_token = ANY(${[...t.tokens]}) AND dt.driver_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM pricing_groups WHERE id = ${t.groupId})
      ON CONFLICT (driver_id) DO NOTHING
      RETURNING driver_id`;
    for (const row of assigned) {
      created++;
      await writeAudit(
        { table: pricingAssignmentAuditLog, idColumn: 'pricing_assignment_id' },
        {
          entityId: row.driver_id,
          entityIdSnapshot: row.driver_id,
          action: 'created',
          ...actor,
          before: null,
          after: { scope: 'driver', driverId: row.driver_id, pricingGroupId: t.groupId },
          notes: 'Demo data: driver pricing group assigned',
        },
      );
    }
  }
  return created;
}
