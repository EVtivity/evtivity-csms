// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { previewSession, priceSessionAt, readBillableCents } from '@evtivity/database';
import type { Arrival } from '@evtivity/lib/session-judge';
import type { TimedRegister } from './meter-units.js';

/** The cost of a transaction at a moment of its TransactionEvent. */
export interface TransactionCost {
  /** Cost in cents of the session currency. */
  totalCostCents: number;
}

/**
 * True for the end of a transaction the EV never joined: the station timed
 * out waiting for the cable (2.1 triggerReason `EVConnectTimeout` or
 * stoppedReason `Timeout`) and no energy was delivered. The session ends
 * `failed` and is not billed: the CSMS answers totalCost 0 (C20.FR.02/03) and
 * the driver's hold is cancelled. OCPP 1.6 has no such end: its transaction
 * starts only once the cable is connected (ConnectionTimeOut cancels the
 * authorization before any StartTransaction), and its stop reasons have no
 * Timeout.
 */
export function isUnbilledTimeoutEnd(end: {
  triggerReason: string | null | undefined;
  stoppedReason: string | null | undefined;
  energyWh: number;
}): boolean {
  return (
    (end.triggerReason === 'EVConnectTimeout' || end.stoppedReason === 'Timeout') &&
    end.energyWh === 0
  );
}

interface CostSession {
  id: string;
  status: string;
  tariffId: string | null;
  finalCostCents: number | null;
}

async function costSession(
  sql: postgres.Sql,
  stationId: string,
  transactionId: string,
): Promise<CostSession | null> {
  const [row] = await sql`
    SELECT s.id, s.status, s.tariff_id, s.final_cost_cents
    FROM charging_sessions s
    JOIN charging_stations st ON st.id = s.station_id
    WHERE st.station_id = ${stationId} AND s.transaction_id = ${transactionId}
    LIMIT 1
  `;
  if (row == null) return null;
  return {
    id: row.id as string,
    status: row.status as string,
    tariffId: row.tariff_id as string | null,
    finalCostCents: row.final_cost_cents as number | null,
  };
}

/**
 * The final cost of an ended transaction for the 2.x TransactionEventResponse
 * totalCost (I03.FR.02): the one the Ended projection stored, so the station shows
 * what is billed. A session without a tariff, faulted or failed costs 0 (I03.FR.04,
 * C20.FR.03). Null while the session is not ended.
 */
export async function finalTransactionCost(
  sql: postgres.Sql,
  stationId: string,
  transactionId: string,
): Promise<TransactionCost | null> {
  const session = await costSession(sql, stationId, transactionId);
  if (session == null || session.status === 'active') return null;
  if (
    session.status === 'completed' &&
    session.tariffId != null &&
    session.finalCostCents == null
  ) {
    return null;
  }
  return { totalCostCents: session.finalCostCents ?? 0 };
}

/**
 * The running cost of a transaction at an event, for the totalCost of Started and
 * Updated (I02 alternative scenario). The caller first waits for the projections
 * the session row depends on. Time and energy are what the projection of this event
 * stores (`previewSession`). Null when the Started event is not projected.
 */
export async function transactionCostAt(
  sql: postgres.Sql,
  params: {
    stationId: string;
    transactionId: string;
    stationAt: Date;
    arrival: Arrival;
    readings: readonly TimedRegister[];
  },
): Promise<TransactionCost | null> {
  const session = await costSession(sql, params.stationId, params.transactionId);
  if (session == null) return null;
  // The payment gate or another stop path ended the session without charging it
  // (P5), or it is not billed: no tariff, a free vend site (I03.FR.04).
  if (session.status === 'faulted' || session.status === 'failed') {
    return { totalCostCents: session.finalCostCents ?? 0 };
  }
  if (session.tariffId == null) return { totalCostCents: 0 };

  const measured = await previewSession(sql, {
    sessionId: session.id,
    stationAt: params.stationAt,
    arrival: params.arrival,
    samples: params.readings.map((r) => ({ ...r, stationAt: new Date(r.stationAt) })),
  });
  if (measured == null) return null;
  const breakdown = await priceSessionAt(sql, session.id, measured.at, measured.energyWh);
  if (breakdown == null) return { totalCostCents: 0 };
  // At most what a money limit leaves, as the projection of this event stores it.
  const billable = await readBillableCents(sql, session.id, measured.at);
  return { totalCostCents: Math.min(breakdown.grossCents, billable ?? breakdown.grossCents) };
}
