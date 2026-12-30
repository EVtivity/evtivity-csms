// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  eq,
  and,
  count,
  ilike,
  isNotNull,
  asc,
  inArray,
  ne,
  not,
  max,
  exists,
  sql,
} from 'drizzle-orm';
import {
  db,
  chargingProfileTemplates,
  chargingProfilePushes,
  chargingProfilePushStations,
  chargingStations,
  sites,
  vendors,
  writeAudit,
  smartChargingTemplateAuditLog,
  pgErrorCode,
  pgConstraintName,
  PG_UNIQUE_VIOLATION,
  isOperatorStation,
} from '@evtivity/database';
import {
  OCPP_INTEGER_MAX,
  TEMPLATE_NAME_MAX_LENGTH,
  TEMPLATE_PROFILE_ID_MAX,
  TEMPLATE_SCHEDULE_PERIODS_MAX,
  templateCopyName,
} from '@evtivity/lib/template-limits';
import { PUSH_INTERRUPTED } from '@evtivity/lib';
import { getAuditActor } from '../lib/audit-actor.js';
import { parseZodRequest, zodSchema } from '../lib/zod-schema.js';
import { paginationQuery } from '../lib/pagination.js';
import {
  chargingProfilePushListSort,
  chargingProfilePushStationListSort,
  chargingProfileTemplateListSort,
} from '../lib/sorts/smart-charging-list-sort.js';
import { matchingStationListSort } from '../lib/sorts/matching-station-list-sort.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  errorResponse,
  paginatedResponse,
  itemResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import {
  processChargingProfilePush,
  processChargingProfileClear,
} from '../lib/charging-profile-push.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { containsPattern } from '../lib/like-pattern.js';
import type { SQL } from 'drizzle-orm';
import {
  chargingProfileTemplateInScopeSql,
  findScopedChargingProfileTemplate,
  stationInSitesSql,
  targetFilterNotFound,
  targetFilterOutOfScope,
  isRestrictedCompanyWideWrite,
  TEMPLATE_NOT_FOUND,
} from '../lib/fleet-operation-scope.js';
import { authorize } from '../middleware/rbac.js';
import {
  templateProblemReply,
  templateStateProblem,
} from '../lib/charging-profile-template-rules.js';
import { chargingProfileTemplateCondition } from '../lib/template-protocols.js';
import {
  assertTemplateProfileIdAllowed,
  loadManagedStationCondition,
} from '../lib/charging-profile-id.js';

// OCPP 2.1 ChargingProfilePurposeEnumType minus the two purposes excluded from
// templates: TxProfile (needs a transactionId per station) and
// ChargingStationExternalConstraints (reserved for the load-management loop;
// template pushes would race with the 10s allocator).
const TEMPLATE_PROFILE_PURPOSES = [
  'ChargingStationMaxProfile',
  'TxDefaultProfile',
  'PriorityCharging',
  'LocalGeneration',
] as const;

// A push or clear whose stations have not moved for this long lost its
// process (an API restart): it no longer blocks a new operation.
const STALE_TEMPLATE_OPERATION_MS = 10 * 60_000;

/**
 * Starts a push or clear of a template, one at a time per template: while an
 * operation of the template is still running, a second request (a double
 * click, a retry, a clear during a push) gets the running one back instead of
 * racing it on the same stations. An operation that stopped moving is closed
 * first: its pending stations fail as interrupted. The template row lock
 * serializes concurrent requests.
 */
async function beginTemplateOperation(
  templateId: string,
  operation: 'set' | 'clear',
  stations: Array<{ id: string }>,
): Promise<{ pushId: string; alreadyRunning: boolean }> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: chargingProfileTemplates.id })
      .from(chargingProfileTemplates)
      .where(eq(chargingProfileTemplates.id, templateId))
      .for('update');

    const running = await tx
      .select({
        id: chargingProfilePushes.id,
        updatedAt: chargingProfilePushes.updatedAt,
        lastStationUpdate: max(chargingProfilePushStations.updatedAt),
      })
      .from(chargingProfilePushes)
      .leftJoin(
        chargingProfilePushStations,
        eq(chargingProfilePushStations.pushId, chargingProfilePushes.id),
      )
      .where(
        and(
          eq(chargingProfilePushes.templateId, templateId),
          eq(chargingProfilePushes.status, 'active'),
        ),
      )
      .groupBy(chargingProfilePushes.id, chargingProfilePushes.updatedAt);

    const now = Date.now();
    for (const op of running) {
      const lastActivity = Math.max(
        new Date(op.updatedAt).getTime(),
        op.lastStationUpdate != null ? new Date(op.lastStationUpdate).getTime() : 0,
      );
      if (now - lastActivity < STALE_TEMPLATE_OPERATION_MS) {
        return { pushId: op.id, alreadyRunning: true };
      }
      await tx
        .update(chargingProfilePushStations)
        .set({ status: 'failed', errorInfo: PUSH_INTERRUPTED, updatedAt: new Date() })
        .where(
          and(
            eq(chargingProfilePushStations.pushId, op.id),
            eq(chargingProfilePushStations.status, 'pending'),
          ),
        );
      await tx
        .update(chargingProfilePushes)
        .set({ status: 'completed', updatedAt: new Date() })
        .where(eq(chargingProfilePushes.id, op.id));
    }

    const [push] = await tx
      .insert(chargingProfilePushes)
      .values({ templateId, operation, status: 'active', stationCount: stations.length })
      .returning({ id: chargingProfilePushes.id });
    if (push == null) throw new Error('Charging profile push insert returned no row');
    await tx
      .insert(chargingProfilePushStations)
      .values(
        stations.map((s) => ({ pushId: push.id, stationId: s.id, status: 'pending' as const })),
      );
    return { pushId: push.id, alreadyRunning: false };
  });
}

const templateOperationResponse = z
  .object({
    success: z.boolean().describe('True when the request was taken'),
    pushId: z
      .string()
      .describe(
        'The operation ID, empty when no station the template targets is online: nothing was sent',
      ),
    alreadyRunning: z
      .boolean()
      .optional()
      .describe(
        'True when an operation of this template was still running: pushId is that operation and nothing new started',
      ),
  })
  .loose();

const templateItem = z
  .object({
    id: z.string().describe('Template ID'),
    name: z.string().describe('Template name'),
    description: z.string().nullable().describe('Template description'),
    ocppVersion: z.enum(['2.1', '1.6']).describe('OCPP version'),
    profileId: z.number().describe('OCPP charging profile ID'),
    profilePurpose: z.enum(TEMPLATE_PROFILE_PURPOSES).describe('Charging profile purpose'),
    profileKind: z.enum(['Absolute', 'Recurring']).describe('Charging profile kind'),
    recurrencyKind: z.enum(['Daily', 'Weekly']).nullable().describe('Recurrency kind'),
    stackLevel: z.number().describe('Stack level'),
    evseId: z.number().describe('EVSE ID (0 for station-wide)'),
    chargingRateUnit: z.enum(['W', 'A']).describe('Charging rate unit'),
    schedulePeriods: z.unknown().describe('Charging schedule periods (JSONB array)').optional(),
    startSchedule: z.string().nullable().describe('Schedule start time (ISO 8601)'),
    duration: z.number().nullable().describe('Schedule duration in seconds'),
    validFrom: z.string().nullable().describe('Profile validity start (ISO 8601)'),
    validTo: z.string().nullable().describe('Profile validity end (ISO 8601)'),
    targetFilter: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Filter to select target stations (siteId/vendorId/model)'),
    createdAt: z.string().describe('Created timestamp (ISO 8601)'),
    updatedAt: z.string().describe('Updated timestamp (ISO 8601)'),
    matchingStationsCount: z
      .number()
      .optional()
      .describe('Number of stations matching the target filter (only on list endpoint)'),
  })
  .loose();
const templateParams = z.object({ id: z.string().describe('Template ID') });

const filterOptionsItem = z
  .object({
    sites: z
      .array(
        z
          .object({
            id: z.string().describe('Site identifier'),
            name: z.string().describe('Site display name'),
          })
          .loose(),
      )
      .describe('Sites the user can access'),
    vendors: z
      .array(
        z
          .object({
            id: z.string().describe('Vendor identifier'),
            name: z.string().describe('Vendor display name'),
          })
          .loose(),
      )
      .describe('All vendors'),
    models: z.array(z.string()).describe('Distinct station model names'),
    nextProfileId: z.number().describe('The lowest profile ID no template uses yet'),
  })
  .loose();

const matchingStationItem = z
  .object({
    id: z.string().describe('Station UUID'),
    stationId: z.string().describe('OCPP station identifier'),
    model: z.string().nullable().describe('Station model'),
    isOnline: z.boolean().describe('Whether the station is connected'),
    siteName: z.string().nullable().describe('Site name'),
    vendorName: z.string().nullable().describe('Vendor name'),
  })
  .loose();

const pushItem = z
  .object({
    id: z.string().describe('Push ID'),
    templateId: z.string().describe('Template ID'),
    operation: z.string().describe('Push operation (set or clear)'),
    status: z.string().describe('Push status (active or completed)'),
    stationCount: z.number().describe('Number of stations targeted'),
    createdAt: z.string().describe('Created timestamp (ISO 8601)'),
    updatedAt: z.string().describe('Updated timestamp (ISO 8601)'),
    pendingCount: z.number().describe('Stations with pending status'),
    acceptedCount: z.number().describe('Stations that accepted the profile'),
    rejectedCount: z.number().describe('Stations that rejected the profile'),
    failedCount: z.number().describe('Stations where dispatch failed'),
  })
  .loose();

const pushDetailItem = z
  .object({
    id: z.string().describe('Push ID'),
    templateId: z.string().describe('Template ID'),
    operation: z.string().describe('Push operation (set or clear)'),
    status: z.string().describe('Push status (active or completed)'),
    stationCount: z.number().describe('Number of stations targeted'),
    createdAt: z.string().describe('Created timestamp (ISO 8601)'),
    updatedAt: z.string().describe('Updated timestamp (ISO 8601)'),
    pendingCount: z.number().describe('Stations with pending status'),
    acceptedCount: z.number().describe('Stations that accepted the profile'),
    rejectedCount: z.number().describe('Stations that rejected the profile'),
    failedCount: z.number().describe('Stations where dispatch failed'),
    stations: z
      .array(
        z
          .object({
            id: z.number().describe('Push-station row ID'),
            stationId: z.string().describe('Station UUID'),
            stationName: z.string().describe('OCPP station identifier'),
            status: z.string().describe('Per-station push status'),
            errorInfo: z
              .string()
              .nullable()
              .describe(
                'Error info when failed/rejected; a lower case code (push_interrupted, load_managed) when the CSMS itself ended the push for the station',
              ),
            updatedAt: z.string().describe('Updated timestamp (ISO 8601)'),
          })
          .loose(),
      )
      .describe('Per-station push results (paginated)'),
    stationsTotal: z.number().describe('Total number of stations in this push'),
  })
  .loose();

// Postgres unique-violation (23505) on the profile_id constraint. Used as a
// race-safe backstop for the JS-side pre-check on concurrent inserts.
function isProfileIdUniqueViolation(err: unknown): boolean {
  return (
    pgErrorCode(err) === PG_UNIQUE_VIOLATION &&
    pgConstraintName(err) === 'charging_profile_templates_profile_id_unique'
  );
}

const targetFilterSchema = z
  .object({
    siteId: z.string().optional(),
    vendorId: z.string().optional(),
    model: z.string().optional(),
  })
  .optional()
  .nullable();

// Resolve the set of stations a template's push/clear should reach. Combines
// the template's targetFilter (siteId/vendorId/model) with the user's site
// access and the version + online predicates. Pulled out because push and
// clear handlers both build the identical predicate; the matching-stations
// preview adds its own pagination so it inlines the pieces it needs.
async function resolveTemplateTargetStations(
  template: {
    ocppVersion: string;
    profilePurpose: string;
    profileKind: string;
    schedulePeriods: unknown;
    targetFilter: unknown;
  },
  userId: string,
): Promise<Array<{ id: string; stationId: string }>> {
  const filter = template.targetFilter as Record<string, string> | null;

  const accessibleSiteIds = await getUserSiteIds(userId);
  if (accessibleSiteIds != null && accessibleSiteIds.length === 0) return [];

  // Conformance test stations are never a template target.
  const conditions = [
    eq(chargingStations.isOnline, true),
    chargingProfileTemplateCondition(template),
    isOperatorStation(),
  ];
  if (filter?.siteId) conditions.push(eq(chargingStations.siteId, filter.siteId));
  if (filter?.vendorId) conditions.push(eq(chargingStations.vendorId, filter.vendorId));
  if (filter?.model) conditions.push(eq(chargingStations.model, filter.model));
  if (accessibleSiteIds != null) {
    conditions.push(inArray(chargingStations.siteId, accessibleSiteIds));
  }

  return db
    .select({ id: chargingStations.id, stationId: chargingStations.stationId })
    .from(chargingStations)
    .where(and(...conditions));
}

const FIRST_TEMPLATE_PROFILE_ID = 100;

/** The lowest profile id from 100 on that no template uses. */
async function nextFreeProfileId(): Promise<number> {
  const rows = await db
    .select({ profileId: chargingProfileTemplates.profileId })
    .from(chargingProfileTemplates);
  const used = new Set(rows.map((r) => r.profileId));
  let next = FIRST_TEMPLATE_PROFILE_ID;
  while (used.has(next)) next += 1;
  return next;
}

const schedulePeriodSchema = z.object({
  startPeriod: z
    .number()
    .int()
    .min(0)
    .max(OCPP_INTEGER_MAX)
    .describe('Seconds from the start of the schedule. Must be a non-negative integer.'),
  limit: z
    .number()
    .describe(
      'Charging rate limit. Negative values are permitted only for V2G discharge profiles per OCPP 2.1; an OCPP 1.6 template with one answers 400.',
    ),
  numberPhases: z
    .number()
    .int()
    .min(1)
    .max(3)
    .optional()
    .describe('Number of phases (1-3). Optional.'),
});

// The limits of the columns and of the OCPP messages, the same on create and update.
const templateName = z.string().min(1).max(TEMPLATE_NAME_MAX_LENGTH);
const templateProfileId = z
  .number()
  .int()
  .min(1)
  .max(OCPP_INTEGER_MAX)
  .describe(
    `OCPP charging profile ID, 1 to ${String(TEMPLATE_PROFILE_ID_MAX)}. The CSMS uses the higher ones itself: 400 CHARGING_PROFILE_ID_RESERVED`,
  );
const templateStackLevel = z.number().int().min(0).max(OCPP_INTEGER_MAX);
const templateEvseId = z.number().int().min(0).max(OCPP_INTEGER_MAX);
const templateDuration = z.number().int().min(1).max(OCPP_INTEGER_MAX);

const createTemplateBody = z
  .object({
    name: templateName.describe('Template name'),
    description: z.string().optional().describe('Template description'),
    ocppVersion: z.enum(['2.1', '1.6']).default('2.1').describe('OCPP version'),
    profileId: templateProfileId.default(100),
    profilePurpose: z.enum(TEMPLATE_PROFILE_PURPOSES).describe('Charging profile purpose'),
    profileKind: z.enum(['Absolute', 'Recurring']).describe('Charging profile kind'),
    recurrencyKind: z
      .enum(['Daily', 'Weekly'])
      .optional()
      .describe('Recurrency kind (required if Recurring)'),
    stackLevel: templateStackLevel.default(0).describe('Stack level'),
    evseId: templateEvseId.default(0).describe('EVSE ID (0 for station-wide)'),
    chargingRateUnit: z.enum(['W', 'A']).default('W').describe('Charging rate unit'),
    schedulePeriods: z
      .array(schedulePeriodSchema)
      .min(1, 'At least one schedule period is required')
      .max(TEMPLATE_SCHEDULE_PERIODS_MAX)
      .refine(
        (periods) => {
          // OCPP 2.1 chargingSchedulePeriod requires startPeriod values to be
          // strictly ascending so the station can resolve which period is
          // active at any wall-clock offset. Without this guard, overlapping
          // or out-of-order periods reach the station and either get rejected
          // or produce ambiguous behaviour.
          for (let i = 1; i < periods.length; i++) {
            const current = periods[i];
            const previous = periods[i - 1];
            if (current == null || previous == null) return false;
            if (current.startPeriod <= previous.startPeriod) return false;
          }
          return true;
        },
        { error: 'schedulePeriods must be ordered by strictly increasing startPeriod' },
      )
      .describe('Charging schedule periods (ordered by ascending startPeriod)'),
    startSchedule: z.iso
      .datetime()
      .optional()
      .describe(
        'Schedule start time (ISO 8601). Required: Absolute and Recurring profiles carry a start (OCPP 2.1 K01.FR.40)',
      ),
    duration: templateDuration.optional().describe('Schedule duration in seconds'),
    validFrom: z.iso.datetime().optional().describe('Profile validity start (ISO 8601)'),
    validTo: z.iso.datetime().optional().describe('Profile validity end (ISO 8601)'),
    targetFilter: targetFilterSchema.describe('Filter to select target stations'),
  })
  .refine(
    (data) => {
      // Reject obviously-broken validity windows on input so the station
      // never receives a profile that is "valid from 2026-12-01 until
      // 2025-01-01" - stations either reject it cryptically or honour it
      // never, with no operator-visible signal.
      if (data.validFrom != null && data.validTo != null) {
        return new Date(data.validFrom).getTime() < new Date(data.validTo).getTime();
      }
      return true;
    },
    { error: 'validFrom must be strictly before validTo' },
  )
  .refine(
    (data) => {
      // OCPP 2.1 ChargingProfile spec: Recurring profiles MUST carry a
      // startSchedule anchor so the station knows when each cycle begins.
      // Without this guard the station receives a Recurring profile with
      // no anchor and either rejects it or treats it as Absolute.
      if (data.profileKind === 'Recurring') {
        return data.startSchedule != null && data.startSchedule !== '';
      }
      return true;
    },
    {
      error: 'startSchedule is required when profileKind is Recurring',
      path: ['startSchedule'],
    },
  );

const updateTemplateBody = z
  .object({
    name: templateName.optional(),
    description: z.string().nullable().optional(),
    ocppVersion: z.enum(['2.1', '1.6']).optional(),
    profileId: templateProfileId.optional(),
    profilePurpose: z.enum(TEMPLATE_PROFILE_PURPOSES).optional(),
    profileKind: z.enum(['Absolute', 'Recurring']).optional(),
    recurrencyKind: z.enum(['Daily', 'Weekly']).optional().nullable(),
    stackLevel: templateStackLevel.optional(),
    evseId: templateEvseId.optional(),
    chargingRateUnit: z.enum(['W', 'A']).optional(),
    schedulePeriods: z
      .array(schedulePeriodSchema)
      .min(1)
      .max(TEMPLATE_SCHEDULE_PERIODS_MAX)
      .optional(),
    startSchedule: z.iso.datetime().optional().nullable(),
    duration: templateDuration.optional().nullable(),
    validFrom: z.iso.datetime().optional().nullable(),
    validTo: z.iso.datetime().optional().nullable(),
    targetFilter: targetFilterSchema,
  })
  .refine(
    (data) => {
      if (data.validFrom != null && data.validTo != null) {
        return new Date(data.validFrom).getTime() < new Date(data.validTo).getTime();
      }
      return true;
    },
    { error: 'validFrom must be strictly before validTo' },
  );

const templateListQuery = paginationQuery.extend({
  ocppVersion: z.enum(['2.1', '1.6']).optional().describe('Filter by OCPP version'),
  ...chargingProfileTemplateListSort.query,
});

const matchingStationsQuery = paginationQuery.extend({
  status: z.enum(['online', 'offline']).optional().describe('Filter by online status'),
  ...matchingStationListSort.query,
  loadManaged: z
    .enum(['true', 'false'])
    .optional()
    .describe('Only the stations load management controls (true) or does not control (false)'),
});

const pushListQuery = paginationQuery.extend(chargingProfilePushListSort.query);

/** The push detail query: the page of station results and its sort. */
const pushDetailQuery = paginationQuery.extend(chargingProfilePushStationListSort.query);

export function smartChargingRoutes(app: FastifyInstance): void {
  // Filter options for target filter dropdowns
  app.get(
    '/smart-charging/filter-options',
    {
      onRequest: [authorize('smartCharging:read')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Get filter options for smart charging template targeting',
        operationId: 'getSmartChargingFilterOptions',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(filterOptionsItem) },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);

      const siteQuery = db.select({ id: sites.id, name: sites.name }).from(sites);
      const [siteRows, vendorRows, modelRows, nextProfileId] = await Promise.all([
        accessibleSiteIds != null
          ? siteQuery.where(inArray(sites.id, accessibleSiteIds)).orderBy(asc(sites.name))
          : siteQuery.orderBy(asc(sites.name)),
        db.select({ id: vendors.id, name: vendors.name }).from(vendors).orderBy(asc(vendors.name)),
        db
          .selectDistinct({ model: chargingStations.model })
          .from(chargingStations)
          .where(
            accessibleSiteIds != null
              ? and(
                  isNotNull(chargingStations.model),
                  isOperatorStation(),
                  inArray(chargingStations.siteId, accessibleSiteIds),
                )
              : and(isNotNull(chargingStations.model), isOperatorStation()),
          )
          .orderBy(asc(chargingStations.model)),
        nextFreeProfileId(),
      ]);

      return {
        sites: siteRows,
        vendors: vendorRows,
        models: modelRows.map((r) => r.model as string),
        nextProfileId,
      };
    },
  );

  // List templates
  app.get(
    '/smart-charging/templates',
    {
      onRequest: [authorize('smartCharging:read')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'List charging profile templates',
        operationId: 'listChargingProfileTemplates',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(templateListQuery),
        response: { 200: paginatedResponse(templateItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof templateListQuery>;
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      // A restricted user does not see templates that target another site.
      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const conditions: SQL[] = [];
      if (accessibleSiteIds != null) {
        conditions.push(chargingProfileTemplateInScopeSql(accessibleSiteIds));
      }
      if (query.ocppVersion != null) {
        conditions.push(eq(chargingProfileTemplates.ocppVersion, query.ocppVersion));
      }
      if (query.search != null && query.search !== '') {
        conditions.push(ilike(chargingProfileTemplates.name, containsPattern(query.search)));
      }
      const scope = and(...conditions);

      const [rows, countResult] = await Promise.all([
        db
          .select()
          .from(chargingProfileTemplates)
          .where(scope)
          .orderBy(...chargingProfileTemplateListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(chargingProfileTemplates).where(scope),
      ]);

      const data = await Promise.all(
        rows.map(async (template) => {
          const filter = template.targetFilter as Record<string, string> | null;
          const conds = [chargingProfileTemplateCondition(template), isOperatorStation()];
          if (filter?.siteId) conds.push(eq(chargingStations.siteId, filter.siteId));
          if (filter?.vendorId) conds.push(eq(chargingStations.vendorId, filter.vendorId));
          if (filter?.model) conds.push(eq(chargingStations.model, filter.model));
          if (accessibleSiteIds != null) {
            if (accessibleSiteIds.length === 0) return { ...template, matchingStationsCount: 0 };
            conds.push(inArray(chargingStations.siteId, accessibleSiteIds));
          }
          const [r] = await db
            .select({ total: count() })
            .from(chargingStations)
            .where(and(...conds));
          return { ...template, matchingStationsCount: r?.total ?? 0 };
        }),
      );

      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // Get template
  app.get(
    '/smart-charging/templates/:id',
    {
      onRequest: [authorize('smartCharging:read')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Get charging profile template',
        operationId: 'getChargingProfileTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(templateParams),
        response: {
          200: itemResponse(templateItem),
          404: errorWith('Template not found', [ERROR_CODES.TEMPLATE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof templateParams>;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const template = await findScopedChargingProfileTemplate(id, accessibleSiteIds);
      if (template == null) {
        await reply.status(404).send({ error: 'Template not found', code: 'TEMPLATE_NOT_FOUND' });
        return;
      }

      return template;
    },
  );

  // Create template
  app.post(
    '/smart-charging/templates',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Create a charging profile template',
        operationId: 'createChargingProfileTemplate',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createTemplateBody),
        response: {
          201: itemResponse(templateItem),
          400: errorWith('Validation error', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.CHARGING_PROFILE_ID_RESERVED,
          ]),
          404: errorWith('Site or template not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.TEMPLATE_NOT_FOUND,
          ]),
          409: errorWith('Profile id in use', [ERROR_CODES.PROFILE_ID_IN_USE]),
        },
      },
    },
    async (request, reply) => {
      const body = parseZodRequest(createTemplateBody, request.body);
      const { userId } = request.user as { userId: string };
      const createSiteIds = await getUserSiteIds(userId);
      if (isRestrictedCompanyWideWrite(createSiteIds, body.targetFilter)) {
        await reply.status(404).send(TEMPLATE_NOT_FOUND);
        return;
      }
      const outOfScope = await targetFilterOutOfScope(body.targetFilter, createSiteIds);
      if (outOfScope != null) {
        await reply.status(404).send(targetFilterNotFound(outOfScope));
        return;
      }

      // profilePurpose is now constrained to TEMPLATE_PROFILE_PURPOSES at the
      // schema layer; the prior runtime guard against TxProfile and
      // ChargingStationExternalConstraints is unreachable.

      const createProblem = templateStateProblem(body);
      if (createProblem != null) {
        await reply.status(400).send(templateProblemReply(createProblem));
        return;
      }

      // OCPP profile id is the per-station unique identifier; reusing it across
      // templates would have the second push silently overwrite the first on
      // any shared station. The DB has a UNIQUE constraint on profile_id which
      // is the source of truth under concurrency; we still pre-check for a fast
      // 409 response and rely on the constraint to backstop races.
      assertTemplateProfileIdAllowed(body.profileId);
      const existingByProfileId = await db
        .select({ id: chargingProfileTemplates.id })
        .from(chargingProfileTemplates)
        .where(eq(chargingProfileTemplates.profileId, body.profileId))
        .limit(1);
      if (existingByProfileId[0] != null) {
        await reply.status(409).send({
          error: `profileId ${String(body.profileId)} is already used by another template`,
          code: 'PROFILE_ID_IN_USE',
          details: { profileId: body.profileId },
        });
        return;
      }

      try {
        const [template] = await db
          .insert(chargingProfileTemplates)
          .values({
            name: body.name,
            description: body.description ?? null,
            ocppVersion: body.ocppVersion,
            profileId: body.profileId,
            profilePurpose: body.profilePurpose,
            profileKind: body.profileKind,
            recurrencyKind: body.recurrencyKind ?? null,
            stackLevel: body.stackLevel,
            evseId: body.evseId,
            chargingRateUnit: body.chargingRateUnit,
            schedulePeriods: body.schedulePeriods,
            startSchedule: body.startSchedule ? new Date(body.startSchedule) : null,
            duration: body.duration ?? null,
            validFrom: body.validFrom ? new Date(body.validFrom) : null,
            validTo: body.validTo ? new Date(body.validTo) : null,
            targetFilter: body.targetFilter ?? null,
          })
          .returning();

        if (template != null) {
          const actor = getAuditActor(request);
          await writeAudit(
            { table: smartChargingTemplateAuditLog, idColumn: 'template_id' },
            {
              entityId: template.id,
              entityIdSnapshot: template.id,
              action: 'created',
              ...actor,
              after: template,
            },
            db,
            request.log,
          );
        }

        return await reply.status(201).send(template);
      } catch (err) {
        if (isProfileIdUniqueViolation(err)) {
          await reply.status(409).send({
            error: `profileId ${String(body.profileId)} is already used by another template`,
            code: 'PROFILE_ID_IN_USE',
            details: { profileId: body.profileId },
          });
          return;
        }
        throw err;
      }
    },
  );

  // Update template
  app.patch(
    '/smart-charging/templates/:id',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Update a charging profile template',
        operationId: 'updateChargingProfileTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(templateParams),
        body: zodSchema(updateTemplateBody),
        response: {
          200: itemResponse(templateItem),
          400: errorWith('Validation error', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.CHARGING_PROFILE_ID_RESERVED,
          ]),
          404: errorWith('Template or site not found', [
            ERROR_CODES.TEMPLATE_NOT_FOUND,
            ERROR_CODES.SITE_NOT_FOUND,
          ]),
          409: errorWith('Profile id in use', [ERROR_CODES.PROFILE_ID_IN_USE]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof templateParams>;
      const body = parseZodRequest(updateTemplateBody, request.body);

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const existing = await findScopedChargingProfileTemplate(id, accessibleSiteIds);
      if (
        existing == null ||
        isRestrictedCompanyWideWrite(accessibleSiteIds, existing.targetFilter) ||
        (body.targetFilter !== undefined &&
          isRestrictedCompanyWideWrite(accessibleSiteIds, body.targetFilter))
      ) {
        await reply.status(404).send(TEMPLATE_NOT_FOUND);
        return;
      }
      const outOfScope = await targetFilterOutOfScope(body.targetFilter, accessibleSiteIds);
      if (outOfScope != null) {
        await reply.status(404).send(targetFilterNotFound(outOfScope));
        return;
      }

      // Validate the template as it will be stored: the body merged over the
      // existing row, so a partial PATCH cannot leave an invalid combination.
      const patchProblem = templateStateProblem({
        ocppVersion: body.ocppVersion ?? existing.ocppVersion,
        profilePurpose: body.profilePurpose ?? existing.profilePurpose,
        profileKind: body.profileKind ?? existing.profileKind,
        recurrencyKind:
          body.recurrencyKind !== undefined ? body.recurrencyKind : existing.recurrencyKind,
        schedulePeriods: body.schedulePeriods ?? existing.schedulePeriods,
        startSchedule:
          body.startSchedule !== undefined ? body.startSchedule : existing.startSchedule,
        duration: body.duration !== undefined ? body.duration : existing.duration,
        validFrom: body.validFrom !== undefined ? body.validFrom : existing.validFrom,
        validTo: body.validTo !== undefined ? body.validTo : existing.validTo,
      });
      if (patchProblem != null) {
        await reply.status(400).send(templateProblemReply(patchProblem));
        return;
      }

      if (body.profileId !== undefined) assertTemplateProfileIdAllowed(body.profileId);
      // Reject profileId collisions with other templates.
      if (body.profileId !== undefined && body.profileId !== existing.profileId) {
        const collision = await db
          .select({ id: chargingProfileTemplates.id })
          .from(chargingProfileTemplates)
          .where(
            and(
              eq(chargingProfileTemplates.profileId, body.profileId),
              ne(chargingProfileTemplates.id, id),
            ),
          )
          .limit(1);
        if (collision[0] != null) {
          await reply.status(409).send({
            error: `profileId ${String(body.profileId)} is already used by another template`,
            code: 'PROFILE_ID_IN_USE',
            details: { profileId: body.profileId },
          });
          return;
        }
      }

      // Build update object, converting datetime strings to Date objects
      const updateData: Record<string, unknown> = { updatedAt: new Date() };
      if (body.name !== undefined) updateData.name = body.name;
      if (body.description !== undefined) updateData.description = body.description;
      if (body.ocppVersion !== undefined) updateData.ocppVersion = body.ocppVersion;
      if (body.profileId !== undefined) updateData.profileId = body.profileId;
      if (body.profilePurpose !== undefined) updateData.profilePurpose = body.profilePurpose;
      if (body.profileKind !== undefined) updateData.profileKind = body.profileKind;
      if (body.recurrencyKind !== undefined) updateData.recurrencyKind = body.recurrencyKind;
      if (body.stackLevel !== undefined) updateData.stackLevel = body.stackLevel;
      if (body.evseId !== undefined) updateData.evseId = body.evseId;
      if (body.chargingRateUnit !== undefined) updateData.chargingRateUnit = body.chargingRateUnit;
      if (body.schedulePeriods !== undefined) updateData.schedulePeriods = body.schedulePeriods;
      if (body.startSchedule !== undefined)
        updateData.startSchedule = body.startSchedule ? new Date(body.startSchedule) : null;
      if (body.duration !== undefined) updateData.duration = body.duration;
      if (body.validFrom !== undefined)
        updateData.validFrom = body.validFrom ? new Date(body.validFrom) : null;
      if (body.validTo !== undefined)
        updateData.validTo = body.validTo ? new Date(body.validTo) : null;
      if (body.targetFilter !== undefined) updateData.targetFilter = body.targetFilter;

      try {
        const [updated] = await db
          .update(chargingProfileTemplates)
          .set(updateData)
          .where(eq(chargingProfileTemplates.id, id))
          .returning();

        if (updated != null) {
          const actor = getAuditActor(request);
          await writeAudit(
            { table: smartChargingTemplateAuditLog, idColumn: 'template_id' },
            {
              entityId: updated.id,
              entityIdSnapshot: updated.id,
              action: 'updated',
              ...actor,
              before: existing,
              after: updated,
            },
            db,
            request.log,
          );
        }

        return updated;
      } catch (err) {
        if (isProfileIdUniqueViolation(err)) {
          await reply.status(409).send({
            error: `profileId ${String(body.profileId)} is already used by another template`,
            code: 'PROFILE_ID_IN_USE',
            details: { profileId: body.profileId },
          });
          return;
        }
        throw err;
      }
    },
  );

  // Duplicate template
  app.post(
    '/smart-charging/templates/:id/duplicate',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Duplicate a charging profile template',
        operationId: 'duplicateChargingProfileTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(templateParams),
        response: {
          201: itemResponse(templateItem),
          404: errorWith('Template not found', [ERROR_CODES.TEMPLATE_NOT_FOUND]),
          409: errorResponse,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof templateParams>;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const original = await findScopedChargingProfileTemplate(id, accessibleSiteIds);
      if (
        original == null ||
        isRestrictedCompanyWideWrite(accessibleSiteIds, original.targetFilter)
      ) {
        await reply.status(404).send({ error: 'Template not found', code: 'TEMPLATE_NOT_FOUND' });
        return;
      }

      // Allocate a fresh profileId so each duplicate is uniquely addressable
      // when pushed to a station (OCPP profile.id is the per-station unique
      // key): the lowest free one, as the create form offers. Concurrent
      // duplicates can compute the same id, so retry on unique-violation.
      // Bounded so a pathological state can't loop forever.
      let duplicate: typeof chargingProfileTemplates.$inferSelect | undefined;
      const MAX_ALLOC_RETRIES = 10;
      for (let attempt = 0; attempt < MAX_ALLOC_RETRIES; attempt++) {
        const nextProfileId = await nextFreeProfileId();
        try {
          const [row] = await db
            .insert(chargingProfileTemplates)
            .values({
              name: templateCopyName(original.name),
              description: original.description,
              ocppVersion: original.ocppVersion,
              profileId: nextProfileId,
              profilePurpose: original.profilePurpose,
              profileKind: original.profileKind,
              recurrencyKind: original.recurrencyKind,
              stackLevel: original.stackLevel,
              evseId: original.evseId,
              chargingRateUnit: original.chargingRateUnit,
              schedulePeriods: original.schedulePeriods,
              startSchedule: original.startSchedule,
              duration: original.duration,
              validFrom: original.validFrom,
              validTo: original.validTo,
              targetFilter: original.targetFilter,
            })
            .returning();
          duplicate = row;
          break;
        } catch (err) {
          if (!isProfileIdUniqueViolation(err)) throw err;
          // Lost the race; loop to read the next free id and retry.
        }
      }
      if (duplicate == null) {
        await reply
          .status(409)
          .send({ error: 'Could not allocate a free profileId', code: 'PROFILE_ID_ALLOC_FAILED' });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: smartChargingTemplateAuditLog, idColumn: 'template_id' },
        {
          entityId: duplicate.id,
          entityIdSnapshot: duplicate.id,
          action: 'created',
          ...actor,
          after: duplicate,
          notes: `Duplicated from "${original.name}"`,
        },
        db,
        request.log,
      );

      return reply.status(201).send(duplicate);
    },
  );

  // Delete template
  app.delete(
    '/smart-charging/templates/:id',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Delete a charging profile template',
        operationId: 'deleteChargingProfileTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(templateParams),
        response: {
          204: { type: 'null' as const },
          404: errorWith('Template not found', [ERROR_CODES.TEMPLATE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof templateParams>;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const existing = await findScopedChargingProfileTemplate(id, accessibleSiteIds);
      if (
        existing == null ||
        isRestrictedCompanyWideWrite(accessibleSiteIds, existing.targetFilter)
      ) {
        await reply.status(404).send(TEMPLATE_NOT_FOUND);
        return;
      }

      await db.delete(chargingProfileTemplates).where(eq(chargingProfileTemplates.id, id));

      const actor = getAuditActor(request);
      await writeAudit(
        { table: smartChargingTemplateAuditLog, idColumn: 'template_id' },
        {
          entityId: null,
          entityIdSnapshot: id,
          action: 'deleted',
          ...actor,
          before: existing,
        },
        db,
        request.log,
      );

      return reply.status(204).send();
    },
  );

  // Preview matching stations
  app.get(
    '/smart-charging/templates/:id/matching-stations',
    {
      onRequest: [authorize('smartCharging:read')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Preview stations matching the template target filter',
        operationId: 'listChargingProfileMatchingStations',
        security: [{ bearerAuth: [] }],
        params: zodSchema(templateParams),
        querystring: zodSchema(matchingStationsQuery),
        response: {
          200: paginatedResponse(matchingStationItem),
          404: errorWith('Template not found', [ERROR_CODES.TEMPLATE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof templateParams>;
      const query = request.query as z.infer<typeof matchingStationsQuery>;
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const template = await findScopedChargingProfileTemplate(id, accessibleSiteIds);
      if (template == null) {
        await reply.status(404).send({ error: 'Template not found', code: 'TEMPLATE_NOT_FOUND' });
        return;
      }

      const filter = template.targetFilter as Record<string, string> | null;
      // Every station the template targets, online or not, like the count of the
      // list. A push or clear reaches the online ones (resolveTemplateTargetStations).
      const conditions = [chargingProfileTemplateCondition(template), isOperatorStation()];
      if (query.status != null) {
        conditions.push(eq(chargingStations.isOnline, query.status === 'online'));
      }
      if (filter?.siteId) conditions.push(eq(chargingStations.siteId, filter.siteId));
      if (filter?.vendorId) conditions.push(eq(chargingStations.vendorId, filter.vendorId));
      if (filter?.model) conditions.push(eq(chargingStations.model, filter.model));

      if (accessibleSiteIds != null && accessibleSiteIds.length === 0)
        return { data: [], total: 0 };
      if (accessibleSiteIds != null)
        conditions.push(inArray(chargingStations.siteId, accessibleSiteIds));
      if (query.loadManaged != null) {
        const managed = loadManagedStationCondition(chargingStations.id);
        conditions.push(query.loadManaged === 'true' ? managed : not(managed));
      }

      const whereClause = and(...conditions);

      const [data, countResult] = await Promise.all([
        db
          .select({
            id: chargingStations.id,
            stationId: chargingStations.stationId,
            model: chargingStations.model,
            isOnline: chargingStations.isOnline,
            siteName: sites.name,
            vendorName: vendors.name,
          })
          .from(chargingStations)
          .leftJoin(sites, eq(chargingStations.siteId, sites.id))
          .leftJoin(vendors, eq(chargingStations.vendorId, vendors.id))
          .where(whereClause)
          .orderBy(...matchingStationListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(chargingStations).where(whereClause),
      ]);

      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // Push to matching stations
  app.post(
    '/smart-charging/templates/:id/push',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Push charging profile template to matching stations via SetChargingProfile',
        operationId: 'pushChargingProfileTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(templateParams),
        response: {
          200: itemResponse(templateOperationResponse),
          400: errorWith('Template is not valid', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.CHARGING_PROFILE_ID_RESERVED,
          ]),
          404: errorWith('Template not found', [ERROR_CODES.TEMPLATE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof templateParams>;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const template = await findScopedChargingProfileTemplate(id, accessibleSiteIds);
      // A company-wide template reaches every site: pushing it needs access
      // to every site.
      if (
        template == null ||
        isRestrictedCompanyWideWrite(accessibleSiteIds, template.targetFilter)
      ) {
        await reply.status(404).send({ error: 'Template not found', code: 'TEMPLATE_NOT_FOUND' });
        return;
      }

      // A template stored before these rules were checked is not sent as is: the push clears
      // the old profile of the station first, which then would have no limit.
      assertTemplateProfileIdAllowed(template.profileId);
      const stateProblem = templateStateProblem(template);
      if (stateProblem != null) {
        await reply.status(400).send(templateProblemReply(stateProblem));
        return;
      }

      const ocppVersion = template.ocppVersion;

      const targetStations = await resolveTemplateTargetStations(template, userId);
      if (targetStations.length === 0) {
        return { success: true, pushId: '' };
      }

      const { pushId, alreadyRunning } = await beginTemplateOperation(id, 'set', targetStations);
      if (alreadyRunning) {
        return { success: true, pushId, alreadyRunning };
      }

      // Process in background. processChargingProfilePush has its own
      // try/catch and best-effort completion update, but attach an explicit
      // .catch() here so an unexpected rejection (OOM, downstream throw)
      // surfaces in logs instead of becoming an unhandledRejection that
      // could crash the worker.
      processChargingProfilePush(pushId, targetStations, template, ocppVersion).catch(
        (err: unknown) => {
          request.log.error({ err, pushId }, 'Charging profile push failed unexpectedly');
        },
      );

      const actor = getAuditActor(request);
      await writeAudit(
        { table: smartChargingTemplateAuditLog, idColumn: 'template_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'pushed',
          ...actor,
          notes: `Pushed to ${String(targetStations.length)} station(s)`,
        },
        db,
        request.log,
      );

      return { success: true, pushId, alreadyRunning };
    },
  );

  // Batch clear: send ClearChargingProfile to every station matching the
  // template's targetFilter. Mirrors push: same target resolution, same
  // tracking tables (rows tagged operation='clear').
  app.post(
    '/smart-charging/templates/:id/clear',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Clear charging profile from all matching stations',
        operationId: 'clearChargingProfileTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(templateParams),
        response: {
          200: itemResponse(templateOperationResponse),
          404: errorWith('Template not found', [ERROR_CODES.TEMPLATE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof templateParams>;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const template = await findScopedChargingProfileTemplate(id, accessibleSiteIds);
      // Clearing a company-wide template reaches every site as well.
      if (
        template == null ||
        isRestrictedCompanyWideWrite(accessibleSiteIds, template.targetFilter)
      ) {
        await reply.status(404).send(TEMPLATE_NOT_FOUND);
        return;
      }

      const ocppVersion = template.ocppVersion;

      const targetStations = await resolveTemplateTargetStations(template, userId);
      if (targetStations.length === 0) {
        return { success: true, pushId: '' };
      }

      const { pushId, alreadyRunning } = await beginTemplateOperation(id, 'clear', targetStations);
      if (alreadyRunning) {
        return { success: true, pushId, alreadyRunning };
      }

      // Background dispatch with explicit .catch so an unexpected rejection
      // (downstream throw, OOM) surfaces in logs instead of becoming an
      // unhandledRejection that could crash the worker. Mirrors the push
      // path above.
      processChargingProfileClear(
        pushId,
        targetStations,
        {
          profilePurpose: template.profilePurpose,
          stackLevel: template.stackLevel,
          evseId: template.evseId,
        },
        ocppVersion,
      ).catch((err: unknown) => {
        request.log.error({ err, pushId }, 'Charging profile clear failed unexpectedly');
      });

      const actor = getAuditActor(request);
      await writeAudit(
        { table: smartChargingTemplateAuditLog, idColumn: 'template_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'cleared',
          ...actor,
          notes: `Cleared from ${String(targetStations.length)} station(s)`,
        },
        db,
        request.log,
      );

      return { success: true, pushId, alreadyRunning };
    },
  );

  // Push history for a template
  app.get(
    '/smart-charging/templates/:id/pushes',
    {
      onRequest: [authorize('smartCharging:read')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'List push history for a charging profile template',
        operationId: 'listChargingProfilePushes',
        security: [{ bearerAuth: [] }],
        params: zodSchema(templateParams),
        querystring: zodSchema(pushListQuery),
        response: {
          200: paginatedResponse(pushItem),
          404: errorWith('Template not found', [ERROR_CODES.TEMPLATE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof templateParams>;
      const query = request.query as z.infer<typeof pushListQuery>;
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const template = await findScopedChargingProfileTemplate(id, accessibleSiteIds);
      if (template == null) {
        await reply.status(404).send({ error: 'Template not found', code: 'TEMPLATE_NOT_FOUND' });
        return;
      }

      // A restricted user sees only the pushes that reached its stations, with
      // the counts of those stations only.
      const stationScope =
        accessibleSiteIds != null
          ? stationInSitesSql(chargingProfilePushStations.stationId, accessibleSiteIds)
          : undefined;
      const pushWhere =
        stationScope == null
          ? eq(chargingProfilePushes.templateId, id)
          : and(
              eq(chargingProfilePushes.templateId, id),
              exists(
                db
                  .select({ one: sql`1` })
                  .from(chargingProfilePushStations)
                  .where(
                    and(
                      eq(chargingProfilePushStations.pushId, chargingProfilePushes.id),
                      stationScope,
                    ),
                  ),
              ),
            );

      const [pushes, countResult] = await Promise.all([
        db
          .select()
          .from(chargingProfilePushes)
          .where(pushWhere)
          .orderBy(...chargingProfilePushListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(chargingProfilePushes).where(pushWhere),
      ]);

      // One grouped query for all push IDs on this page replaces N parallel
      // per-push queries. The previous Promise.all hid the N+1 with
      // concurrency, but still consumed N pool slots and N round-trips for
      // data that lives in one table. WHERE pushId IN (...) + GROUP BY
      // pushId, status returns one row per (push, status); reduce into
      // a Map<pushId, counts> and stamp each push at render time.
      const pushIds = pushes.map((p) => p.id);
      const statusCountRows =
        pushIds.length > 0
          ? await db
              .select({
                pushId: chargingProfilePushStations.pushId,
                status: chargingProfilePushStations.status,
                count: count(),
              })
              .from(chargingProfilePushStations)
              .where(and(inArray(chargingProfilePushStations.pushId, pushIds), stationScope))
              .groupBy(chargingProfilePushStations.pushId, chargingProfilePushStations.status)
          : [];

      const emptyCounts = (): Record<string, number> => ({
        pendingCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        failedCount: 0,
      });
      const countsByPush = new Map<string, Record<string, number>>();
      for (const row of statusCountRows) {
        const entry = countsByPush.get(row.pushId) ?? emptyCounts();
        entry[`${row.status}Count`] = row.count;
        countsByPush.set(row.pushId, entry);
      }

      const data = pushes.map((push) => {
        const counts = countsByPush.get(push.id) ?? emptyCounts();
        const stationCount =
          stationScope == null
            ? push.stationCount
            : Object.values(counts).reduce((sum, n) => sum + n, 0);
        return { ...push, ...counts, stationCount };
      });

      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // Push detail with per-station results
  app.get(
    '/smart-charging/pushes/:pushId',
    {
      onRequest: [authorize('smartCharging:read')],
      schema: {
        tags: ['Smart Charging'],
        summary: 'Get charging profile push detail with per-station results',
        operationId: 'getChargingProfilePushDetail',
        security: [{ bearerAuth: [] }],
        params: zodSchema(z.object({ pushId: z.string().describe('Push ID') })),
        querystring: zodSchema(pushDetailQuery),
        response: {
          200: itemResponse(pushDetailItem),
          404: errorWith('Push not found', [ERROR_CODES.PUSH_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { pushId } = request.params as { pushId: string };
      const query = request.query as z.infer<typeof pushDetailQuery>;
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const [push] = await db
        .select()
        .from(chargingProfilePushes)
        .where(eq(chargingProfilePushes.id, pushId));
      if (push == null) {
        await reply.status(404).send({ error: 'Push not found', code: 'PUSH_NOT_FOUND' });
        return;
      }

      // A restricted user sees only its own stations of the push, and a push
      // that reached none of them does not exist for it.
      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const stationWhere =
        accessibleSiteIds == null
          ? eq(chargingProfilePushStations.pushId, pushId)
          : and(
              eq(chargingProfilePushStations.pushId, pushId),
              stationInSitesSql(chargingProfilePushStations.stationId, accessibleSiteIds),
            );

      // Status counts and per-station rows hit the same table with no
      // inter-dependency - fetch in parallel to halve the wall-clock on
      // this detail view (polled every 3s while a push is active).
      const [statusCounts, stationRows] = await Promise.all([
        db
          .select({
            status: chargingProfilePushStations.status,
            count: count(),
          })
          .from(chargingProfilePushStations)
          .where(stationWhere)
          .groupBy(chargingProfilePushStations.status),
        db
          .select({
            id: chargingProfilePushStations.id,
            stationId: chargingProfilePushStations.stationId,
            stationName: chargingStations.stationId,
            status: chargingProfilePushStations.status,
            errorInfo: chargingProfilePushStations.errorInfo,
            updatedAt: chargingProfilePushStations.updatedAt,
          })
          .from(chargingProfilePushStations)
          .innerJoin(
            chargingStations,
            eq(chargingProfilePushStations.stationId, chargingStations.id),
          )
          .where(stationWhere)
          .orderBy(...chargingProfilePushStationListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
      ]);

      const counts: Record<string, number> = {
        acceptedCount: 0,
        rejectedCount: 0,
        failedCount: 0,
        pendingCount: 0,
      };
      for (const row of statusCounts) {
        counts[`${row.status}Count`] = row.count;
      }

      const visibleTotal = statusCounts.reduce((sum, row) => sum + row.count, 0);
      if (accessibleSiteIds != null && visibleTotal === 0) {
        await reply.status(404).send({ error: 'Push not found', code: 'PUSH_NOT_FOUND' });
        return;
      }

      const stationCount = accessibleSiteIds == null ? push.stationCount : visibleTotal;
      return {
        ...push,
        ...counts,
        stationCount,
        stations: stationRows,
        stationsTotal: stationCount,
      };
    },
  );
}
