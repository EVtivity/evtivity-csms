// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Operator re-bill of a session the CSMS gave up ending (stopped reason
// EndRequestFailed: faulted, cost zeroed, hold cancelled). The API service
// packages/api/src/services/session-rebill.service.ts is the only caller: it
// claims the session, prices it here with the one cost assembly
// (session-pricing.ts), takes the payment, and completes it. The completion is
// the only path that moves a session from `faulted` to `completed` (P5
// override, audited by the caller).

import type postgres from 'postgres';
import { createLogger, type SessionCostBreakdown } from '@evtivity/lib';
import { loadElectricityRatePeriodsForSite, sessionElectricityCost } from './electricity-rate.js';
import {
  closeSegmentsAt,
  loadSessionPricing,
  priceSession,
  sessionIdleMinutesAt,
} from './session-pricing.js';
import { SESSION_END_FAILED_REASON } from './session-end-request.js';
import { toDateOrNull } from './raw-timestamp.js';
import { readBillableCents } from './running-session-limits.js';
import type { RawTimestamp } from './raw-timestamp.js';
import type { SessionPricingRow } from './session-pricing.js';

const logger = createLogger('session-rebill');

/** How long a re-bill claim holds before another request may take it over (a request that died). */
export const SESSION_REBILL_LEASE_SECONDS = 300;

/** The final state a re-bill writes: billed through the platform, or left to manual billing. */
export type SessionRebillOutcome = 'billed' | 'manual';

/**
 * Claims a session for a re-bill: `rebill_status = 'in_progress'` with a lease,
 * only while it is faulted with stopped reason EndRequestFailed and not
 * re-billed, or its claim expired. One request wins; the others get false.
 */
export async function claimSessionRebill(sql: postgres.Sql, sessionId: string): Promise<boolean> {
  const rows = await sql`
    UPDATE charging_sessions
    SET rebill_status = 'in_progress', rebill_claimed_at = now()
    WHERE id = ${sessionId}
      AND status = 'faulted'
      AND stopped_reason = ${SESSION_END_FAILED_REASON}
      AND (rebill_status IS NULL
        OR (rebill_status = 'in_progress'
          AND rebill_claimed_at < now() - make_interval(secs => ${SESSION_REBILL_LEASE_SECONDS})))
    RETURNING id
  `;
  return rows.length > 0;
}

/** Gives a claim back (nothing was billed), so the session can be re-billed again. */
export async function releaseSessionRebill(sql: postgres.Sql, sessionId: string): Promise<void> {
  await sql`
    UPDATE charging_sessions
    SET rebill_status = NULL, rebill_claimed_at = NULL
    WHERE id = ${sessionId} AND rebill_status = 'in_progress'
  `;
}

export interface RebillPricing {
  breakdown: SessionCostBreakdown;
  /** The billed end: the session's last meter value, at most its fault time. */
  endedAt: Date;
  energyWh: number;
}

interface RebillInput {
  session: SessionPricingRow;
  endedAt: Date;
  energyWh: number;
}

/** The session and its billed end, null for an unknown or unstarted one, or one without a tariff. */
async function loadRebillInput(sql: postgres.Sql, sessionId: string): Promise<RebillInput | null> {
  const session = await loadSessionPricing(sql, sessionId);
  if (session?.tariffId == null) return null;
  const [row] = await sql`
    SELECT cs.ended_at, cs.energy_delivered_wh,
           COALESCE(GREATEST(cs.judged_at, cs.meter_last_register_at),
             (SELECT max(mv.timestamp) FROM meter_values mv WHERE mv.session_id = cs.id)) AS last_reading_at
    FROM charging_sessions cs
    WHERE cs.id = ${sessionId}
  `;
  if (row == null) return null;
  const faultedAt = toDateOrNull(row.ended_at as RawTimestamp);
  let endedAt = toDateOrNull(row.last_reading_at as RawTimestamp) ?? session.startedAt;
  if (faultedAt != null && endedAt > faultedAt) endedAt = faultedAt;
  if (endedAt < session.startedAt) endedAt = session.startedAt;
  return { session, endedAt, energyWh: Number(row.energy_delivered_wh ?? 0) };
}

/**
 * Prices a session the CSMS gave up ending, as the Ended projection prices a
 * CSMS end: at its last update (the last meter value of the session, at most
 * the time it was faulted; its start without meter values) with the energy
 * metered so far. Its segments end there as the Ended projection ends them
 * (closeSegmentsAt, finding B6): a segment a switch opened at or after the
 * billed end is removed, and the latest remaining segment, which the give-up
 * closed at the fault time without an end reading, is closed at the billed
 * end with the energy. A retry closes it again with the same values. A money
 * limit of the fleet or RFID card does not cap it: the operator bills it on
 * purpose and is told before (previewRebill). Null for an unknown or
 * unstarted session, or one without a tariff snapshot.
 */
export async function priceRebill(
  sql: postgres.Sql,
  sessionId: string,
): Promise<RebillPricing | null> {
  const input = await loadRebillInput(sql, sessionId);
  if (input == null) return null;
  const { session, endedAt, energyWh } = input;
  // Never negative: an idle period opened after the billed end adds nothing.
  const idleMinutes = sessionIdleMinutesAt(session, endedAt);

  await closeSegmentsAt(sql, sessionId, endedAt, energyWh, idleMinutes);

  const breakdown = await priceSession(sql, session, endedAt, energyWh);
  return breakdown == null ? null : { breakdown, endedAt, energyWh };
}

export interface RebillPreview {
  amountCents: number;
  /** The amount passes what a money limit of its fleet or RFID card leaves (its month's use). */
  passesLimit: boolean;
}

/** What priceRebill would bill, without writing anything. Null as there. */
export async function previewRebill(
  sql: postgres.Sql,
  sessionId: string,
): Promise<RebillPreview | null> {
  const input = await loadRebillInput(sql, sessionId);
  if (input == null) return null;
  // priceSession reads the segments as closeSegmentsAt leaves them (segmentsAt).
  const breakdown = await priceSession(sql, input.session, input.endedAt, input.energyWh);
  if (breakdown == null) return null;
  const leaves = await readBillableCents(sql, sessionId, input.endedAt, true);
  const amountCents = breakdown.grossCents;
  return { amountCents, passesLimit: leaves != null && amountCents > leaves };
}

/**
 * The electricity cost of a re-billed session, as the session end projection
 * computes it (sessionElectricityCost), until the billed end, with the rates and
 * the timezone of the session's own site (charging_sessions.site_id, where it
 * happened). Null without a site, a matching period or energy, and when the
 * rates cannot be read: that never blocks the re-bill.
 */
export async function rebillElectricityCostCents(
  sql: postgres.Sql,
  sessionId: string,
  endedAt: Date,
  energyWh: number,
): Promise<number | null> {
  const [row] = await sql`
    SELECT s.site_id, si.timezone, s.started_at
    FROM charging_sessions s
    LEFT JOIN sites si ON si.id = s.site_id
    WHERE s.id = ${sessionId}
  `;
  const siteId = row?.['site_id'] as string | null | undefined;
  if (siteId == null) return null;
  const startedAt = row?.['started_at'] as string | Date | null | undefined;
  const cost = await sessionElectricityCost(
    sql,
    {
      id: sessionId,
      startedAt: startedAt == null ? null : new Date(startedAt),
      endedAt,
      energyWh,
      timezone: row?.['timezone'] as string | null | undefined,
    },
    await loadElectricityRatePeriodsForSite(siteId).catch((err: unknown) => {
      logger.warn({ err, siteId, sessionId }, 'Electricity rates not read for a re-bill');
      return [];
    }),
  );
  return cost.costCents;
}

/**
 * Completes a re-billed session (the P5 override): `faulted` to `completed`
 * only for a session with stopped reason EndRequestFailed whose re-bill claim
 * is held, with the billed end, the final (and running) cost and its split, as
 * storeFinalCost stores it, the electricity cost when it has none
 * (rebillElectricityCostCents), and `rebill_status` billed or manual. The
 * stopped reason stays. Returns whether the session changed.
 */
export async function completeRebilledSession(
  sql: postgres.Sql,
  input: {
    sessionId: string;
    breakdown: SessionCostBreakdown;
    endedAt: Date;
    /** The billed energy (RebillPricing.energyWh). */
    energyWh: number;
    outcome: SessionRebillOutcome;
  },
): Promise<boolean> {
  const { breakdown } = input;
  const electricityCostCents = await rebillElectricityCostCents(
    sql,
    input.sessionId,
    input.endedAt,
    input.energyWh,
  );
  const rows = await sql`
    UPDATE charging_sessions
    SET status = 'completed',
        ended_at = ${input.endedAt.toISOString()},
        final_cost_cents = ${breakdown.grossCents},
        current_cost_cents = ${breakdown.grossCents},
        net_cents = ${breakdown.netCents},
        tax_cents = ${breakdown.taxCents},
        cost_breakdown = ${sql.json(breakdown)},
        electricity_cost_cents = COALESCE(electricity_cost_cents, ${electricityCostCents}::integer),
        rebill_status = ${input.outcome},
        rebill_claimed_at = NULL,
        updated_at = now()
    WHERE id = ${input.sessionId}
      AND status = 'faulted'
      AND stopped_reason = ${SESSION_END_FAILED_REASON}
      AND rebill_status = 'in_progress'
    RETURNING id
  `;
  return rows.length > 0;
}
