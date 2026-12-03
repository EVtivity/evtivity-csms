// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { componentTaxLines, dimensionAmounts, parseSessionCostBreakdown } from '@evtivity/lib';
import { toIsoOrNull } from '@evtivity/database';
import type { InvoiceTx } from './invoice.service.js';

/**
 * The session facts an invoice line prints in its session table columns,
 * copied onto the line at issue and never read live afterwards.
 */
export interface InvoiceLineSessionDetails {
  siteName: string | null;
  stationName: string;
  unitName: string | null;
  evseId: number | null;
  connectorId: number | null;
  /** The RFID card label, else the last 4 characters of the card. */
  tokenLabel: string | null;
  driverName: string | null;
  startedAt: string | null;
  endedAt: string | null;
  durationSeconds: number | null;
  energyWh: number | null;
  pricePerKwh: string | null;
  transactionId: string | null;
  tariffId: string | null;
  tariffName: string | null;
  /** Net amount of each billed component, in cents. */
  components: Partial<Record<'energy' | 'time' | 'sessionFee' | 'idleFee', number>>;
}

interface SessionRow extends Record<string, unknown> {
  id: string;
  site_name: string | null;
  station_name: string;
  unit_name: string | null;
  evse_number: number | null;
  connector_number: number | null;
  token_label: string | null;
  token_value: string | null;
  first_name: string | null;
  last_name: string | null;
  started_at: Date | string | null;
  ended_at: Date | string | null;
  energy_delivered_wh: string | null;
  tariff_price_per_kwh: string | null;
  transaction_id: string | null;
  tariff_id: string | null;
  tariff_name: string | null;
  cost_breakdown: unknown;
}

function iso(value: Date | string | null): string | null {
  return toIsoOrNull(value);
}

/** The last 4 characters of a card, never the whole card. */
function tokenTail(value: string | null): string | null {
  if (value == null || value === '') return null;
  return `…${value.slice(-4)}`;
}

function components(costBreakdown: unknown): InvoiceLineSessionDetails['components'] {
  const breakdown = parseSessionCostBreakdown(costBreakdown);
  if (breakdown == null) return {};
  const lines = componentTaxLines(breakdown);
  if (lines == null) return {};
  const out: InvoiceLineSessionDetails['components'] = {};
  for (const line of lines) {
    const amounts = dimensionAmounts(line, breakdown.basis);
    const add = (key: keyof InvoiceLineSessionDetails['components'], cents: number): void => {
      if (cents !== 0) out[key] = (out[key] ?? 0) + cents;
    };
    add('energy', amounts.energyCostCents.netCents);
    add('time', amounts.timeCostCents.netCents);
    add('sessionFee', amounts.sessionFeeCents.netCents);
    add('idleFee', amounts.idleFeeCents.netCents);
  }
  return out;
}

export function sessionDetailsFromRow(row: SessionRow): InvoiceLineSessionDetails {
  const startedAt = iso(row.started_at);
  const endedAt = iso(row.ended_at);
  const driverName = [row.first_name, row.last_name]
    .filter((p): p is string => p != null && p.trim() !== '')
    .join(' ');
  return {
    siteName: row.site_name,
    stationName: row.station_name,
    unitName: row.unit_name,
    evseId: row.evse_number,
    connectorId: row.connector_number,
    tokenLabel:
      row.token_label != null && row.token_label.trim() !== ''
        ? row.token_label.trim()
        : tokenTail(row.token_value),
    driverName: driverName !== '' ? driverName : null,
    startedAt,
    endedAt,
    durationSeconds:
      startedAt != null && endedAt != null
        ? Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000))
        : null,
    energyWh: row.energy_delivered_wh != null ? Number(row.energy_delivered_wh) : null,
    pricePerKwh: row.tariff_price_per_kwh,
    transactionId: row.transaction_id,
    tariffId: row.tariff_id,
    tariffName: row.tariff_name,
    components: components(row.cost_breakdown),
  };
}

/** The session details of the given sessions, read in the issue transaction. */
export async function loadSessionDetails(
  tx: InvoiceTx,
  sessionIds: readonly string[],
): Promise<Map<string, InvoiceLineSessionDetails>> {
  const details = new Map<string, InvoiceLineSessionDetails>();
  if (sessionIds.length === 0) return details;
  const rows = await tx.execute<SessionRow>(sql`
    SELECT cs.id, si.name AS site_name, st.station_id AS station_name, su.name AS unit_name,
      e.evse_id AS evse_number, c.connector_id AS connector_number,
      dt.label AS token_label, dt.id_token AS token_value,
      d.first_name, d.last_name, cs.started_at, cs.ended_at, cs.energy_delivered_wh,
      cs.tariff_price_per_kwh, cs.transaction_id, cs.tariff_id, t.name AS tariff_name,
      cs.cost_breakdown
    FROM charging_sessions cs
    JOIN charging_stations st ON st.id = cs.station_id
    LEFT JOIN sites si ON si.id = st.site_id
    LEFT JOIN evses e ON e.id = cs.evse_id
    LEFT JOIN station_units su ON su.id = e.unit_id
    LEFT JOIN connectors c ON c.id = cs.connector_id
    LEFT JOIN driver_tokens dt ON dt.id = cs.token_id
    LEFT JOIN drivers d ON d.id = cs.driver_id
    LEFT JOIN tariffs t ON t.id = cs.tariff_id
    WHERE cs.id IN (${sql.join(
      sessionIds.map((id) => sql`${id}`),
      sql`, `,
    )})
  `);
  for (const row of rows) details.set(row.id, sessionDetailsFromRow(row));
  return details;
}
