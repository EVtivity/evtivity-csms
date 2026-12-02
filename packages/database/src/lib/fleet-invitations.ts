// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import type { FleetInvitationStatus } from '../schema/identity.js';

/** Days an emailed fleet invitation stays open. */
export const FLEET_INVITATION_TTL_DAYS = 7;

/** When an invitation sent now expires. */
export function fleetInvitationExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + FLEET_INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * The one rule for whether an invitation can still join a driver: pending and
 * not past its expiry. The expiry cron marks old rows later; until then a
 * pending row past its expiry is closed all the same.
 */
export function invitationIsOpen(
  row: { status: string; expiresAt: Date | string },
  now: Date = new Date(),
): boolean {
  return row.status === 'pending' && new Date(row.expiresAt).getTime() > now.getTime();
}

/** The status a reader shows: a pending row past its expiry reads as expired. */
export function effectiveInvitationStatus(
  row: { status: FleetInvitationStatus; expiresAt: Date | string },
  now: Date = new Date(),
): FleetInvitationStatus {
  return row.status === 'pending' && !invitationIsOpen(row, now) ? 'expired' : row.status;
}

export interface ExpiredFleetInvitation {
  id: string;
  fleetId: string;
  fleetName: string;
  email: string;
  invitedByUserId: string | null;
}

/**
 * Marks every pending invitation past its expiry as expired, at most `limit`
 * a run, and returns them. The guarded UPDATE moves each row once, so two
 * workers never expire or report one twice.
 */
export async function expireFleetInvitations(
  sql: postgres.Sql,
  limit = 500,
): Promise<ExpiredFleetInvitation[]> {
  const rows = await sql<
    {
      id: string;
      fleet_id: string;
      fleet_name: string;
      email: string;
      invited_by_user_id: string | null;
    }[]
  >`
    WITH due AS (
      SELECT id FROM fleet_invitations
      WHERE status = 'pending' AND expires_at <= now()
      ORDER BY expires_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE fleet_invitations fi
    SET status = 'expired', responded_at = now()
    FROM due, fleets f
    WHERE fi.id = due.id AND f.id = fi.fleet_id AND fi.status = 'pending'
    RETURNING fi.id, fi.fleet_id, f.name AS fleet_name, fi.email, fi.invited_by_user_id
  `;
  return rows.map((r) => ({
    id: r.id,
    fleetId: r.fleet_id,
    fleetName: r.fleet_name,
    email: r.email,
    invitedByUserId: r.invited_by_user_id,
  }));
}
