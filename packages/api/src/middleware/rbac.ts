// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import { db, isFleetEnabled } from '@evtivity/database';
import { userPermissions } from '@evtivity/database';
import {
  createLogger,
  fleetUserPermissionsOutside,
  hasPermission,
  roleCeilings,
  ceilingsReachDriverAccounts,
  ceilingsReachSiteSettings,
  ceilingsReachStationWrites,
  ceilingsReachStationData,
  reportTypeWithinCeilings,
  withinRoleCeilings,
} from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import {
  clearFinanceRoleCacheLocal,
  getUserAccessScope,
  isFinanceUser,
  isFleetUser,
} from '../lib/fleet-scope.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * The route is open to fleet users (access scope `fleets`) and checks the
     * fleet itself. Every other route answers them route-not-found.
     */
    fleetScope?: boolean;
    /**
     * A fleet-scope route about the caller's own account (its API keys): it
     * stays open to a fleet user that has no fleet left.
     */
    fleetSelfService?: boolean;
  }
}

const permissionCache = new Map<string, { permissions: string[]; expiresAt: number }>();
const CACHE_TTL_MS = 60_000;

/** The user's permissions (`user_permissions`), cached 60 s per user. */
export async function getUserPermissions(userId: string): Promise<string[]> {
  const cached = permissionCache.get(userId);
  if (cached != null && cached.expiresAt > Date.now()) {
    return cached.permissions;
  }

  const rows = await db
    .select({ permission: userPermissions.permission })
    .from(userPermissions)
    .where(eq(userPermissions.userId, userId));

  const permissions = rows.map((r) => r.permission);
  permissionCache.set(userId, { permissions, expiresAt: Date.now() + CACHE_TTL_MS });
  return permissions;
}

/** Clear the in-process cache only. Called by the pub/sub listener so a
 *  broadcast invalidation does not re-publish and storm the channel. */
export function clearPermissionCacheLocal(userId: string): void {
  permissionCache.delete(userId);
  // The role decides the Finance Manager ceiling: a role change drops it too.
  clearFinanceRoleCacheLocal(userId);
}

/** Clear cached permissions for a user AND broadcast to other API pods so
 *  their local caches drop the entry too. Without the broadcast a multi-pod
 *  Helm deployment serves stale permissions on the pods that did not handle
 *  the mutating request, for up to CACHE_TTL_MS. */
export function invalidatePermissionCache(userId: string): void {
  clearPermissionCacheLocal(userId);
  void getPubSub()
    .publish('cache_invalidate', JSON.stringify({ kind: 'permission', userId }))
    .catch((err: unknown) => {
      // fail-open: the local cache still expires via TTL on other pods (P9).
      createLogger('rbac').warn({ err, userId }, 'cache_invalidate publish for permissions failed');
    });
}

/**
 * The permissions a fleet user keeps: only those of the fleet user list,
 * whatever its stored rows hold.
 */
export function withinFleetUserCeiling(permissions: readonly string[]): string[] {
  const outside = new Set(fleetUserPermissionsOutside(permissions));
  return permissions.filter((p) => !outside.has(p));
}

/**
 * The user's stored permissions cut to its role ceiling: the fleet user list
 * for a fleet user, the finance allow-list for a Finance Manager user.
 */
export async function withinUserCeiling(
  userId: string,
  stored: readonly string[],
): Promise<string[]> {
  const ceilings = roleCeilings({
    fleetUser: await isFleetUser(userId),
    financeRole: await isFinanceUser(userId),
  });
  return withinRoleCeilings(stored, ceilings);
}

/**
 * The permissions a request acts with: the user's permissions, intersected
 * with the API key's scope when the request uses an API key. A fleet user
 * keeps only the fleet user permissions and a Finance Manager user only the
 * finance allow-list, even with stale rows. Null for a token without a userId
 * (driver tokens). Call after authentication.
 */
export async function getEffectivePermissions(request: FastifyRequest): Promise<string[] | null> {
  const user = request.user;
  if (!('userId' in user)) return null;

  const perms = await withinUserCeiling(user.userId, await getUserPermissions(user.userId));

  // If API key has scoped permissions, intersect with user permissions
  const apiKeyPerms =
    'apiKeyPermissions' in user
      ? (user as { apiKeyPermissions?: string[] }).apiKeyPermissions
      : undefined;
  // Each key permission the user holds stays, write implying read: a key
  // scoped to `x:read` keeps it for a user who holds `x:write`.
  return apiKeyPerms != null ? apiKeyPerms.filter((p) => hasPermission(perms, p)) : perms;
}

/**
 * Whether an authenticated request holds a permission, with the same rules as
 * `authorize()` (API key scoping, write implies read). For routes that answer
 * every caller with the route permission but include some fields only for
 * callers with a further permission.
 */
export async function requestHasPermission(
  request: FastifyRequest,
  permission: string,
): Promise<boolean> {
  const effectivePerms = await getEffectivePermissions(request);
  return effectivePerms != null && hasPermission(effectivePerms, permission);
}

/** The role ceilings on the user's permissions: the fleet user list, the finance allow-list. */
async function userRoleCeilings(userId: string): Promise<readonly (readonly string[])[]> {
  return roleCeilings({
    fleetUser: await isFleetUser(userId),
    financeRole: await isFinanceUser(userId),
  });
}

/**
 * Whether the request's user may produce or read reports of the type under its role
 * ceiling (an API key acts under its user's ceiling): a station data report type is
 * refused to a role that holds no station data, the Finance Manager. False for a token
 * without a userId.
 */
export async function requestMayUseReportType(
  request: FastifyRequest,
  reportType: string,
): Promise<boolean> {
  const user = request.user as { userId?: unknown };
  if (typeof user.userId !== 'string') return false;
  return reportTypeWithinCeilings(reportType, await userRoleCeilings(user.userId));
}

/**
 * Whether the request's user, under its role ceiling, may see station data report types
 * at all (false for the Finance Manager and a token without a userId).
 */
export async function requestReachesStationData(request: FastifyRequest): Promise<boolean> {
  const user = request.user as { userId?: unknown };
  if (typeof user.userId !== 'string') return false;
  return ceilingsReachStationData(await userRoleCeilings(user.userId));
}

/**
 * `authorize()` plus the role ceiling: it also answers 403 INSUFFICIENT_PERMISSIONS to a
 * user, or an API key of a user, whose role ceiling does not reach what the route serves.
 */
function authorizeWithinCeiling(
  ceilingReaches: (ceilings: readonly (readonly string[])[]) => boolean,
  requiredPermissions: string[],
) {
  const permissionGuard = authorize(...requiredPermissions);
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await permissionGuard(request, reply);
    if (reply.sent) return;
    const user = request.user as { userId?: unknown };
    if (typeof user.userId !== 'string' || !ceilingReaches(await userRoleCeilings(user.userId))) {
      await reply
        .status(403)
        .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
    }
  };
}

/**
 * `authorize()` for a route that serves station data under a report permission (the
 * NEVI routes): refused to a role whose ceiling holds no station data (the Finance Manager).
 */
export function authorizeStationData(...requiredPermissions: string[]) {
  return authorizeWithinCeiling(ceilingsReachStationData, requiredPermissions);
}

/**
 * `authorize()` for a route that changes station data or makes a station start charging
 * outside the station routes (the ad hoc payment, the NEVI writes): refused to a role
 * whose ceiling holds no `stations:write` (the Finance Manager, review AZ-1).
 */
export function authorizeStationWrite(...requiredPermissions: string[]) {
  return authorizeWithinCeiling(ceilingsReachStationWrites, requiredPermissions);
}

/**
 * `authorize()` for a route that changes a site's payment provider or payout settings:
 * refused to a role whose ceiling holds no `sites:write` (the Finance Manager).
 */
export function authorizeSiteSettings(...requiredPermissions: string[]) {
  return authorizeWithinCeiling(ceilingsReachSiteSettings, requiredPermissions);
}

/**
 * `authorize()` for a route that changes a driver's saved payment methods or places a hold
 * on its credit card: refused to a role whose ceiling holds no `drivers:write` (the Finance
 * Manager, review AZ-2), unchanged for everyone else.
 */
export function authorizeDriverAccounts(...requiredPermissions: string[]) {
  return authorizeWithinCeiling(ceilingsReachDriverAccounts, requiredPermissions);
}

/** What a fleet user gets on every route while the Fleets feature is off. */
export const FLEET_USER_FLEETS_OFF = {
  error: 'Fleet management is turned off. Contact your operator.',
  code: 'FLEET_DISABLED',
} as const;

/** What a fleet user with no assigned fleet gets on the fleet routes. */
export const FLEET_USER_NO_FLEETS = {
  error: 'No fleets are assigned to you. Contact your operator.',
  code: 'FLEET_USER_NO_FLEETS',
} as const;

/**
 * True after refusing a fleet user: while the Fleets feature is off every
 * route answers 403 FLEET_DISABLED (the CSMS then shows a page saying so);
 * while it is on, a route not open to fleet users answers route-not-found, so
 * its existence does not show, as for the operator log lists, and a fleet
 * user with no assigned fleet gets 403 FLEET_USER_NO_FLEETS on the fleet routes.
 */
async function refuseFleetUser(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  const user = request.user as { userId?: unknown };
  if (typeof user.userId !== 'string') return false;
  const access = await getUserAccessScope(user.userId);
  if (access.kind !== 'fleets') return false;
  if (!(await isFleetEnabled())) {
    await reply.status(403).send(FLEET_USER_FLEETS_OFF);
    return true;
  }
  const { fleetScope, fleetSelfService } = request.routeOptions.config;
  if (fleetScope === true) {
    if (access.fleetIds.length > 0 || fleetSelfService === true) return false;
    await reply.status(403).send(FLEET_USER_NO_FLEETS);
    return true;
  }
  reply.callNotFound();
  return true;
}

export function authorize(...requiredPermissions: string[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const app = request.server;
    await app.authenticate(request, reply);
    if (reply.sent) return;

    if (await refuseFleetUser(request, reply)) return;

    if (requiredPermissions.length === 0) return;

    const effectivePerms = await getEffectivePermissions(request);
    if (effectivePerms == null) {
      await reply
        .status(403)
        .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
      return;
    }

    for (const required of requiredPermissions) {
      if (!hasPermission(effectivePerms, required)) {
        await reply
          .status(403)
          .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
        return;
      }
    }
  };
}

/**
 * Guard for the routes on the caller's own account (`/v1/users/me/*`): any
 * signed-in operator, no permission needed. API keys are refused (403
 * `SESSION_REQUIRED`) unless `allowApiKey` is set: a key must never read the
 * personal AI keys or change the password, MFA, phone or profile of the user
 * who created it, nor read which factors and passkeys that user signs in with.
 * The profile (without its sign-in fields), the permissions, the notification
 * preferences, the AI defaults and the docs search allow API keys. `fleetUsers: false` closes the
 * route to fleet users like a route outside the fleet scope (route-not-found,
 * 403 FLEET_DISABLED while Fleets is off): the personal AI settings, since a
 * fleet user has no assistant or support.
 */
export function selfService(opts: { allowApiKey?: boolean; fleetUsers?: boolean } = {}) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const app = request.server;
    await app.authenticate(request, reply);
    if (reply.sent) return;
    const user = request.user as { userId?: unknown; isApiKey?: unknown };
    if (typeof user.userId !== 'string') {
      await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
      return;
    }
    if (opts.fleetUsers === false && (await refuseFleetUser(request, reply))) return;
    if (user.isApiKey === true && opts.allowApiKey !== true) {
      await reply.status(403).send({
        error: 'This route needs a signed-in session, not an API key',
        code: 'SESSION_REQUIRED',
      });
    }
  };
}
