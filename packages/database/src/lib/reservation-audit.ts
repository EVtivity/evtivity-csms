// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { reservationAuditLog } from '../schema/audit.js';
import { db as defaultDb } from '../config.js';
import { writeAudit, type AuditPool } from './audit.js';

export type ReservationAuditAction =
  | 'created'
  | 'updated'
  | 'cancelled'
  | 'expired'
  | 'used'
  | 'session_failed'
  // v0.1.45 (migration 0452).
  | 'station_rejected'
  | 'station_cancel_failed'
  | 'station_faulted'
  | 'fee_charged'
  | 'fee_failed'
  | 'taken_by_other'
  | 'activated';

export type ReservationAuditActor = 'operator' | 'driver' | 'system';

export interface WriteReservationAuditArgs {
  reservationId: string;
  action: ReservationAuditAction;
  actor: ReservationAuditActor;
  actorUserId?: string | null;
  actorDriverId?: string | null;
  driverIdBefore?: string | null;
  driverIdAfter?: string | null;
  tokenIdBefore?: string | null;
  tokenIdAfter?: string | null;
  evseIdBefore?: string | null;
  evseIdAfter?: string | null;
  statusBefore?: string | null;
  statusAfter?: string | null;
  startsAtBefore?: Date | null;
  startsAtAfter?: Date | null;
  expiresAtBefore?: Date | null;
  expiresAtAfter?: Date | null;
  /**
   * Why the change happened, as a stable code: the cancel reason of a
   * `cancelled` or `station_rejected` row, and the failure reason of a
   * `station_cancel_failed` or `fee_failed` row
   * (`RESERVATION_*_REASONS` in `@evtivity/lib/ai-insights`). Stored as
   * `after.reason`; the reservation insights read it with
   * `reservationAuditReason(after)`.
   */
  reason?: string | null;
  notes?: string | null;
  /**
   * The cancellation fee that was due when the reservation was cancelled, tax included, written
   * before it is charged. A cancel with it and no payment record means that the charge never
   * started. Stored as `after.cancellationFeeDueCents` and `after.currency`.
   */
  cancellationFeeDue?: { cents: number; currency: string };
}

/** The fields the caller gave, or null when it gave none. */
function snapshot(fields: Record<string, unknown>): Record<string, unknown> | null {
  const given = Object.entries(fields).filter(([, value]) => value !== undefined);
  return given.length > 0 ? Object.fromEntries(given) : null;
}

/**
 * Shared writer for `reservation_audit_log`. Every package that mutates a
 * reservation (api, worker, ocpp) calls this so the audit log is the single
 * source of truth for reservation lifecycle events.
 *
 * Thin wrapper over `writeAudit`. The legacy per-field columns
 * (driver_id_before / _after, token_id_before / _after, ...) were collapsed
 * into the unified `before` / `after` JSONB columns by migration 0035. We
 * still accept the same caller shape for ergonomics and pack the fields into
 * the JSONB here.
 *
 * Called after the change is stored: a failure is logged, never thrown, so the
 * type refuses a transaction (`AuditPool`).
 */
export async function writeReservationAudit(
  args: WriteReservationAuditArgs,
  db: AuditPool = defaultDb,
  logger?: { warn: (obj: unknown, msg?: string) => void },
): Promise<void> {
  const reason = args.reason != null && args.reason !== '' ? args.reason : null;
  const before = snapshot({
    driverId: args.driverIdBefore,
    tokenId: args.tokenIdBefore,
    evseId: args.evseIdBefore,
    status: args.statusBefore,
    startsAt: args.startsAtBefore,
    expiresAt: args.expiresAtBefore,
  });
  const after = snapshot({
    driverId: args.driverIdAfter,
    tokenId: args.tokenIdAfter,
    evseId: args.evseIdAfter,
    status: args.statusAfter,
    startsAt: args.startsAtAfter,
    expiresAt: args.expiresAtAfter,
    ...(reason != null ? { reason } : {}),
    cancellationFeeDueCents: args.cancellationFeeDue?.cents,
    currency: args.cancellationFeeDue?.currency,
  });

  await writeAudit(
    { table: reservationAuditLog, idColumn: 'reservation_id' },
    {
      entityId: args.reservationId,
      entityIdSnapshot: args.reservationId,
      action: args.action,
      actor: args.actor,
      actorUserId: args.actorUserId ?? null,
      actorDriverId: args.actorDriverId ?? null,
      before,
      after,
      notes: args.notes ?? null,
    },
    db,
    logger,
  );
}

/**
 * Return true when the PATCH diff actually changed at least one of the
 * audited fields. PATCH never mutates status (status transitions go through
 * cancel/expire/use code paths, not PATCH), so we don't compare it here --
 * a PATCH-induced status change is impossible by construction.
 */
export function reservationDiffChanged(
  before: {
    driverId?: string | null;
    tokenId?: string | null;
    evseId?: string | null;
    expiresAt?: Date | null;
  },
  after: {
    driverId?: string | null;
    tokenId?: string | null;
    evseId?: string | null;
    expiresAt?: Date | null;
  },
): boolean {
  const expiresBefore = before.expiresAt == null ? null : before.expiresAt.getTime();
  const expiresAfter = after.expiresAt == null ? null : after.expiresAt.getTime();
  return (
    (before.driverId ?? null) !== (after.driverId ?? null) ||
    (before.tokenId ?? null) !== (after.tokenId ?? null) ||
    (before.evseId ?? null) !== (after.evseId ?? null) ||
    expiresBefore !== expiresAfter
  );
}
