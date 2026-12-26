// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, sql } from 'drizzle-orm';
import {
  client,
  db,
  drivers,
  fleets,
  isFleetEnabled,
  userFleetAssignments,
  userPermissions,
  users,
} from '@evtivity/database';
import { dispatchSystemNotification } from '@evtivity/lib';
import type { ServiceLogger } from '@evtivity/lib';
import { ALL_TEMPLATES_DIRS } from './template-dirs.js';

export type FleetInvitationOutcomeEvent =
  | 'fleet.InvitationAccepted'
  | 'fleet.InvitationDeclined'
  | 'fleet.InvitationExpired';

/** The permission a fleet user needs to manage its fleets' members. */
const FLEET_MEMBERS_WRITE = 'fleetMembers:write';
/** The permission an operator needs to manage a fleet's members. */
const FLEETS_WRITE = 'fleets:write';

/**
 * Whether the user may still manage the fleet's members: a fleet user while
 * assigned to the fleet, an operator with access to every site (or, for a
 * fleet without a pricing group and account billing, any operator), each
 * holding the member permission of its scope.
 */
async function mayStillManageMembers(
  user: { id: string; accessScope: string; hasAllSiteAccess: boolean },
  fleetId: string,
): Promise<boolean> {
  if (user.accessScope === 'fleets') {
    const [assignment] = await db
      .select({ id: userFleetAssignments.id })
      .from(userFleetAssignments)
      .where(
        and(eq(userFleetAssignments.userId, user.id), eq(userFleetAssignments.fleetId, fleetId)),
      )
      .limit(1);
    if (assignment == null) return false;
  } else if (!user.hasAllSiteAccess) {
    const [fleet] = await db
      .select({
        restricted: sql<boolean>`(${fleets.accountBillingEnabled} OR exists (select 1 from pricing_group_fleets pgf where pgf.fleet_id = ${fleets.id}))`,
      })
      .from(fleets)
      .where(eq(fleets.id, fleetId));
    if (fleet == null || fleet.restricted) return false;
  }
  const permission = user.accessScope === 'fleets' ? FLEET_MEMBERS_WRITE : FLEETS_WRITE;
  const [held] = await db
    .select({ id: userPermissions.userId })
    .from(userPermissions)
    .where(and(eq(userPermissions.userId, user.id), eq(userPermissions.permission, permission)))
    .limit(1);
  return held != null;
}

/** The driver who confirmed this address: the notice names it, also when nobody answered. */
async function confirmedDriverOf(email: string): Promise<string | undefined> {
  const [driver] = await db
    .select({ id: drivers.id })
    .from(drivers)
    .where(
      and(eq(sql`lower(${drivers.email})`, email.toLowerCase()), eq(drivers.emailVerified, true)),
    );
  return driver?.id;
}

/**
 * Tells the user who sent a fleet invitation that it was accepted, declined
 * or expired. Nothing goes out while Fleets is off (a failed read counts as
 * off), nor to a deleted or inactive user or one that may no longer manage
 * the fleet's members. Fail-open: the invitation already changed.
 */
export async function notifyFleetInvitationInviter(
  event: FleetInvitationOutcomeEvent,
  invitation: {
    id: string;
    fleetId: string;
    invitedByUserId: string | null;
    email: string;
    fleetName: string;
    driverName?: string | undefined;
    /** The driver the notice names, once there is one. */
    driverId?: string | null | undefined;
  },
  log: ServiceLogger,
): Promise<void> {
  if (invitation.invitedByUserId == null) return;
  try {
    if (!(await isFleetEnabled({ failClosed: true }))) return;
    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        firstName: users.firstName,
        lastName: users.lastName,
        language: users.language,
        isActive: users.isActive,
        accessScope: users.accessScope,
        hasAllSiteAccess: users.hasAllSiteAccess,
      })
      .from(users)
      .where(eq(users.id, invitation.invitedByUserId));
    if (user == null || !user.isActive) return;
    if (!(await mayStillManageMembers(user, invitation.fleetId))) return;
    await dispatchSystemNotification(
      client,
      event,
      {
        email: user.email,
        firstName: user.firstName ?? undefined,
        lastName: user.lastName ?? undefined,
        language: user.language,
        userId: user.id,
        aboutDriverId: invitation.driverId ?? (await confirmedDriverOf(invitation.email)),
      },
      {
        firstName: user.firstName ?? '',
        lastName: user.lastName ?? '',
        fleetName: invitation.fleetName,
        inviteeEmail: invitation.email,
        driverName: invitation.driverName ?? '',
      },
      ALL_TEMPLATES_DIRS,
    );
  } catch (err) {
    log.warn({ err, invitationId: invitation.id, event }, 'Fleet invitation notice not sent');
  }
}
