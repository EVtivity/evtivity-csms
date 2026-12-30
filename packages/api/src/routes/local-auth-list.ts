// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isTokenBlocked, isTokenExpired } from '@evtivity/lib/token-usable';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  eq,
  and,
  asc,
  count,
  notInArray,
  ilike,
  or,
  isNull,
  isNotNull,
  inArray,
  sql,
  lt,
  not,
  type SQL,
} from 'drizzle-orm';
import {
  db,
  writeAudit,
  localAuthListAuditLog,
  pgErrorCode,
  PG_UNIQUE_VIOLATION,
  isFleetEnabled,
  cardsOutsideScopeAtStation,
  client,
  isLocalControllerEnabled,
} from '@evtivity/database';
import { isUnbillableFleetCard } from '@evtivity/lib/fleet-card';
import {
  chargingStations,
  driverTokens,
  drivers,
  fleets,
  stationLocalAuthVersions,
  stationLocalAuthEntries,
} from '@evtivity/database';
import { getAuditActor } from '../lib/audit-actor.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { paginatedResponse, itemResponse, errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import { ocppVersionMismatchReason } from '../lib/ocpp-version-mismatch.js';
import { claimLocalListPush, releaseLocalListPush } from '../lib/local-list-sync.js';
import {
  localListSnapshot,
  planLocalListUpdate,
  reportedListVersion,
} from '../lib/local-list-update.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { siteInScope } from '../lib/site-scope.js';
import { localAuthEntryListSort } from '../lib/sorts/local-auth-entry-list-sort.js';
import { authorize } from '../middleware/rbac.js';
import { containsPattern } from '../lib/like-pattern.js';
import { fullNameMatches } from '../lib/person-search.js';

const stationIdParams = z.object({
  stationId: ID_PARAMS.stationId.describe('Charging station ID'),
});

const localAuthEntryItem = z
  .object({
    id: z.number().describe('Identifier'),
    stationId: z.string().describe('Charging station identifier'),
    driverTokenId: z
      .string()
      .nullable()
      .describe('Linked driver token ID, or null when the source token was deleted'),
    idToken: z.string().describe('RFID token value as it appears on the station'),
    tokenType: z.string().describe('OCPP token type (e.g., ISO14443, Central)'),
    authStatus: z
      .string()
      .describe('OCPP authorization status of the last push (Accepted, Blocked, Expired)'),
    addedAt: z.coerce.date().describe('Timestamp when the entry was added to the tracked list'),
    pushedAt: z.coerce
      .date()
      .nullable()
      .describe('Timestamp when the entry was last pushed to the station; null when pending'),
    createdAt: z.coerce.date().describe('Timestamp when created'),
    updatedAt: z.coerce.date().describe('Timestamp when last modified'),
    driverName: z
      .string()
      .nullable()
      .describe('Display name of the linked driver, or null when no driver is associated'),
  })
  .loose();

const versionInfoItem = z
  .object({
    localVersion: z.number().describe('Current CSMS-side version number for the local auth list'),
    lastSyncAt: z.coerce
      .date()
      .nullable()
      .describe('Timestamp of the most recent successful push to the station'),
    lastModifiedAt: z.coerce
      .date()
      .nullable()
      .describe(
        'Timestamp when entries were last added or removed; compare with lastSyncAt to detect unpushed changes',
      ),
    entries: z.array(localAuthEntryItem).describe('Tracked local auth entries on the current page'),
    total: z.number().describe('Total number of tracked entries'),
  })
  .loose();

const availableTokenItem = z
  .object({
    id: z.string().describe('Driver token identifier'),
    idToken: z.string().describe('RFID token value'),
    tokenType: z.string().describe('OCPP token type (e.g., ISO14443, Central)'),
    driverName: z.string().nullable().describe('Display name of the driver who owns the token'),
  })
  .loose();

const pushResponse = z
  .object({
    status: z.string().describe('OCPP push result status (typically Accepted)'),
    entriesCount: z.number().describe('Number of entries pushed to the station'),
    version: z.number().describe('New version number recorded after the push'),
    updateType: z
      .enum(['Full', 'Differential'])
      .describe('Differential when the station still held the list it last accepted, else Full'),
    sentCount: z.number().describe('Entries sent (changes and removals for a Differential)'),
  })
  .loose();

const mutateResponse = z
  .object({
    status: z.string().describe('Mutation outcome status'),
    count: z.number().describe('Number of entries affected by the operation'),
  })
  .loose();

const addTokensBody = z.object({
  tokenIds: z.array(z.string()).min(1).max(1000).describe('Driver token IDs to add'),
});

const removeEntriesBody = z.object({
  entryIds: z
    .array(z.number().int().min(1))
    .min(1)
    .max(1000)
    .describe('Local auth entry IDs to remove'),
});

const availableTokensQuery = z.object({
  search: z.string().max(255).optional().describe('Search filter for token or driver name'),
  page: z.coerce.number().int().min(1).default(1).describe('Page number (1-based)'),
  limit: z.coerce.number().int().min(1).max(200).default(50).describe('Page size, max 200'),
});

async function getStation(stationId: string) {
  const [station] = await db
    .select({
      id: chargingStations.id,
      stationId: chargingStations.stationId,
      siteId: chargingStations.siteId,
      isOnline: chargingStations.isOnline,
      ocppProtocol: chargingStations.ocppProtocol,
      kind: chargingStations.kind,
    })
    .from(chargingStations)
    .where(eq(chargingStations.id, stationId));
  return station;
}

/**
 * A Local Controller is a local list target too (its own connection, LC02.FR.130),
 * only while Local Controllers are on.
 */
async function localControllerTargetOff(kind: string): Promise<boolean> {
  return kind === 'local_controller' && !(await isLocalControllerEnabled());
}

async function getOrCreateVersionRow(stationId: string) {
  const [existing] = await db
    .select()
    .from(stationLocalAuthVersions)
    .where(eq(stationLocalAuthVersions.stationId, stationId));
  if (existing != null) return existing;

  const [created] = await db.insert(stationLocalAuthVersions).values({ stationId }).returning();
  if (created == null) throw new Error('Failed to create version row');
  return created;
}

type LocalAuthStatus = 'Accepted' | 'Blocked' | 'Expired';

interface PushedEntry {
  entryId: number;
  idToken: string;
  tokenType: string;
  authStatus: LocalAuthStatus;
  cacheExpiryDateTime: string | null;
}

/**
 * The status a station's local list holds for a postpaid token, the way the
 * authorize check answers it: Blocked when the token is inactive or revoked or
 * its driver is deactivated, Expired after its expiry, else Accepted. A fleet
 * card that no member holds is billed to its fleet, so it is Blocked while the
 * fleet cannot be billed (Fleets off or the fleet's account billing off). A
 * fleet card is Blocked at a station outside its charge scope.
 */
export function localAuthStatusOf(
  token: {
    isActive: boolean;
    revokedAt: Date | null;
    expiresAt: Date | null;
    driverIsActive: boolean | null;
    unbillableFleetCard?: boolean;
    /** A fleet card outside its charge scope at this station. */
    outsideChargeScope?: boolean;
  },
  now: Date,
): LocalAuthStatus {
  if (
    isTokenBlocked(token) ||
    token.unbillableFleetCard === true ||
    token.outsideChargeScope === true
  ) {
    return 'Blocked';
  }
  if (isTokenExpired(token, now)) return 'Expired';
  return 'Accepted';
}

/**
 * A card of a simulator test driver (`drivers.simulator_only`). It never goes
 * on a local list: it is checked online, so a station that is not a simulator
 * station always refuses it.
 */
function simulatorOnlyDriverToken(): SQL {
  return sql`EXISTS (SELECT 1 FROM drivers sim_d
    WHERE sim_d.id = ${driverTokens.driverId} AND sim_d.simulator_only)`;
}

/**
 * Brings a station's tracked entries in line with their tokens before a push:
 * removes entries whose token was deleted or is a prepaid card (a station
 * must check a prepaid balance online, so it never holds one locally), and
 * gives each entry the token's
 * current value, type and status, so a reactivated, renamed or expired token
 * reaches the station as it is now. Returns the entries to push, one per
 * idToken value.
 */
async function reconcileLocalAuthEntries(stationId: string, now: Date): Promise<PushedEntry[]> {
  await db
    .delete(stationLocalAuthEntries)
    .where(
      and(
        eq(stationLocalAuthEntries.stationId, stationId),
        isNull(stationLocalAuthEntries.driverTokenId),
      ),
    );
  const prepaidEntries = await db
    .select({ id: stationLocalAuthEntries.id })
    .from(stationLocalAuthEntries)
    .innerJoin(driverTokens, eq(stationLocalAuthEntries.driverTokenId, driverTokens.id))
    .where(
      and(
        eq(stationLocalAuthEntries.stationId, stationId),
        or(isNotNull(driverTokens.prepaidBalanceCents), simulatorOnlyDriverToken()),
      ),
    );
  if (prepaidEntries.length > 0) {
    await db.delete(stationLocalAuthEntries).where(
      inArray(
        stationLocalAuthEntries.id,
        prepaidEntries.map((e) => e.id),
      ),
    );
  }

  const rows = await db
    .select({
      entryId: stationLocalAuthEntries.id,
      entryIdToken: stationLocalAuthEntries.idToken,
      entryTokenType: stationLocalAuthEntries.tokenType,
      entryAuthStatus: stationLocalAuthEntries.authStatus,
      tokenId: driverTokens.id,
      idToken: driverTokens.idToken,
      tokenType: driverTokens.tokenType,
      isActive: driverTokens.isActive,
      revokedAt: driverTokens.revokedAt,
      expiresAt: driverTokens.expiresAt,
      driverIsActive: drivers.isActive,
      driverId: driverTokens.driverId,
      fleetId: driverTokens.fleetId,
      fleetAccountBilling: fleets.accountBillingEnabled,
    })
    .from(stationLocalAuthEntries)
    .innerJoin(driverTokens, eq(stationLocalAuthEntries.driverTokenId, driverTokens.id))
    .leftJoin(drivers, eq(driverTokens.driverId, drivers.id))
    .leftJoin(fleets, eq(driverTokens.fleetId, fleets.id))
    .where(eq(stationLocalAuthEntries.stationId, stationId))
    .orderBy(stationLocalAuthEntries.id);

  const fleetEnabled = rows.some((r) => r.fleetId != null) ? await isFleetEnabled() : true;
  const outsideScope = await cardsOutsideScopeAtStation(
    client,
    rows.filter((r) => r.fleetId != null).map((r) => r.tokenId),
    stationId,
  );
  const pushed: PushedEntry[] = [];
  const seen = new Set<string>();
  const byCase = new Map<string, PushedEntry>();
  for (const row of rows) {
    const unbillableFleetCard = isUnbillableFleetCard(row, {
      fleetEnabled,
      accountBillingEnabled: row.fleetAccountBilling,
    });
    const authStatus = localAuthStatusOf(
      { ...row, unbillableFleetCard, outsideChargeScope: outsideScope.has(row.tokenId) },
      now,
    );
    if (
      row.entryIdToken !== row.idToken ||
      row.entryTokenType !== row.tokenType ||
      row.entryAuthStatus !== authStatus
    ) {
      try {
        await db
          .update(stationLocalAuthEntries)
          .set({ idToken: row.idToken, tokenType: row.tokenType, authStatus })
          .where(eq(stationLocalAuthEntries.id, row.entryId));
      } catch (err) {
        // Another entry of this station already has the new value (unique
        // per station and idToken): that entry carries it to the station.
        if (pgErrorCode(err) !== PG_UNIQUE_VIOLATION) throw err;
      }
    }
    if (seen.has(row.idToken)) continue;
    seen.add(row.idToken);
    // A station matches card ids regardless of letter case, so two cards that
    // differ only in case are one entry there: it is pushed once, Blocked
    // unless both would be Accepted the same way (fail closed).
    const caseKey = row.idToken.toLowerCase();
    const sameCase = byCase.get(caseKey);
    if (sameCase != null) {
      if (sameCase.authStatus !== authStatus || authStatus !== 'Accepted') {
        sameCase.authStatus = 'Blocked';
        sameCase.cacheExpiryDateTime = null;
      }
      continue;
    }
    const entry: PushedEntry = {
      entryId: row.entryId,
      idToken: row.idToken,
      tokenType: row.tokenType,
      authStatus,
      cacheExpiryDateTime:
        authStatus === 'Accepted' && row.expiresAt != null ? row.expiresAt.toISOString() : null,
    };
    byCase.set(caseKey, entry);
    pushed.push(entry);
  }
  return pushed;
}

const localAuthListQuery = paginationQuery.extend({ ...localAuthEntryListSort.query });

export function localAuthListRoutes(app: FastifyInstance): void {
  // List tracked entries + version info
  app.get(
    '/stations/:stationId/local-auth-list',
    {
      onRequest: [authorize('stations:read', 'tokens:read')],
      schema: {
        tags: ['Local Auth List'],
        summary: 'List local auth list entries and version info',
        operationId: 'listLocalAuthEntries',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        querystring: zodSchema(localAuthListQuery),
        response: {
          200: itemResponse(versionInfoItem),
          400: errorWith('Local Controllers turned off', [ERROR_CODES.LOCAL_CONTROLLER_DISABLED]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const query = request.query as z.infer<typeof localAuthListQuery>;
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const station = await getStation(stationId);
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, station.siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      if (await localControllerTargetOff(station.kind)) {
        await reply.status(400).send({
          error: 'Local controllers are turned off in Settings',
          code: 'LOCAL_CONTROLLER_DISABLED',
        });
        return;
      }

      const versionRow = await getOrCreateVersionRow(stationId);

      const [entries, totalResult] = await Promise.all([
        db
          .select({
            id: stationLocalAuthEntries.id,
            stationId: stationLocalAuthEntries.stationId,
            driverTokenId: stationLocalAuthEntries.driverTokenId,
            idToken: stationLocalAuthEntries.idToken,
            tokenType: stationLocalAuthEntries.tokenType,
            authStatus: stationLocalAuthEntries.authStatus,
            addedAt: stationLocalAuthEntries.addedAt,
            pushedAt: stationLocalAuthEntries.pushedAt,
            createdAt: stationLocalAuthEntries.createdAt,
            updatedAt: stationLocalAuthEntries.updatedAt,
            driverFirstName: drivers.firstName,
            driverLastName: drivers.lastName,
          })
          .from(stationLocalAuthEntries)
          .leftJoin(driverTokens, eq(stationLocalAuthEntries.driverTokenId, driverTokens.id))
          .leftJoin(drivers, eq(driverTokens.driverId, drivers.id))
          .where(eq(stationLocalAuthEntries.stationId, stationId))
          .orderBy(...localAuthEntryListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: count() })
          .from(stationLocalAuthEntries)
          .where(eq(stationLocalAuthEntries.stationId, stationId)),
      ]);

      const data = entries.map((e) => ({
        id: e.id,
        stationId: e.stationId,
        driverTokenId: e.driverTokenId,
        idToken: e.idToken,
        tokenType: e.tokenType,
        authStatus: e.authStatus,
        addedAt: e.addedAt,
        pushedAt: e.pushedAt,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        driverName:
          e.driverFirstName != null
            ? `${e.driverFirstName} ${e.driverLastName ?? ''}`.trim()
            : null,
      }));

      return {
        localVersion: versionRow.localVersion,
        lastSyncAt: versionRow.lastSyncAt,
        lastModifiedAt: versionRow.lastModifiedAt,
        entries: data,
        total: totalResult[0]?.count ?? 0,
      };
    },
  );

  // Available tokens not already on this station's list
  app.get(
    '/stations/:stationId/local-auth-list/available-tokens',
    {
      onRequest: [authorize('stations:read', 'tokens:read')],
      schema: {
        tags: ['Local Auth List'],
        summary: 'List active driver tokens not on this station local auth list',
        description:
          'Active, postpaid driver tokens that are not on the list yet. Prepaid cards are left out: a station must check their balance online.',
        operationId: 'listAvailableTokensForLocalAuth',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        querystring: zodSchema(availableTokensQuery),
        response: {
          200: paginatedResponse(availableTokenItem),
          400: errorWith('Local Controllers turned off', [ERROR_CODES.LOCAL_CONTROLLER_DISABLED]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const query = request.query as z.infer<typeof availableTokensQuery>;

      const station = await getStation(stationId);
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, station.siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      if (await localControllerTargetOff(station.kind)) {
        await reply.status(400).send({
          error: 'Local controllers are turned off in Settings',
          code: 'LOCAL_CONTROLLER_DISABLED',
        });
        return;
      }

      // Get IDs of tokens already on the list
      const existingEntries = await db
        .select({ driverTokenId: stationLocalAuthEntries.driverTokenId })
        .from(stationLocalAuthEntries)
        .where(eq(stationLocalAuthEntries.stationId, stationId));

      const excludeIds = existingEntries
        .map((e) => e.driverTokenId)
        .filter((id): id is string => id != null);

      // Prepaid cards are checked online on every start (balance), never
      // from a local list.
      const conditions = [
        eq(driverTokens.isActive, true),
        isNull(driverTokens.prepaidBalanceCents),
        not(simulatorOnlyDriverToken()),
      ];
      if (excludeIds.length > 0) {
        conditions.push(notInArray(driverTokens.id, excludeIds));
      }
      if (query.search != null && query.search !== '') {
        const searchPattern = containsPattern(query.search);
        const searchCondition = or(
          ilike(driverTokens.idToken, searchPattern),
          ilike(drivers.firstName, searchPattern),
          ilike(drivers.lastName, searchPattern),
          fullNameMatches(drivers.firstName, drivers.lastName, searchPattern),
        );
        if (searchCondition != null) {
          conditions.push(searchCondition);
        }
      }

      const where = and(...conditions);
      const offset = (query.page - 1) * query.limit;

      const [tokens, totalResult] = await Promise.all([
        db
          .select({
            id: driverTokens.id,
            idToken: driverTokens.idToken,
            tokenType: driverTokens.tokenType,
            driverFirstName: drivers.firstName,
            driverLastName: drivers.lastName,
          })
          .from(driverTokens)
          .leftJoin(drivers, eq(driverTokens.driverId, drivers.id))
          .where(where)
          .orderBy(asc(driverTokens.idToken), asc(driverTokens.id))
          .limit(query.limit)
          .offset(offset),
        db
          .select({ count: count() })
          .from(driverTokens)
          .leftJoin(drivers, eq(driverTokens.driverId, drivers.id))
          .where(where),
      ]);

      const data = tokens.map((t) => ({
        id: t.id,
        idToken: t.idToken,
        tokenType: t.tokenType,
        driverName:
          t.driverFirstName != null
            ? `${t.driverFirstName} ${t.driverLastName ?? ''}`.trim()
            : null,
      }));

      return { data, total: totalResult[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // Push tracked entries to the station via OCPP SendLocalList (Differential when it can)
  app.post(
    '/stations/:stationId/local-auth-list/push',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Local Auth List'],
        summary: 'Push tracked entries to station via OCPP SendLocalList',
        description:
          'Reconciles tracked entries with their tokens (drops entries of deleted tokens; each entry gets the token current value, type and status: Blocked when the token or its driver is deactivated, or for a fleet card no member holds while its fleet cannot be billed on account, Expired after its expiry, else Accepted with the expiry as cacheExpiryDateTime; entries of prepaid cards are dropped, since a station checks a prepaid balance online), increments the local list version, reads the station list version with GetLocalListVersion, and dispatches SendLocalList: Differential (changed entries, removed ones without idTokenInfo) when the station still holds the version it last accepted from the CSMS, else Full. On Accepted, updates lastSyncAt and stamps pushedAt on the pushed entries. Returns 400 if the station is offline, 502 on station rejection or command failure, 504 on timeout.',
        operationId: 'pushLocalAuthList',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        response: {
          200: itemResponse(pushResponse),
          400: errorWith(
            'Station offline, an entry OCPP 2.0.1 cannot hold, or Local Controllers turned off',
            [
              ERROR_CODES.STATION_OFFLINE,
              ERROR_CODES.OCPP_VERSION_MISMATCH,
              ERROR_CODES.LOCAL_CONTROLLER_DISABLED,
            ],
          ),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Another push to this station is in progress', [
            ERROR_CODES.LOCAL_LIST_PUSH_IN_PROGRESS,
          ]),
          502: errorWith('Push rejected or command failed', [
            ERROR_CODES.PUSH_REJECTED,
            ERROR_CODES.COMMAND_FAILED,
          ]),
          504: errorWith('Station did not respond within timeout', [ERROR_CODES.COMMAND_TIMEOUT]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;

      const station = await getStation(stationId);
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, station.siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      if (await localControllerTargetOff(station.kind)) {
        await reply.status(400).send({
          error: 'Local controllers are turned off in Settings',
          code: 'LOCAL_CONTROLLER_DISABLED',
        });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      // Changes after this moment stay "unpushed" (lastModifiedAt > lastSyncAt).
      const pushStartedAt = new Date();
      const pushed = await reconcileLocalAuthEntries(stationId, pushStartedAt);

      // One push of a station at a time, from reading the list it last
      // accepted to storing the new one: a lease on the version row, never a
      // transaction held over the station round trips.
      await getOrCreateVersionRow(stationId);
      const leaseId = await claimLocalListPush(stationId);
      if (leaseId == null) {
        await reply.status(409).send({
          error: 'Another push to this station is in progress',
          code: 'LOCAL_LIST_PUSH_IN_PROGRESS',
        });
        return;
      }
      try {
        // The station's list version first (D02): when it still holds the list
        // it last accepted from us, only the changes go out (Differential),
        // else the whole list (Full). No answer sends Full.
        const versionReply = await sendOcppCommandAndWait(
          station.stationId,
          'GetLocalListVersion',
          {},
          undefined,
          { noQueue: true },
        );
        const stationVersion =
          versionReply.error == null ? reportedListVersion(versionReply.response) : null;

        // Atomic version reservation: read-modify-write was racy when two
        // operators clicked Push simultaneously (both computed newVersion = N+1,
        // station treated the second push as a duplicate version and ignored
        // its entries). UPDATE ... SET localVersion = localVersion + 1 RETURNING
        // claims a unique version per request, guaranteed by PostgreSQL row
        // locking. lastSyncAt moves only when the station accepts the list, so
        // a failed push keeps the unpushed-changes banner.
        const [reserved] = await db
          .update(stationLocalAuthVersions)
          .set({
            localVersion: sql`${stationLocalAuthVersions.localVersion} + 1`,
            ...(stationVersion == null
              ? {}
              : { reportedVersion: stationVersion, lastVersionCheckAt: new Date() }),
            updatedAt: new Date(),
          })
          .where(eq(stationLocalAuthVersions.stationId, stationId))
          .returning({
            localVersion: stationLocalAuthVersions.localVersion,
            syncedVersion: stationLocalAuthVersions.syncedVersion,
            syncedList: stationLocalAuthVersions.syncedList,
          });
        const newVersion = reserved?.localVersion ?? 1;
        const update = planLocalListUpdate(
          pushed,
          reserved == null ? null : { version: reserved.syncedVersion, list: reserved.syncedList },
          stationVersion,
        );

        // Build OCPP SendLocalList payload (2.1 format; command-translation handles 1.6)
        const payload: Record<string, unknown> = {
          versionNumber: newVersion,
          updateType: update.updateType,
        };

        // localAuthorizationList has minItems: 1 in OCPP schema, omit when empty
        if (update.localAuthorizationList.length > 0) {
          payload.localAuthorizationList = update.localAuthorizationList;
        }

        const result = await sendOcppCommandAndWait(station.stationId, 'SendLocalList', payload);

        // Refused by the OCPP server for the station's OCPP version (a token
        // type or id OCPP 2.0.1 cannot hold): never sent.
        const refusal = ocppVersionMismatchReason(result);
        if (refusal != null) {
          await reply.status(400).send({ error: refusal, code: 'OCPP_VERSION_MISMATCH' });
          return;
        }

        // The station answered with an error: a refusal, with its reason.
        if (result.callError === true && result.error != null) {
          await reply.status(502).send({
            error: `Station rejected push: ${result.error}`,
            code: 'PUSH_REJECTED',
            details: { stationAnswer: result.error },
          });
          return;
        }

        if (result.error != null) {
          const isTimeout = result.timedOut === true;
          await reply.status(isTimeout ? 504 : 502).send({
            error: result.error,
            code: isTimeout ? 'COMMAND_TIMEOUT' : 'COMMAND_FAILED',
          });
          return;
        }

        const responseStatus = result.response?.['status'] as string | undefined;
        if (responseStatus !== 'Accepted') {
          await reply.status(502).send({
            error: `Station rejected push: ${responseStatus ?? 'Unknown'}`,
            code: 'PUSH_REJECTED',
            details: { stationAnswer: responseStatus ?? 'Unknown' },
          });
          return;
        }

        // The station holds this list: the sync time is the start of the push,
        // so a change made while it ran still shows as unpushed. The guard
        // keeps a newer concurrent push's time.
        await db
          .update(stationLocalAuthVersions)
          .set({ lastSyncAt: pushStartedAt, updatedAt: new Date() })
          .where(
            and(
              eq(stationLocalAuthVersions.stationId, stationId),
              or(
                isNull(stationLocalAuthVersions.lastSyncAt),
                lt(stationLocalAuthVersions.lastSyncAt, pushStartedAt),
              ),
            ),
          );
        // The base of the next Differential, stored only while this push still
        // holds the lease (an expired lease taken by another push loses).
        await db
          .update(stationLocalAuthVersions)
          .set({ syncedVersion: newVersion, syncedList: localListSnapshot(pushed) })
          .where(
            and(
              eq(stationLocalAuthVersions.stationId, stationId),
              eq(stationLocalAuthVersions.pushLeaseId, leaseId),
              or(
                isNull(stationLocalAuthVersions.syncedVersion),
                lt(stationLocalAuthVersions.syncedVersion, newVersion),
              ),
            ),
          );

        // Mark the pushed entries; an entry added while the push ran stays pending.
        const pushedIds = pushed.map((e) => e.entryId);
        if (pushedIds.length > 0) {
          await db
            .update(stationLocalAuthEntries)
            .set({ pushedAt: pushStartedAt })
            .where(inArray(stationLocalAuthEntries.id, pushedIds));
        }

        const actor = getAuditActor(request);
        await writeAudit(
          { table: localAuthListAuditLog, idColumn: 'station_id' },
          {
            entityId: stationId,
            entityIdSnapshot: stationId,
            action: 'pushed',
            ...actor,
            notes: `Pushed ${String(pushed.length)} entries (version ${String(newVersion)}, ${update.updateType}, ${String(update.localAuthorizationList.length)} sent)`,
          },
          db,
          request.log,
        );

        return {
          status: 'Accepted',
          entriesCount: pushed.length,
          version: newVersion,
          updateType: update.updateType,
          sentCount: update.localAuthorizationList.length,
        };
      } finally {
        await releaseLocalListPush(stationId, leaseId);
      }
    },
  );

  // Add tokens to tracked list (DB-only, no OCPP command)
  app.post(
    '/stations/:stationId/local-auth-list/add',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Local Auth List'],
        summary: 'Add tokens to station local auth list (DB-only)',
        description:
          'Adds active, postpaid tokens. Inactive and prepaid tokens are skipped; 400 NO_VALID_TOKENS when none is left.',
        operationId: 'addLocalAuthTokens',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        body: zodSchema(addTokensBody),
        response: {
          200: itemResponse(mutateResponse),
          400: errorWith('No valid tokens, or Local Controllers turned off', [
            ERROR_CODES.NO_VALID_TOKENS,
            ERROR_CODES.LOCAL_CONTROLLER_DISABLED,
          ]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const { tokenIds } = request.body as z.infer<typeof addTokensBody>;

      const station = await getStation(stationId);
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, station.siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      if (await localControllerTargetOff(station.kind)) {
        await reply.status(400).send({
          error: 'Local controllers are turned off in Settings',
          code: 'LOCAL_CONTROLLER_DISABLED',
        });
        return;
      }

      // Fetch only the requested tokens. The prior pattern selected every
      // active driver token in the system and JS-filtered down to the
      // small requested set, which transferred N thousand rows for an
      // operation that touches a handful.
      const requestedTokens =
        tokenIds.length === 0
          ? []
          : await db
              .select({
                id: driverTokens.id,
                idToken: driverTokens.idToken,
                tokenType: driverTokens.tokenType,
              })
              .from(driverTokens)
              .where(
                and(
                  eq(driverTokens.isActive, true),
                  isNull(driverTokens.prepaidBalanceCents),
                  not(simulatorOnlyDriverToken()),
                  inArray(driverTokens.id, tokenIds),
                ),
              );

      if (requestedTokens.length === 0) {
        await reply.status(400).send({ error: 'No valid tokens found', code: 'NO_VALID_TOKENS' });
        return;
      }

      // Insert entries (ignore conflicts for idempotency)
      for (const token of requestedTokens) {
        await db
          .insert(stationLocalAuthEntries)
          .values({
            stationId,
            driverTokenId: token.id,
            idToken: token.idToken,
            tokenType: token.tokenType,
            authStatus: 'Accepted',
          })
          .onConflictDoNothing();
      }

      // Mark list as modified
      await getOrCreateVersionRow(stationId);
      await db
        .update(stationLocalAuthVersions)
        .set({ lastModifiedAt: new Date(), updatedAt: new Date() })
        .where(eq(stationLocalAuthVersions.stationId, stationId));

      const actor = getAuditActor(request);
      await writeAudit(
        { table: localAuthListAuditLog, idColumn: 'station_id' },
        {
          entityId: stationId,
          entityIdSnapshot: stationId,
          action: 'tokens_added',
          ...actor,
          after: { tokenIds: requestedTokens.map((t) => t.id) },
        },
        db,
        request.log,
      );

      return {
        status: 'ok',
        count: requestedTokens.length,
      };
    },
  );

  // Remove entries from tracked list (DB-only, no OCPP command)
  app.post(
    '/stations/:stationId/local-auth-list/remove',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Local Auth List'],
        summary: 'Remove entries from station local auth list (DB-only)',
        operationId: 'removeLocalAuthEntries',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        body: zodSchema(removeEntriesBody),
        response: {
          200: itemResponse(mutateResponse),
          400: errorWith('No valid entries, or Local Controllers turned off', [
            ERROR_CODES.NO_VALID_ENTRIES,
            ERROR_CODES.LOCAL_CONTROLLER_DISABLED,
          ]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const { entryIds } = request.body as z.infer<typeof removeEntriesBody>;

      const station = await getStation(stationId);
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, station.siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      if (await localControllerTargetOff(station.kind)) {
        await reply.status(400).send({
          error: 'Local controllers are turned off in Settings',
          code: 'LOCAL_CONTROLLER_DISABLED',
        });
        return;
      }

      // Fetch only the requested entries scoped to this station - the
      // prior pattern loaded every entry on the station (could be 10k+)
      // and JS-filtered for the small id set the caller asked about.
      const entriesToRemove =
        entryIds.length === 0
          ? []
          : await db
              .select({ id: stationLocalAuthEntries.id })
              .from(stationLocalAuthEntries)
              .where(
                and(
                  eq(stationLocalAuthEntries.stationId, stationId),
                  inArray(stationLocalAuthEntries.id, entryIds),
                ),
              );

      if (entriesToRemove.length === 0) {
        await reply.status(400).send({ error: 'No valid entries found', code: 'NO_VALID_ENTRIES' });
        return;
      }

      // Delete entries from tracking in a single statement instead of N.
      const removeIds = entriesToRemove.map((e) => e.id);
      await db
        .delete(stationLocalAuthEntries)
        .where(
          and(
            eq(stationLocalAuthEntries.stationId, stationId),
            inArray(stationLocalAuthEntries.id, removeIds),
          ),
        );

      // Mark list as modified
      await getOrCreateVersionRow(stationId);
      await db
        .update(stationLocalAuthVersions)
        .set({ lastModifiedAt: new Date(), updatedAt: new Date() })
        .where(eq(stationLocalAuthVersions.stationId, stationId));

      const actor = getAuditActor(request);
      await writeAudit(
        { table: localAuthListAuditLog, idColumn: 'station_id' },
        {
          entityId: stationId,
          entityIdSnapshot: stationId,
          action: 'tokens_removed',
          ...actor,
          before: { entryIds: entriesToRemove.map((e) => e.id) },
        },
        db,
        request.log,
      );

      return {
        status: 'ok',
        count: entriesToRemove.length,
      };
    },
  );
}
