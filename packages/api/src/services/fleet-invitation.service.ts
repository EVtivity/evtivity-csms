// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import argon2 from 'argon2';
import { and, asc, count, desc, eq, gt, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { AppError, dispatchDriverNotification, dispatchSystemNotification } from '@evtivity/lib';
import type { UserAccessScope } from '@evtivity/lib/user-access-scope';
import {
  db,
  client,
  drivers,
  fleets,
  fleetDrivers,
  fleetInvitations,
  users,
  userFleetAssignments,
  userPermissions,
  fleetAuditLog,
  driverAuditLog,
  writeAudit,
  isFleetEnabled,
  getCompanyName,
  getDriverDefaults,
  loadBillingMemberships,
  pickAccountBilling,
  pgErrorCode,
  PG_UNIQUE_VIOLATION,
  fleetInvitationExpiry,
  invitationIsOpen,
  effectiveInvitationStatus,
  FLEET_INVITATION_TTL_DAYS,
} from '@evtivity/database';
import type { FleetInvitationStatus } from '@evtivity/database';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';
import { notifyFleetInvitationInviter } from '@evtivity/services/fleet-invitation-notice';
import { generateUserToken, hashUserToken } from '../lib/user-token.js';
import { emailEquals } from '../lib/email-match.js';
import { assertPassword } from '../lib/password-validation.js';
import { config } from '../lib/config.js';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import { notifyMemberJoined } from './fleet.service.js';
import {
  finishInvitationActivation,
  setFirstPasswordFromInvitation,
} from './driver-portal-access.service.js';

// The only writer of `fleet_invitations` and of the memberships an invitation
// creates. The worker's expiry goes through `expireFleetInvitations`.

export interface FleetInvitationLimits {
  /** Invitations (and so invitation emails) one fleet may send one address in 24 hours. */
  perAddressPerDay: number;
  /** Invitations one user may send in an hour. */
  perUserPerHour: number;
  /** Invitations one fleet may get in 24 hours. */
  perFleetPerDay: number;
}

/** The invitation limits of this deployment (environment variables, read at start). */
export function fleetInvitationLimits(): FleetInvitationLimits {
  return {
    perAddressPerDay: config.FLEET_INVITATION_ADDRESS_DAILY_LIMIT,
    perUserPerHour: config.FLEET_INVITATION_USER_HOURLY_LIMIT,
    perFleetPerDay: config.FLEET_INVITATION_FLEET_DAILY_LIMIT,
  };
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Which invitation limit refused a send. */
export type FleetInvitationLimit = 'address' | 'user' | 'fleet';

/**
 * 429 FLEET_INVITATION_RATE_LIMITED naming the limit that refused the send, its
 * size and the seconds until the oldest counted invitation leaves its window.
 * The counts are of the caller's own sends, its fleet and the address it typed,
 * so the reply tells nothing about whether the address has an account.
 */
export class FleetInvitationRateLimitedError extends AppError {
  constructor(
    public readonly limit: FleetInvitationLimit,
    public readonly max: number,
    public readonly retryAfterSeconds: number,
  ) {
    super('Too many invitations were sent. Try again later.', 429, 'FLEET_INVITATION_RATE_LIMITED');
    this.name = 'FleetInvitationRateLimitedError';
  }
}

/** The permission a fleet user needs to manage its fleets' members. */
export const FLEET_MEMBERS_WRITE = 'fleetMembers:write';
/** The permission an operator needs to manage a fleet's members. */
export const FLEETS_WRITE = 'fleets:write';

const FLEET_AUDIT = { table: fleetAuditLog, idColumn: 'fleet_id' };
const DRIVER_AUDIT = { table: driverAuditLog, idColumn: 'driver_id' };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface InvitationContext {
  /** The signed-in user (an API key acts as its user). */
  userId: string;
  actor: AuditActorInfo;
  log: FastifyBaseLogger;
}

const fleetNotFound = (): AppError => new AppError('Fleet not found', 404, 'FLEET_NOT_FOUND');
const invitationNotFound = (): AppError =>
  new AppError('Fleet invitation not found', 404, 'FLEET_INVITATION_NOT_FOUND');
const notPending = (): AppError =>
  new AppError('This invitation is no longer open', 409, 'FLEET_INVITATION_NOT_PENDING');
const invalidToken = (): AppError =>
  new AppError('Invalid or expired invitation link', 400, 'INVALID_TOKEN');
const accountExists = (): AppError =>
  new AppError(
    'An account with this email already exists. Sign in to accept the invitation.',
    409,
    'FLEET_INVITATION_ACCOUNT_EXISTS',
  );
const fleetsOff = (): AppError =>
  new AppError('Fleet management is turned off. Contact your operator.', 403, 'FLEET_DISABLED');

/** Longest fleet, company or inviter name an invitation email shows. */
export const INVITATION_EMAIL_NAME_MAX = 60;

/**
 * A fleet, company or inviter name as an invitation email shows it: one line
 * (control characters and runs of spaces become one space), at most
 * INVITATION_EMAIL_NAME_MAX characters. The templates show it in quotes and
 * escape it, so a fleet user's text reads as a name, never as a message.
 */
export function invitationEmailName(text: string): string {
  // eslint-disable-next-line no-control-regex
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim();
  const chars = Array.from(new Intl.Segmenter().segment(line), (part) => part.segment);
  if (chars.length <= INVITATION_EMAIL_NAME_MAX) return line;
  return `${chars
    .slice(0, INVITATION_EMAIL_NAME_MAX - 1)
    .join('')
    .trimEnd()}…`;
}

export function normalizeInvitationEmail(email: string): string {
  return email.trim().toLowerCase();
}

function personName(first: string | null, last: string | null): string | null {
  const name = [first, last].filter((p) => p != null && p !== '').join(' ');
  return name === '' ? null : name;
}

interface LockedFleet {
  id: string;
  name: string;
  accountBillingEnabled: boolean;
  accountInvoiceRecipient: string;
  billingLegalName: string | null;
  hasPricingGroup: boolean;
}

async function lockFleet(
  tx: Tx,
  fleetId: string,
  strength: 'share' | 'update' = 'share',
): Promise<LockedFleet | null> {
  const [fleet] = await tx
    .select({
      id: fleets.id,
      name: fleets.name,
      accountBillingEnabled: fleets.accountBillingEnabled,
      accountInvoiceRecipient: fleets.accountInvoiceRecipient,
      billingLegalName: fleets.billingLegalName,
      hasPricingGroup: sql<boolean>`exists (select 1 from pricing_group_fleets pgf where pgf.fleet_id = "fleets"."id")`,
    })
    .from(fleets)
    .where(eq(fleets.id, fleetId))
    .for(strength);
  return fleet ?? null;
}

interface LockedUser {
  id: string;
  isActive: boolean;
  accessScope: UserAccessScope;
  hasAllSiteAccess: boolean;
  firstName: string | null;
  lastName: string | null;
}

async function lockUser(
  tx: Tx,
  userId: string,
  strength: 'share' | 'update' = 'share',
): Promise<LockedUser | null> {
  const [user] = await tx
    .select({
      id: users.id,
      isActive: users.isActive,
      accessScope: users.accessScope,
      hasAllSiteAccess: users.hasAllSiteAccess,
      firstName: users.firstName,
      lastName: users.lastName,
    })
    .from(users)
    .where(eq(users.id, userId))
    .for(strength);
  return user ?? null;
}

async function holdsPermission(tx: Tx, userId: string, permission: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: userPermissions.userId })
    .from(userPermissions)
    .where(and(eq(userPermissions.userId, userId), eq(userPermissions.permission, permission)))
    .limit(1);
  return row != null;
}

async function lockAssignment(tx: Tx, userId: string, fleetId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: userFleetAssignments.id })
    .from(userFleetAssignments)
    .where(and(eq(userFleetAssignments.userId, userId), eq(userFleetAssignments.fleetId, fleetId)))
    .for('share');
  return row != null;
}

/**
 * Whether a user may manage the members of the fleet now: a fleet user while
 * it is assigned to the fleet, an operator while it may reach the fleet's
 * members (a site-restricted one only for a fleet with no pricing group and
 * no account billing). Read under the caller's locks.
 */
async function userMayManageMembers(
  tx: Tx,
  user: LockedUser,
  fleet: LockedFleet,
): Promise<boolean> {
  if (!user.isActive) return false;
  if (user.accessScope === 'fleets') return lockAssignment(tx, user.id, fleet.id);
  if (user.hasAllSiteAccess) return true;
  return !fleet.accountBillingEnabled && !fleet.hasPricingGroup;
}

/**
 * The one check of an invitation's sender at the moment a driver joins: the
 * sender still exists, is active, has the same access scope as when it
 * invited, still reaches the fleet's members and still holds the member
 * permission of its scope.
 */
async function inviterStillAllowed(
  tx: Tx,
  invitation: { invitedByUserId: string | null; inviterScope: UserAccessScope },
  fleet: LockedFleet,
): Promise<boolean> {
  if (invitation.invitedByUserId == null) return false;
  const user = await lockUser(tx, invitation.invitedByUserId);
  if (user == null || user.accessScope !== invitation.inviterScope) return false;
  if (!(await userMayManageMembers(tx, user, fleet))) return false;
  const permission = user.accessScope === 'fleets' ? FLEET_MEMBERS_WRITE : FLEETS_WRITE;
  return holdsPermission(tx, user.id, permission);
}

// --- Operator and fleet user side ---

export interface CreatedInvitation {
  id: string;
  expiresAt: Date;
}

/**
 * Creates an invitation and sends its email after the caller replied. The
 * reply never depends on whether the email has an account: the lookup runs in
 * `deliverFleetInvitation`, after the reply.
 */
export async function createFleetInvitation(
  fleetId: string,
  rawEmail: string,
  ctx: InvitationContext,
): Promise<{ invitation: CreatedInvitation; deliver: () => Promise<void> }> {
  const email = normalizeInvitationEmail(rawEmail);
  const now = new Date();
  const { raw, hash } = generateUserToken();
  const expiresAt = fleetInvitationExpiry(now);

  // A failed read counts as off: no invitation while Fleets is off.
  if (!(await isFleetEnabled({ failClosed: true }))) throw fleetsOff();

  const result = await db.transaction(async (tx) => {
    // FOR UPDATE on the fleet and the inviting user: concurrent invites of
    // one fleet or one user are counted one after the other, so the table
    // counts below never let them pass the rate limits together.
    const fleet = await lockFleet(tx, fleetId, 'update');
    if (fleet == null) throw fleetNotFound();
    const user = await lockUser(tx, ctx.userId, 'update');
    if (user == null || !(await userMayManageMembers(tx, user, fleet))) throw fleetNotFound();

    const hourAgo = new Date(now.getTime() - HOUR_MS);
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const byUserWhere = and(
      eq(fleetInvitations.invitedByUserId, user.id),
      gt(fleetInvitations.createdAt, hourAgo),
    );
    const byFleetWhere = and(
      eq(fleetInvitations.fleetId, fleet.id),
      gt(fleetInvitations.createdAt, dayAgo),
    );
    // Rows are never deleted, so revoked and declined invitations to the
    // address count too.
    const byAddressWhere = and(
      eq(fleetInvitations.fleetId, fleet.id),
      eq(fleetInvitations.email, email),
      gt(fleetInvitations.createdAt, dayAgo),
    );
    const countOf = (where: SQL | undefined) =>
      tx.select({ n: count() }).from(fleetInvitations).where(where);
    const [[byUser], [byFleet], [byAddress]] = await Promise.all([
      countOf(byUserWhere),
      countOf(byFleetWhere),
      countOf(byAddressWhere),
    ]);
    // Seconds until enough of the oldest counted rows leave the window for the
    // count to fall below the limit (more than one when the limit was lowered).
    const secondsUntilFree = async (
      where: SQL | undefined,
      n: number,
      max: number,
      windowMs: number,
    ): Promise<number> => {
      const [row] = await tx
        .select({ createdAt: fleetInvitations.createdAt })
        .from(fleetInvitations)
        .where(where)
        .orderBy(asc(fleetInvitations.createdAt))
        .offset(n - max)
        .limit(1);
      const start = row == null ? now : new Date(row.createdAt);
      return Math.max(1, Math.ceil((start.getTime() + windowMs - now.getTime()) / 1000));
    };
    const limits = fleetInvitationLimits();
    const checks = [
      {
        limit: 'address',
        n: byAddress?.n ?? 0,
        max: limits.perAddressPerDay,
        where: byAddressWhere,
        windowMs: DAY_MS,
      },
      {
        limit: 'user',
        n: byUser?.n ?? 0,
        max: limits.perUserPerHour,
        where: byUserWhere,
        windowMs: HOUR_MS,
      },
      {
        limit: 'fleet',
        n: byFleet?.n ?? 0,
        max: limits.perFleetPerDay,
        where: byFleetWhere,
        windowMs: DAY_MS,
      },
    ] as const;
    for (const c of checks) {
      if (c.n >= c.max) {
        throw new FleetInvitationRateLimitedError(
          c.limit,
          c.max,
          await secondsUntilFree(c.where, c.n, c.max, c.windowMs),
        );
      }
    }

    // A new invitation to the same address replaces the open one.
    const replaced = await tx
      .update(fleetInvitations)
      .set({ status: 'revoked', respondedAt: now, revokedByUserId: user.id })
      .where(
        and(
          eq(fleetInvitations.fleetId, fleet.id),
          eq(fleetInvitations.email, email),
          eq(fleetInvitations.status, 'pending'),
        ),
      )
      .returning({ id: fleetInvitations.id });

    const inviterName = personName(user.firstName, user.lastName);
    const [row] = await tx
      .insert(fleetInvitations)
      .values({
        fleetId: fleet.id,
        email,
        tokenHash: hash,
        invitedByUserId: user.id,
        inviterScope: user.accessScope,
        inviterName,
        expiresAt,
        // The instant the replaced invitation ended: how the list tells the two apart.
        createdAt: now,
      })
      .returning({ id: fleetInvitations.id, expiresAt: fleetInvitations.expiresAt });
    if (row == null) throw new Error('The fleet invitation insert returned no row');
    return { row, fleet, inviterName, replaced: replaced.map((r) => r.id) };
  });

  await writeAudit(
    FLEET_AUDIT,
    {
      entityId: fleetId,
      entityIdSnapshot: fleetId,
      action: 'invitation_sent',
      ...ctx.actor,
      after: { invitationId: result.row.id, email, replaced: result.replaced },
    },
    db,
    ctx.log,
  );

  return {
    invitation: { id: result.row.id, expiresAt: result.row.expiresAt },
    deliver: () =>
      deliverFleetInvitation(
        {
          id: result.row.id,
          email,
          rawToken: raw,
          fleetName: invitationEmailName(result.fleet.name),
          companyName: invitationEmailName(result.fleet.billingLegalName ?? result.fleet.name),
          inviterName: result.inviterName == null ? null : invitationEmailName(result.inviterName),
        },
        ctx.log,
      ),
  };
}

/**
 * Sends the invitation email: a driver with portal access gets the portal
 * invitation, a new address or a driver without portal access the
 * registration link, an inactive or erased driver nothing, and nobody while
 * Fleets is off (turned off after the invitation was created). Fail-open.
 */
async function deliverFleetInvitation(
  invitation: {
    id: string;
    email: string;
    rawToken: string;
    fleetName: string;
    companyName: string;
    inviterName: string | null;
  },
  log: FastifyBaseLogger,
): Promise<void> {
  try {
    if (!(await isFleetEnabled({ failClosed: true }))) return;
    const [driver] = await db
      .select({
        id: drivers.id,
        firstName: drivers.firstName,
        lastName: drivers.lastName,
        language: drivers.language,
        isActive: drivers.isActive,
        erasedAt: drivers.erasedAt,
        passwordHash: drivers.passwordHash,
      })
      .from(drivers)
      .where(emailEquals(drivers.email, invitation.email));
    const common = {
      fleetName: invitation.fleetName,
      fleetCompanyName: invitation.companyName,
      inviterName: invitation.inviterName ?? '',
      expiresInDays: FLEET_INVITATION_TTL_DAYS,
    };
    if (driver != null && (!driver.isActive || driver.erasedAt != null)) return;
    if (driver?.passwordHash != null) {
      await dispatchDriverNotification(
        client,
        'fleet.InvitationExistingDriver',
        driver.id,
        {
          ...common,
          firstName: driver.firstName,
          lastName: driver.lastName,
          // Invitation links stay on PORTAL_URL with the token links.
          invitationsUrl: `${config.PORTAL_URL}/fleet-invitations`,
        },
        ALL_TEMPLATES_DIRS,
      );
      return;
    }
    const language = driver?.language ?? (await getDriverDefaults()).language;
    await dispatchSystemNotification(
      client,
      'fleet.InvitationNewDriver',
      {
        email: invitation.email,
        firstName: driver?.firstName ?? undefined,
        lastName: driver?.lastName ?? undefined,
        language,
        driverId: driver?.id,
      },
      {
        ...common,
        email: invitation.email,
        registerUrl: `${config.PORTAL_URL}/join-fleet?invitation=${invitation.rawToken}`,
      },
      ALL_TEMPLATES_DIRS,
    );
  } catch (err) {
    log.warn({ err, invitationId: invitation.id }, 'Fleet invitation email not sent');
  }
}

export async function revokeFleetInvitation(
  fleetId: string,
  invitationId: string,
  ctx: InvitationContext,
): Promise<{ id: string; status: FleetInvitationStatus }> {
  const now = new Date();
  // The create's lock order (fleet, user, invitation), and the user's access
  // read again under those locks: a fleet user unassigned since its cached
  // access was read gets not found, as on create.
  const row = await db.transaction(async (tx) => {
    const fleet = await lockFleet(tx, fleetId);
    if (fleet == null) throw fleetNotFound();
    const user = await lockUser(tx, ctx.userId);
    if (user == null || !(await userMayManageMembers(tx, user, fleet))) throw fleetNotFound();
    const [revoked] = await tx
      .update(fleetInvitations)
      .set({ status: 'revoked', respondedAt: now, revokedByUserId: ctx.userId })
      .where(
        and(
          eq(fleetInvitations.id, invitationId),
          eq(fleetInvitations.fleetId, fleetId),
          eq(fleetInvitations.status, 'pending'),
          // A pending row past its expiry is already closed (invitationIsOpen).
          gt(fleetInvitations.expiresAt, now),
        ),
      )
      .returning({ id: fleetInvitations.id, email: fleetInvitations.email });
    if (revoked != null) return revoked;
    const [existing] = await tx
      .select({ id: fleetInvitations.id })
      .from(fleetInvitations)
      .where(and(eq(fleetInvitations.id, invitationId), eq(fleetInvitations.fleetId, fleetId)));
    throw existing == null ? invitationNotFound() : notPending();
  });
  await writeAudit(
    FLEET_AUDIT,
    {
      entityId: fleetId,
      entityIdSnapshot: fleetId,
      action: 'invitation_revoked',
      ...ctx.actor,
      before: { invitationId: row.id, email: row.email, status: 'pending' },
      after: { invitationId: row.id, email: row.email, status: 'revoked' },
    },
    db,
    ctx.log,
  );
  return { id: row.id, status: 'revoked' };
}

export interface FleetInvitationListItem {
  id: string;
  email: string;
  status: FleetInvitationStatus;
  inviterName: string | null;
  createdAt: Date;
  expiresAt: Date;
  respondedAt: Date | null;
}

export async function listFleetInvitations(
  fleetId: string,
  page: number,
  limit: number,
  status?: 'pending',
): Promise<{ data: FleetInvitationListItem[]; total: number }> {
  const now = new Date();
  const where =
    status === 'pending'
      ? and(
          eq(fleetInvitations.fleetId, fleetId),
          eq(fleetInvitations.status, 'pending'),
          gt(fleetInvitations.expiresAt, now),
        )
      : eq(fleetInvitations.fleetId, fleetId);
  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: fleetInvitations.id,
        email: fleetInvitations.email,
        status: fleetInvitations.status,
        inviterName: fleetInvitations.inviterName,
        createdAt: fleetInvitations.createdAt,
        expiresAt: fleetInvitations.expiresAt,
        respondedAt: fleetInvitations.respondedAt,
        // Outer columns qualified by hand: drizzle leaves those of a single-table select bare,
        // which the subquery would resolve to its own row.
        replaced: sql<boolean>`(${fleetInvitations.status} = 'revoked' AND EXISTS (
          SELECT 1 FROM fleet_invitations newer
          WHERE newer.fleet_id = "fleet_invitations"."fleet_id"
            AND newer.email = "fleet_invitations"."email"
            AND newer.created_at = "fleet_invitations"."responded_at"))`,
      })
      .from(fleetInvitations)
      .where(where)
      .orderBy(desc(fleetInvitations.createdAt), desc(fleetInvitations.id))
      .limit(limit)
      .offset((page - 1) * limit),
    db.select({ n: count() }).from(fleetInvitations).where(where),
  ]);
  return {
    data: rows.map((r) => ({ ...r, status: effectiveInvitationStatus(r, now) })),
    total: total?.n ?? 0,
  };
}

// --- Driver side ---

export interface InvitationBilling {
  /** How the driver pays after joining: on account or with their own card. */
  mode: 'account' | 'card';
  /** The fleet the driver is billed to after joining, null for card. */
  fleetName: string | null;
  /** Who gets the invoice of an account session: the fleet or the driver. */
  invoicedTo: 'fleet' | 'member' | null;
}

export interface DriverInvitationView {
  id: string;
  fleetName: string;
  companyName: string;
  operatorName: string;
  inviterName: string | null;
  expiresAt: Date;
  billing: InvitationBilling;
}

/**
 * Who pays the driver's charging after joining the fleet: the resolver rule
 * over the driver's memberships plus the new one (an older qualifying
 * membership keeps winning). Card while Fleets is off.
 */
async function billingAfterJoining(
  driverId: string | null,
  fleet: {
    id: string;
    name: string;
    accountBillingEnabled: boolean;
    accountInvoiceRecipient: string;
  },
): Promise<InvitationBilling> {
  if (!(await isFleetEnabled({ failClosed: true }))) {
    return { mode: 'card', fleetName: null, invoicedTo: null };
  }
  const memberships = driverId == null ? [] : await loadBillingMemberships(client, driverId);
  if (!memberships.some((m) => m.fleetId === fleet.id)) {
    memberships.push({
      membershipId: Number.MAX_SAFE_INTEGER,
      fleetId: fleet.id,
      fleetName: fleet.name,
      accountBillingEnabled: fleet.accountBillingEnabled,
      invoiceRecipient: fleet.accountInvoiceRecipient === 'member' ? 'member' : 'fleet',
      optOut: false,
      createdAt: new Date(),
    });
  }
  const winner = pickAccountBilling(memberships);
  return winner == null
    ? { mode: 'card', fleetName: null, invoicedTo: null }
    : { mode: 'account', fleetName: winner.fleetName, invoicedTo: winner.recipient };
}

const invitationViewColumns = {
  id: fleetInvitations.id,
  email: fleetInvitations.email,
  status: fleetInvitations.status,
  expiresAt: fleetInvitations.expiresAt,
  inviterName: fleetInvitations.inviterName,
  fleetId: fleets.id,
  fleetName: fleets.name,
  billingLegalName: fleets.billingLegalName,
  accountBillingEnabled: fleets.accountBillingEnabled,
  accountInvoiceRecipient: fleets.accountInvoiceRecipient,
};

async function toDriverView(
  row: {
    id: string;
    expiresAt: Date;
    inviterName: string | null;
    fleetId: string;
    fleetName: string;
    billingLegalName: string | null;
    accountBillingEnabled: boolean;
    accountInvoiceRecipient: string;
  },
  driverId: string | null,
  operatorName: string,
): Promise<DriverInvitationView> {
  return {
    id: row.id,
    fleetName: row.fleetName,
    companyName: row.billingLegalName ?? row.fleetName,
    operatorName,
    inviterName: row.inviterName,
    expiresAt: row.expiresAt,
    billing: await billingAfterJoining(driverId, {
      id: row.fleetId,
      name: row.fleetName,
      accountBillingEnabled: row.accountBillingEnabled,
      accountInvoiceRecipient: row.accountInvoiceRecipient,
    }),
  };
}

/** The driver's verified email, or null: invitations match it only when verified. */
async function verifiedDriverEmail(driverId: string): Promise<string | null> {
  const [driver] = await db
    .select({
      email: drivers.email,
      emailVerified: drivers.emailVerified,
      isActive: drivers.isActive,
      erasedAt: drivers.erasedAt,
    })
    .from(drivers)
    .where(eq(drivers.id, driverId));
  if (driver?.email == null || !driver.emailVerified || !driver.isActive) return null;
  if (driver.erasedAt != null) return null;
  return normalizeInvitationEmail(driver.email);
}

/** The open invitations addressed to the driver's verified email. Nothing while Fleets is off. */
export async function listDriverInvitations(driverId: string): Promise<DriverInvitationView[]> {
  if (!(await isFleetEnabled({ failClosed: true }))) return [];
  const email = await verifiedDriverEmail(driverId);
  if (email == null) return [];
  const rows = await db
    .select(invitationViewColumns)
    .from(fleetInvitations)
    .innerJoin(fleets, eq(fleets.id, fleetInvitations.fleetId))
    .where(
      and(
        eq(fleetInvitations.email, email),
        eq(fleetInvitations.status, 'pending'),
        gt(fleetInvitations.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(fleetInvitations.createdAt), desc(fleetInvitations.id));
  const operatorName = await getCompanyName();
  return Promise.all(rows.map((row) => toDriverView(row, driverId, operatorName)));
}

/** The invitation an emailed registration link names, for the registration page. */
export async function getInvitationByToken(
  rawToken: string,
): Promise<DriverInvitationView & { email: string; accountExists: boolean }> {
  if (!(await isFleetEnabled({ failClosed: true }))) throw invalidToken();
  const [row] = await db
    .select(invitationViewColumns)
    .from(fleetInvitations)
    .innerJoin(fleets, eq(fleets.id, fleetInvitations.fleetId))
    .where(eq(fleetInvitations.tokenHash, hashUserToken(rawToken)));
  if (row == null || !invitationIsOpen(row)) throw invalidToken();
  // The token holder owns the mailbox, so telling them the address has an account is no leak.
  const [driver] = await db
    .select({ id: drivers.id, passwordHash: drivers.passwordHash })
    .from(drivers)
    .where(emailEquals(drivers.email, row.email));
  const view = await toDriverView(row, driver?.id ?? null, await getCompanyName());
  return { ...view, email: row.email, accountExists: driver?.passwordHash != null };
}

interface LockedInvitation {
  id: string;
  fleetId: string;
  email: string;
  status: FleetInvitationStatus;
  expiresAt: Date;
  invitedByUserId: string | null;
  inviterScope: UserAccessScope;
}

const lockedInvitationColumns = {
  id: fleetInvitations.id,
  fleetId: fleetInvitations.fleetId,
  email: fleetInvitations.email,
  status: fleetInvitations.status,
  expiresAt: fleetInvitations.expiresAt,
  invitedByUserId: fleetInvitations.invitedByUserId,
  inviterScope: fleetInvitations.inviterScope,
};

/**
 * Locks the fleet, then the invitation (the lock order of create, re-invite
 * and revoke, so a join never deadlocks with them). The fleet id is read
 * first without a lock; an invitation never changes its fleet.
 */
async function lockFleetThenInvitation(
  tx: Tx,
  match: SQL | undefined,
): Promise<{ fleet: LockedFleet; invitation: LockedInvitation } | null> {
  const [peek] = await tx
    .select({ fleetId: fleetInvitations.fleetId })
    .from(fleetInvitations)
    .where(match);
  if (peek == null) return null;
  const fleet = await lockFleet(tx, peek.fleetId);
  if (fleet == null) return null;
  const [invitation] = await tx
    .select(lockedInvitationColumns)
    .from(fleetInvitations)
    .where(and(match, eq(fleetInvitations.fleetId, fleet.id)))
    .for('update');
  return invitation == null ? null : { fleet, invitation };
}

/** Closes an invitation whose sender may no longer add members. */
async function revokeStaleInvitation(tx: Tx, invitationId: string, now: Date): Promise<void> {
  await tx
    .update(fleetInvitations)
    .set({ status: 'revoked', respondedAt: now })
    .where(and(eq(fleetInvitations.id, invitationId), eq(fleetInvitations.status, 'pending')));
}

/** Adds the member and closes the invitation as accepted, in the caller's transaction. */
async function joinFromInvitation(
  tx: Tx,
  invitation: LockedInvitation,
  driverId: string,
  now: Date,
): Promise<boolean> {
  const [member] = await tx
    .insert(fleetDrivers)
    .values({ fleetId: invitation.fleetId, driverId })
    .onConflictDoNothing()
    .returning({ id: fleetDrivers.id });
  const [closed] = await tx
    .update(fleetInvitations)
    .set({ status: 'accepted', driverId, respondedAt: now })
    .where(and(eq(fleetInvitations.id, invitation.id), eq(fleetInvitations.status, 'pending')))
    .returning({ id: fleetInvitations.id });
  if (closed == null) throw notPending();
  return member != null;
}

interface JoinedOutcome {
  invitation: LockedInvitation;
  fleetName: string;
  joined: boolean;
}

/** Audits and notices after a driver joined through an invitation (all fail-open). */
async function afterJoin(
  outcome: JoinedOutcome,
  driver: { id: string; name: string | null },
  log: FastifyBaseLogger,
): Promise<void> {
  const actor = {
    actor: 'driver' as const,
    actorUserId: null,
    actorDriverId: driver.id,
    actorApiKeyId: null,
    actorLabel: null,
  };
  const fleetId = outcome.invitation.fleetId;
  await writeAudit(
    FLEET_AUDIT,
    {
      entityId: fleetId,
      entityIdSnapshot: fleetId,
      action: 'invitation_accepted',
      ...actor,
      after: { invitationId: outcome.invitation.id, driverId: driver.id },
    },
    db,
    log,
  );
  if (outcome.joined) {
    await writeAudit(
      FLEET_AUDIT,
      {
        entityId: fleetId,
        entityIdSnapshot: fleetId,
        action: 'member_added',
        ...actor,
        after: { driverId: driver.id },
        notes: 'Joined through an invitation',
      },
      db,
      log,
    );
    await writeAudit(
      DRIVER_AUDIT,
      {
        entityId: driver.id,
        entityIdSnapshot: driver.id,
        action: 'fleet_assignment_changed',
        ...actor,
        before: null,
        after: { fleetId },
        notes: 'Joined through an invitation',
      },
      db,
      log,
    );
    await notifyMemberJoined(fleetId, driver.id, log);
  }
  await notifyFleetInvitationInviter(
    'fleet.InvitationAccepted',
    {
      id: outcome.invitation.id,
      fleetId,
      invitedByUserId: outcome.invitation.invitedByUserId,
      email: outcome.invitation.email,
      fleetName: outcome.fleetName,
      driverName: driver.name ?? undefined,
      driverId: driver.id,
    },
    log,
  );
}

type RespondOutcome = { kind: 'joined'; outcome: JoinedOutcome } | { kind: 'stale' };

/**
 * A signed-in driver accepts an invitation addressed to its verified email.
 * Another driver's invitation answers not found, so it learns nothing.
 */
export async function acceptFleetInvitation(
  invitationId: string,
  driverId: string,
  log: FastifyBaseLogger,
): Promise<{ id: string; status: 'accepted'; fleetId: string }> {
  if (!(await isFleetEnabled({ failClosed: true }))) throw invitationNotFound();
  const email = await verifiedDriverEmail(driverId);
  if (email == null) throw invitationNotFound();
  const now = new Date();
  const result: RespondOutcome = await db.transaction(async (tx) => {
    const locked = await lockFleetThenInvitation(
      tx,
      and(eq(fleetInvitations.id, invitationId), eq(fleetInvitations.email, email)),
    );
    if (locked == null) throw invitationNotFound();
    const { fleet, invitation } = locked;
    if (!invitationIsOpen(invitation, now)) throw notPending();
    if (!(await inviterStillAllowed(tx, invitation, fleet))) {
      await revokeStaleInvitation(tx, invitation.id, now);
      return { kind: 'stale' };
    }
    const joined = await joinFromInvitation(tx, invitation, driverId, now);
    return { kind: 'joined', outcome: { invitation, fleetName: fleet.name, joined } };
  });
  if (result.kind === 'stale') throw notPending();
  const [driver] = await db
    .select({ firstName: drivers.firstName, lastName: drivers.lastName })
    .from(drivers)
    .where(eq(drivers.id, driverId));
  await afterJoin(
    result.outcome,
    { id: driverId, name: personName(driver?.firstName ?? null, driver?.lastName ?? null) },
    log,
  );
  return { id: invitationId, status: 'accepted', fleetId: result.outcome.invitation.fleetId };
}

export async function declineFleetInvitation(
  invitationId: string,
  driverId: string,
  log: FastifyBaseLogger,
): Promise<{ id: string; status: 'declined' }> {
  if (!(await isFleetEnabled({ failClosed: true }))) throw invitationNotFound();
  const email = await verifiedDriverEmail(driverId);
  if (email == null) throw invitationNotFound();
  const now = new Date();
  const declined = await db.transaction(async (tx) => {
    const [invitation] = await tx
      .select(lockedInvitationColumns)
      .from(fleetInvitations)
      .where(and(eq(fleetInvitations.id, invitationId), eq(fleetInvitations.email, email)))
      .for('update');
    if (invitation == null) throw invitationNotFound();
    if (!invitationIsOpen(invitation, now)) throw notPending();
    await tx
      .update(fleetInvitations)
      .set({ status: 'declined', driverId, respondedAt: now })
      .where(and(eq(fleetInvitations.id, invitation.id), eq(fleetInvitations.status, 'pending')));
    const [fleet] = await tx
      .select({ name: fleets.name })
      .from(fleets)
      .where(eq(fleets.id, invitation.fleetId));
    return { invitation, fleetName: fleet?.name ?? '' };
  });
  await writeAudit(
    FLEET_AUDIT,
    {
      entityId: declined.invitation.fleetId,
      entityIdSnapshot: declined.invitation.fleetId,
      action: 'invitation_declined',
      actor: 'driver',
      actorDriverId: driverId,
      after: { invitationId, driverId },
    },
    db,
    log,
  );
  await notifyFleetInvitationInviter(
    'fleet.InvitationDeclined',
    {
      id: invitationId,
      fleetId: declined.invitation.fleetId,
      invitedByUserId: declined.invitation.invitedByUserId,
      email: declined.invitation.email,
      driverId,
      fleetName: declined.fleetName,
    },
    log,
  );
  return { id: invitationId, status: 'declined' };
}

export interface InvitationRegistration {
  token: string;
  firstName: string;
  lastName: string;
  password: string;
  language?: string | undefined;
}

/**
 * Registers the invited person through the emailed token and joins the fleet
 * in one transaction, also while portal self-registration is off. A driver of
 * that email without portal access gets its first password; one with a
 * password must sign in and accept in the portal. Signs nobody in.
 */
export async function registerWithFleetInvitation(
  body: InvitationRegistration,
  log: FastifyBaseLogger,
): Promise<{ fleetId: string }> {
  await assertPassword(body.password);
  // Hashed before the token lookup, so a valid and an invalid token take the same time.
  const passwordHash = await argon2.hash(body.password);
  if (!(await isFleetEnabled({ failClosed: true }))) throw invalidToken();
  const defaults = await getDriverDefaults();
  const now = new Date();

  let result:
    | { kind: 'stale' }
    | { kind: 'joined'; outcome: JoinedOutcome; driverId: string; created: boolean };
  try {
    result = await db.transaction(async (tx) => {
      const locked = await lockFleetThenInvitation(
        tx,
        eq(fleetInvitations.tokenHash, hashUserToken(body.token)),
      );
      if (locked == null || !invitationIsOpen(locked.invitation, now)) throw invalidToken();
      const { fleet, invitation } = locked;
      if (!(await inviterStillAllowed(tx, invitation, fleet))) {
        await revokeStaleInvitation(tx, invitation.id, now);
        return { kind: 'stale' as const };
      }

      const [existing] = await tx
        .select({
          id: drivers.id,
          passwordHash: drivers.passwordHash,
          isActive: drivers.isActive,
          erasedAt: drivers.erasedAt,
        })
        .from(drivers)
        .where(emailEquals(drivers.email, invitation.email))
        .for('update');

      let driverId: string;
      let created = false;
      if (existing != null) {
        if (existing.passwordHash != null) throw accountExists();
        if (!existing.isActive || existing.erasedAt != null) throw invalidToken();
        if (!(await setFirstPasswordFromInvitation(tx, existing.id, passwordHash, now))) {
          throw invalidToken();
        }
        driverId = existing.id;
      } else {
        const [driver] = await tx
          .insert(drivers)
          .values({
            firstName: body.firstName,
            lastName: body.lastName,
            email: invitation.email,
            passwordHash,
            emailVerified: true,
            registrationSource: 'fleet_invite',
            language: body.language ?? defaults.language,
            timezone: defaults.timezone,
            distanceUnit: defaults.distanceUnit,
          })
          .returning({ id: drivers.id });
        if (driver == null) throw new Error('The driver insert returned no row');
        driverId = driver.id;
        created = true;
      }
      const joined = await joinFromInvitation(tx, invitation, driverId, now);
      return {
        kind: 'joined' as const,
        outcome: { invitation, fleetName: fleet.name, joined },
        driverId,
        created,
      };
    });
  } catch (err) {
    // A registration of the same address that committed first.
    if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw accountExists();
    throw err;
  }
  if (result.kind === 'stale') throw invalidToken();

  if (result.created) {
    await writeAudit(
      DRIVER_AUDIT,
      {
        entityId: result.driverId,
        entityIdSnapshot: result.driverId,
        action: 'created',
        actor: 'driver',
        actorDriverId: result.driverId,
        after: { id: result.driverId, email: result.outcome.invitation.email },
        notes: 'Registered through a fleet invitation',
      },
      db,
      log,
    );
  } else {
    await finishInvitationActivation(result.driverId, log);
  }
  await afterJoin(
    result.outcome,
    { id: result.driverId, name: personName(body.firstName, body.lastName) },
    log,
  );
  return { fleetId: result.outcome.invitation.fleetId };
}
