// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { eq, and, ne, count, sql, desc, or, ilike, getTableColumns } from 'drizzle-orm';
import {
  db,
  client,
  getPricingHolidays,
  loadStationPricingChain,
  loadStationEvseKinds,
  pickFromChain,
  pickTariff,
  resolveGroupTariffs,
  getSystemTimezone,
  pgErrorCode,
  PG_FOREIGN_KEY_VIOLATION,
  PG_UNIQUE_VIOLATION,
  sites,
} from '@evtivity/database';
import {
  pricingGroups,
  tariffs,
  pricingGroupAuditLog,
  tariffAuditLog,
  chargingSessions,
  sessionTariffSegments,
  writeAudit,
} from '@evtivity/database';
import {
  tariffRestrictionsSchema,
  derivePriority,
  validateNoOverlap,
  isValidTimezone,
  checkGroupDefault,
  isDefaultCapableTariff,
  TARIFF_CHARGING_TYPES,
  chargingKindsOf,
  escapeLikePattern,
} from '@evtivity/lib';
import type { TariffChargingType } from '@evtivity/lib';
import {
  groupBlocksSiteAvailability,
  loadTariffSiteIds,
  lockPricingGroupScope,
  tariffViews,
  tariffWithSites,
  unknownSiteIds,
  writeTariffSites,
} from '../lib/tariff-sites.js';
import { ocpiIdTooLongForKinds } from '../lib/ocpi-kind-tariff-id.js';
import type { GroupDefaultTariff } from '@evtivity/lib';
import type { TariffRestrictions } from '@evtivity/lib';
import { parseZodRequest, zodSchema } from '../lib/zod-schema.js';
import { hasAtMostDecimals } from '@evtivity/lib/connector-power';
import { TARIFF_PRICE_PATTERN } from '@evtivity/lib/price-display';
import {
  DEFAULT_TARIFF_LOAD_PRIORITY,
  TARIFF_LOAD_PRIORITY_RANGE,
} from '@evtivity/load-rules/load-allocation';
import { ID_PARAMS } from '../lib/id-validation.js';
import {
  itemResponse,
  arrayResponse,
  errorWith,
  paginatedResponse,
} from '../lib/response-schemas.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse, PaginationParams } from '../lib/pagination.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorize } from '../middleware/rbac.js';
import { checkStationSiteAccess, isAllSiteUser, requireAllSiteAccess } from '../lib/site-access.js';
import { auditLostPricingGroup } from '../lib/pricing-assignment-audit.js';
import { pricingGroupExists } from '../lib/pricing-group-lookup.js';
import { publishPricingChanged } from '../lib/pricing-events.js';
import {
  publishedSitesOfPricingGroup,
  publishOcpiLocationPush,
} from '../lib/ocpi-location-push.js';
import { getAuditActor } from '../lib/audit-actor.js';
import {
  PRICING_GROUP_USERS,
  pricingGroupUsage,
  pricingGroupUserIds,
  pricingGroupUsersAudit,
  type PricingGroupUser,
} from '../lib/pricing-group-usage.js';
import type { JwtPayload } from '../plugins/auth.js';

// Company-wide configuration: a site-restricted user gets this 404 before any
// read or write (requireAllSiteAccess, features/site-access-control.md).
const PRICING_GROUP_NOT_FOUND = {
  error: 'Pricing group not found',
  code: 'PRICING_GROUP_NOT_FOUND',
} as const;
const ALL_SITES_PRICING_NOT_FOUND = {
  error: 'No pricing found',
  code: 'PRICING_NOT_FOUND',
} as const;
const ALL_SITES_TARIFF_NOT_FOUND = { error: 'Tariff not found', code: 'TARIFF_NOT_FOUND' } as const;

const groupUsageItem = z.object({
  stations: z.number().int().describe('Stations the group is assigned to'),
  sites: z.number().int().describe('Sites the group is assigned to'),
  drivers: z.number().int().describe('Drivers the group is assigned to'),
  fleets: z.number().int().describe('Fleets the group is assigned to'),
  roamingTariffs: z
    .number()
    .int()
    .describe(
      'Tariffs published to roaming partners that are made from the group or its tariffs; they go with it',
    ),
  defaultGroupName: z
    .string()
    .nullable()
    .describe(
      'The default pricing group, which prices whoever no other group applies to; null without one',
    ),
});

/** The number of users the caller was shown (`usage`); a group with more of them is not deleted. */
const confirmedCount = (users: string) =>
  z.coerce
    .number()
    .int()
    .min(0)
    .default(0)
    .describe(`How many ${users} the caller knows use the group (usage of the group)`);

const deleteGroupQuery = z.object({
  confirmedStations: confirmedCount('stations'),
  confirmedSites: confirmedCount('sites'),
  confirmedDrivers: confirmedCount('drivers'),
  confirmedFleets: confirmedCount('fleets'),
  confirmedRoamingTariffs: confirmedCount('roaming tariffs'),
});

const pricingGroupItem = z
  .object({
    id: z.string().describe('Pricing group identifier'),
    name: z.string().describe('Pricing group display name'),
    description: z.string().nullable().describe('Pricing group description'),
    isDefault: z.boolean().describe('Whether this is the system fallback pricing group'),
    siteAvailabilityAllowed: z
      .boolean()
      .optional()
      .describe(
        'GET /v1/pricing-groups/:id only: whether its tariffs may be limited to selected sites (a driver or fleet group: not the default group, no station or site assignment)',
      ),
    usage: groupUsageItem
      .optional()
      .describe(
        'GET /v1/pricing-groups/:id only, and only for an all-site user: who uses the group',
      ),
    createdAt: z.coerce.date().describe('Timestamp when the pricing group was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the pricing group was last updated'),
  })
  .loose();

const tariffItem = z
  .object({
    id: z.string().describe('Tariff identifier'),
    pricingGroupId: z.string().describe('Owning pricing group identifier'),
    name: z.string().describe('Tariff display name'),
    pricePerKwh: z
      .string()
      .nullable()
      .describe('Cost per kWh in the company currency, e.g. "0.25"'),
    pricePerMinute: z.string().nullable().describe('Cost per active charging minute'),
    pricePerSession: z.string().nullable().describe('Flat fee charged at session start'),
    isActive: z.boolean().describe('Whether this tariff currently participates in resolution'),
    idleFeePricePerMinute: z
      .string()
      .nullable()
      .describe('Cost per minute after the configured idle grace period'),
    taxRate: z.string().nullable().describe('Decimal tax rate (e.g. "0.0825" for 8.25%)'),
    restrictions: z
      .unknown()
      .nullable()
      .describe(
        'JSONB restrictions: timeRange, daysOfWeek, dateRange, holidays, energyThresholdKwh',
      )
      .optional(),
    reservationFeePerMinute: z
      .string()
      .nullable()
      .describe(
        'Reservation holding fee per minute, charged from reservation start to session start',
      ),
    priority: z
      .number()
      .int()
      .min(0)
      .describe(
        'Resolution priority (higher wins). Derived from restriction type (10 time, 20 day+time, 30 seasonal, 40 holiday, 50 energy threshold).',
      ),
    isDefault: z.boolean().describe('Whether this is the fallback tariff for the group'),
    chargingType: z
      .enum(TARIFF_CHARGING_TYPES)
      .describe(
        'Charging type the tariff applies to: ac (EVSEs with AC connectors), dc (EVSEs with DC connectors) or both',
      ),
    maxCurrentA: z
      .number()
      .nullable()
      .describe(
        'Maximum charging current per phase in A that load management gives each AC session on this tariff; null: no limit',
      ),
    loadPriority: z
      .number()
      .int()
      .describe(
        'Load management priority of the sessions on this tariff, 1 (lowest) to 10 (highest), default 5. Applies under the Priority strategy only, among sessions whose stations have the same priority',
      ),
    siteScope: z
      .enum(['all', 'selected'])
      .describe('Site availability: all sites, or the selected sites in siteIds'),
    siteIds: z
      .array(z.string())
      .nullable()
      .describe(
        'The selected sites of a Selected Sites tariff (null for All Sites). A site-restricted reader sees only its own sites.',
      ),
    otherSiteCount: z
      .number()
      .int()
      .min(0)
      .describe('Selected sites the reader may not see (always 0 for an all-site reader)'),
    currentLimitNotEnforcedSiteIds: z
      .array(z.string())
      .describe(
        "Sites in the reader's scope this tariff applies at whose load management is off, so its maxCurrentA is not enforced there (empty without a limit)",
      ),
    createdAt: z.coerce.date().describe('Timestamp when the tariff was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the tariff was last updated'),
  })
  .loose();

const scheduleItem = z
  .object({
    id: z.string().describe('Tariff identifier'),
    name: z.string().describe('Tariff display name'),
    pricePerKwh: z
      .string()
      .nullable()
      .describe('Cost per kWh in the company currency, e.g. "0.25"'),
    pricePerMinute: z.string().nullable().describe('Cost per active charging minute'),
    pricePerSession: z.string().nullable().describe('Flat fee charged at session start'),
    idleFeePricePerMinute: z
      .string()
      .nullable()
      .describe('Cost per minute after the configured idle grace period'),
    reservationFeePerMinute: z
      .string()
      .nullable()
      .describe(
        'Reservation holding fee per minute, charged from reservation start to session start',
      ),
    taxRate: z.string().nullable().describe('Decimal tax rate (e.g. "0.0825" for 8.25%)'),
    restrictions: z
      .unknown()
      .nullable()
      .describe(
        'JSONB restrictions: timeRange, daysOfWeek, dateRange, holidays, energyThresholdKwh',
      )
      .optional(),
    priority: z
      .number()
      .int()
      .min(0)
      .describe('Resolution priority (higher wins). Derived from restriction type.'),
    isDefault: z.boolean().describe('Whether this is the fallback tariff for the group'),
    chargingType: z
      .enum(TARIFF_CHARGING_TYPES)
      .describe('Charging type the tariff applies to (ac, dc or both)'),
    siteScope: z.enum(['all', 'selected']).describe('Site availability (all or selected sites)'),
    isCurrent: z
      .boolean()
      .describe(
        'Whether this tariff is the one resolved as active right now for an AC session, a DC session or a session whose kind is not known yet, evaluated in the `timezone` query parameter or, without it, in the timezone of every site: true only when it is active at all of them (see currentAtSomeSites). GET /v1/stations/:id/active-tariff resolves in the station site timezone.',
      ),
    currentFor: z
      .array(z.enum(['ac', 'dc']))
      .describe(
        'The charging kinds (ac, dc) this tariff is the active one for right now; empty when it is active only while the kind is not known (a mixed EVSE before the connector is named) or not active',
      ),
    currentAtSomeSites: z
      .boolean()
      .describe(
        'Whether the tariff is active right now at some sites but not at all, because their timezones put different tariffs in force. Always false with the `timezone` query parameter',
      ),
  })
  .loose();

const activeTariffItem = z
  .object({
    id: z.string().describe('Tariff identifier'),
    name: z.string().describe('Tariff display name'),
    pricePerKwh: z
      .string()
      .nullable()
      .describe('Cost per kWh in the company currency, e.g. "0.25"'),
    pricePerMinute: z.string().nullable().describe('Cost per active charging minute'),
    pricePerSession: z.string().nullable().describe('Flat fee charged at session start'),
    idleFeePricePerMinute: z
      .string()
      .nullable()
      .describe('Cost per minute after the configured idle grace period'),
    taxRate: z.string().nullable().describe('Decimal tax rate (e.g. "0.0825" for 8.25%)'),
    restrictions: z
      .unknown()
      .nullable()
      .describe(
        'JSONB restrictions: timeRange, daysOfWeek, dateRange, holidays, energyThresholdKwh',
      )
      .optional(),
    priority: z
      .number()
      .int()
      .min(0)
      .describe('Resolution priority (higher wins). Derived from restriction type.'),
    isDefault: z.boolean().describe('Whether this is the fallback tariff for the group'),
    pricingGroupId: z.string().describe('Pricing group identifier this tariff belongs to'),
    pricingGroupName: z.string().describe('Pricing group display name'),
    chargingType: z
      .enum(TARIFF_CHARGING_TYPES)
      .describe('Charging type the tariff applies to (ac, dc or both)'),
    byChargingKind: z
      .array(
        z
          .object({
            chargingKind: z.enum(['ac', 'dc']).describe('The EVSE kind this price applies to'),
            id: z.string().describe('Tariff identifier'),
            name: z.string().describe('Tariff display name'),
            pricePerKwh: z.string().nullable().describe('Cost per kWh'),
            pricePerMinute: z.string().nullable().describe('Cost per active charging minute'),
            pricePerSession: z.string().nullable().describe('Flat fee charged at session start'),
            idleFeePricePerMinute: z.string().nullable().describe('Idle fee per minute'),
            taxRate: z.string().nullable().describe('Decimal tax rate'),
          })
          .loose(),
      )
      .describe(
        "The tariff of each EVSE kind the station has (AC, DC), so a station with AC and DC EVSEs shows both prices. The top-level tariff is the station's only kind, or the Both tariff when it has both kinds.",
      ),
  })
  .loose();

const groupParams = z.object({
  id: ID_PARAMS.pricingGroupId.describe('Pricing group ID'),
});

const scheduleQuery = z.object({
  timezone: z
    .string()
    .max(100)
    .optional()
    .describe(
      'IANA timezone to evaluate the current tariff in, e.g. the site timezone (default: the timezone of every site)',
    ),
});

const tariffParams = z.object({
  id: ID_PARAMS.pricingGroupId.describe('Pricing group ID'),
  tariffId: ID_PARAMS.tariffId.describe('Tariff ID'),
});

const stationParams = z.object({
  id: ID_PARAMS.stationId.describe('Station ID'),
});

// Bounds are expressed as regex patterns rather than .refine(): the JSON Schema conversion
// strips refines when converting to the JSON Schema Fastify actually validates,
// so a refine here would let "0,49" through to Postgres and surface as a 500.
// The API accepts "." as the only decimal separator; locale formats are
// handled by the frontend.
// The database columns are numeric without precision or scale and take anything,
// so the range and the decimals are decided here (`tariffPriceProblem` in the forms).
const nonNegativePrice = z.string().max(50).regex(TARIFF_PRICE_PATTERN, {
  error:
    'Price must be a decimal number from 0 to 999999.9999 with at most 4 decimals, using "." as decimal separator',
});

// Tax rate is a decimal fraction (0.0825 = 8.25%), NOT a percent. A value > 1
// almost always means the operator typed "8.25" thinking percent; the cost
// calculator multiplies subtotal by this number verbatim, so 8.25 would bill
// 825% tax. Cap at 1.0 (100%) which is already higher than any real tax
// jurisdiction and well below the "obvious data-entry error" threshold.
const taxRate = z.string().regex(/^(0*\.\d+|0+(\.\d*)?|0*1(\.0*)?)$/, {
  error: 'Tax rate must be a decimal between 0 and 1 (e.g. 0.0825 for 8.25%)',
});

const createGroupBody = z.object({
  name: z.string().max(255),
  description: z.string().max(500).optional(),
  isDefault: z.boolean().optional().describe('Whether this is the default pricing group'),
});

/** A tariff current limit: 6 to 500 A per phase, at most 1 decimal. */
const maxCurrentA = z
  .number()
  .min(6)
  .max(500)
  .refine((v) => hasAtMostDecimals(v, 1), {
    error: 'Maximum current takes at most 1 decimal',
  });

const MAX_CURRENT_DESCRIPTION =
  'Maximum charging current per phase in A (6 to 500, at most 1 decimal), applied by load management to each session on this tariff. Null: no limit. Not allowed on a DC tariff; on a Both tariff it applies to AC sessions only.';

const LOAD_PRIORITY_DESCRIPTION =
  'Load management priority, 1 (lowest) to 10 (highest), default 5. Under the Priority Based strategy, sessions on this tariff are served before sessions on lower-priority tariffs at stations of the same priority on a circuit. Station priority ranks first.';

const loadPriority = z
  .number()
  .int()
  .min(TARIFF_LOAD_PRIORITY_RANGE.min)
  .max(TARIFF_LOAD_PRIORITY_RANGE.max);

const CURRENT_LIMIT_DC = {
  error: 'A current limit cannot be set on a DC tariff',
  code: 'TARIFF_CURRENT_LIMIT_DC',
} as const;

/** The sites of a Selected Sites tariff: 1 to 500 site ids. */
const siteIdsSchema = z.array(ID_PARAMS.siteId).min(1).max(500);

const createTariffBody = z.object({
  name: z.string().max(255),
  pricePerKwh: nonNegativePrice.optional().describe('Price per kWh as a decimal string'),
  pricePerMinute: nonNegativePrice.optional().describe('Price per minute as a decimal string'),
  pricePerSession: nonNegativePrice.optional().describe('Flat fee per session as a decimal string'),
  isActive: z.boolean().default(true).describe('Whether the tariff is active'),
  idleFeePricePerMinute: nonNegativePrice
    .optional()
    .describe('Idle fee per minute as a decimal string'),
  reservationFeePerMinute: nonNegativePrice
    .optional()
    .describe(
      'Reservation holding fee per minute as a decimal string. Charged for the time between reservation start and session start.',
    ),
  taxRate: taxRate.optional().describe('Tax rate as a decimal (e.g. 0.08 for 8%)'),
  restrictions: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional()
    .describe('Tariff restrictions (time-of-day, etc.)'),
  isDefault: z.boolean().optional().describe('Whether this is the default tariff for the group'),
  chargingType: z
    .enum(TARIFF_CHARGING_TYPES)
    .default('both')
    .describe(
      'Charging type: ac, dc or both (default). An AC or DC tariff applies only on EVSEs of that kind; the default tariff is always both.',
    ),
  siteIds: siteIdsSchema
    .nullable()
    .optional()
    .describe(
      'Site availability: the sites the tariff applies at (Selected Sites), or null or omitted for All Sites. Only on tariffs of driver and fleet pricing groups.',
    ),
  maxCurrentA: maxCurrentA.nullable().optional().describe(MAX_CURRENT_DESCRIPTION),
  loadPriority: loadPriority.optional().describe(LOAD_PRIORITY_DESCRIPTION),
});

const updateGroupBody = z.object({
  name: z.string().max(255).optional(),
  description: z.string().max(500).nullable().optional(),
});

const nullableNonNegativePrice = nonNegativePrice.nullable();

const updateTariffBody = z.object({
  name: z.string().max(255).optional(),
  pricePerKwh: nullableNonNegativePrice.optional().describe('Price per kWh; null to clear'),
  pricePerMinute: nullableNonNegativePrice.optional().describe('Price per minute; null to clear'),
  pricePerSession: nullableNonNegativePrice
    .optional()
    .describe('Flat fee per session; null to clear'),
  isActive: z.boolean().optional().describe('Whether the tariff is active'),
  idleFeePricePerMinute: nullableNonNegativePrice
    .optional()
    .describe('Idle fee per minute; null to clear'),
  reservationFeePerMinute: nullableNonNegativePrice
    .optional()
    .describe('Reservation holding fee per minute; null to clear'),
  taxRate: taxRate.nullable().optional().describe('Tax rate; null to clear'),
  restrictions: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional()
    .describe('Tariff restrictions; null to clear'),
  isDefault: z.boolean().optional().describe('Whether this is the default tariff for the group'),
  chargingType: z.enum(TARIFF_CHARGING_TYPES).optional().describe('Charging type: ac, dc or both'),
  siteIds: siteIdsSchema.nullable().optional().describe('Selected sites, or null for All Sites'),
  maxCurrentA: maxCurrentA.nullable().optional().describe(MAX_CURRENT_DESCRIPTION),
  loadPriority: loadPriority.optional().describe(LOAD_PRIORITY_DESCRIPTION),
});

const DEFAULT_REQUIRED_MESSAGE =
  'A pricing group with tariffs needs one active default tariff without restrictions';

/** Why the requested isDefault flag breaks the default rule. */
function defaultFlagMessage(priority: number, isActive: boolean, scoped: boolean): string {
  if (priority !== 0) return 'A tariff with restrictions cannot be the default tariff';
  if (scoped) {
    return 'An AC, DC or Selected Sites tariff cannot be the default tariff (the default is Both at All Sites)';
  }
  if (!isActive) return 'An inactive tariff cannot be the default tariff';
  return 'An active tariff without restrictions is the default tariff of its group';
}

const SITE_AVAILABILITY_NOT_ALLOWED = {
  error:
    'Site Availability is only for tariffs of driver and fleet pricing groups: this group is assigned to a station or site, or is the default pricing group',
  code: 'TARIFF_SITE_AVAILABILITY_NOT_ALLOWED',
} as const;

/**
 * The scope checks of a tariff write, inside its transaction under the
 * group's lock (D-B, D-C). Returns the refusal to send, or null.
 */
async function scopeRefusal(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  groupId: string,
  chargingType: TariffChargingType,
  siteIds: readonly string[] | null,
): Promise<{ status: 400 | 409; body: Record<string, unknown> } | null> {
  await lockPricingGroupScope(tx, groupId);
  if (siteIds != null) {
    if (await groupBlocksSiteAvailability(tx, groupId)) {
      return { status: 409, body: SITE_AVAILABILITY_NOT_ALLOWED };
    }
    const unknown = await unknownSiteIds(tx, siteIds);
    if (unknown.length > 0) {
      return {
        status: 400,
        body: {
          error: 'Unknown site ids',
          code: 'VALIDATION_ERROR',
          details: { field: 'siteIds', unknownSiteIds: unknown },
        },
      };
    }
  }
  if (chargingType !== 'both') {
    const tooLong = await ocpiIdTooLongForKinds(tx, groupId);
    if (tooLong != null) {
      return {
        status: 400,
        body: {
          error: `The OCPI tariff id ${tooLong} of this group is longer than 33 characters: an AC or DC tariff publishes it as ${tooLong}-AC and ${tooLong}-DC, at most 36 characters`,
          code: 'VALIDATION_ERROR',
          details: { field: 'chargingType' },
        },
      };
    }
  }
  return null;
}

class ScopeRefused extends Error {
  constructor(readonly refusal: { status: 400 | 409; body: Record<string, unknown> }) {
    super('tariff scope refused');
  }
}

async function sendDefaultRequired(reply: FastifyReply, error: string): Promise<void> {
  await reply.status(409).send({ error, code: 'TARIFF_DEFAULT_REQUIRED' });
}

const DEFAULT_REQUIRED_REFUSAL: WriteRefusal = {
  status: 409,
  body: { error: DEFAULT_REQUIRED_MESSAGE, code: 'TARIFF_DEFAULT_REQUIRED' },
};

/** The overlap refusal of a tariff write against the group's active tariffs, or null. */
function overlapRefusal(
  groupTariffs: GroupTariffRow[],
  restrictions: TariffRestrictions | null,
  priority: number,
  excludeTariffId: string | undefined,
  scope: { chargingType: TariffChargingType; siteIds: readonly string[] | null },
): WriteRefusal | null {
  const check = validateNoOverlap(
    groupTariffs
      .filter((t) => t.isActive)
      .map((t) => ({
        id: t.id,
        restrictions: t.restrictions,
        priority: t.priority,
        chargingType: t.chargingType,
        siteIds: t.siteIds,
      })),
    restrictions,
    priority,
    excludeTariffId,
    scope,
  );
  if (check.valid) return null;
  return {
    status: 409,
    body: {
      error: check.message ?? 'Tariff overlap detected',
      code: 'TARIFF_OVERLAP',
      conflictingTariffId: check.conflictingTariffId,
    },
  };
}

/** Every tariff of the group (active or not), as the default rule reads it. */
type GroupTariffRow = GroupDefaultTariff & { priority: number };
type WriteRefusal = { status: 400 | 409; body: Record<string, unknown> };

/** The group's tariffs, read through `executor` (the write transaction under the scope lock). */
async function loadGroupDefaultTariffs(
  groupId: string,
  executor: Parameters<typeof loadTariffSiteIds>[0] = db,
): Promise<GroupTariffRow[]> {
  const rows = await executor
    .select({
      id: tariffs.id,
      restrictions: tariffs.restrictions,
      priority: tariffs.priority,
      isDefault: tariffs.isDefault,
      isActive: tariffs.isActive,
      chargingType: tariffs.chargingType,
      siteScope: tariffs.siteScope,
    })
    .from(tariffs)
    .where(eq(tariffs.pricingGroupId, groupId));
  const siteMap = await loadTariffSiteIds(
    executor,
    rows.filter((t) => t.siteScope === 'selected').map((t) => t.id),
  );
  return rows.map((t) => ({
    id: t.id,
    priority: t.priority,
    isDefault: t.isDefault,
    isActive: t.isActive,
    restrictions: t.restrictions as TariffRestrictions | null,
    chargingType: t.chargingType as TariffChargingType,
    siteIds: t.siteScope === 'selected' ? (siteMap.get(t.id) ?? []) : null,
  }));
}

export function pricingRoutes(app: FastifyInstance): void {
  // Pricing Groups CRUD
  app.get(
    '/pricing-groups',
    {
      onRequest: [authorize('pricing:read')],
      schema: {
        tags: ['Pricing'],
        summary: 'List pricing groups',
        description:
          'Pricing groups newest first, a page at a time. `search` matches the name, the description or the ID.',
        operationId: 'listPricingGroups',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(paginationQuery),
        response: { 200: paginatedResponse(pricingGroupItem) },
      },
    },
    async (request) => {
      const { page, limit, search } = request.query as PaginationParams;
      const pattern = search != null && search !== '' ? `%${escapeLikePattern(search)}%` : null;
      const where =
        pattern != null
          ? or(
              ilike(pricingGroups.name, pattern),
              ilike(pricingGroups.description, pattern),
              ilike(pricingGroups.id, pattern),
            )
          : undefined;
      const [data, totalRows] = await Promise.all([
        db
          .select()
          .from(pricingGroups)
          .where(where)
          .orderBy(desc(pricingGroups.createdAt), desc(pricingGroups.id))
          .limit(limit)
          .offset((page - 1) * limit),
        db.select({ count: count() }).from(pricingGroups).where(where),
      ]);
      return { data, total: totalRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  app.get(
    '/pricing-groups/:id',
    {
      onRequest: [authorize('pricing:read')],
      schema: {
        tags: ['Pricing'],
        summary: 'Get a pricing group by ID',
        operationId: 'getPricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(groupParams),
        response: {
          200: itemResponse(pricingGroupItem),
          404: errorWith('Pricing group not found', [ERROR_CODES.PRICING_GROUP_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof groupParams>;
      const [group] = await db.select().from(pricingGroups).where(eq(pricingGroups.id, id));
      if (group == null) {
        await reply
          .status(404)
          .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
        return;
      }
      const { userId } = request.user as JwtPayload;
      const usage = (await isAllSiteUser(userId)) ? await pricingGroupUsage(db, id) : null;
      return {
        ...group,
        siteAvailabilityAllowed: !(await groupBlocksSiteAvailability(db, id)),
        ...(usage != null ? { usage } : {}),
      };
    },
  );

  app.post(
    '/pricing-groups',
    {
      onRequest: [authorize('pricing:write')],
      schema: {
        tags: ['Pricing'],
        summary: 'Create a pricing group',
        operationId: 'createPricingGroup',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createGroupBody),
        response: {
          201: itemResponse(pricingGroupItem),
          404: errorWith('Pricing group not found, or the user is restricted to some sites', [
            ERROR_CODES.PRICING_GROUP_NOT_FOUND,
          ]),
          409: errorWith('Another pricing group is already the default', [
            ERROR_CODES.PRICING_GROUP_DEFAULT_EXISTS,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PRICING_GROUP_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof createGroupBody>;
      // One default pricing group (uq_pricing_groups_one_default). A second
      // one is refused, not swapped: the default group prices every station
      // without an assignment.
      const sendDefaultExists = async (): Promise<void> => {
        await reply.status(409).send({
          error: 'Another pricing group is already the default',
          code: 'PRICING_GROUP_DEFAULT_EXISTS',
        });
      };
      if (body.isDefault === true) {
        const [current] = await db
          .select({ id: pricingGroups.id })
          .from(pricingGroups)
          .where(eq(pricingGroups.isDefault, true));
        if (current != null) {
          await sendDefaultExists();
          return;
        }
      }
      let group: typeof pricingGroups.$inferSelect | undefined;
      try {
        [group] = await db.insert(pricingGroups).values(body).returning();
      } catch (err) {
        // A concurrent create took the default between the check and the insert.
        if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
          await sendDefaultExists();
          return;
        }
        throw err;
      }
      if (group != null) {
        await writeAudit(
          { table: pricingGroupAuditLog, idColumn: 'pricing_group_id' },
          {
            entityId: group.id,
            entityIdSnapshot: group.id,
            action: 'created',
            ...getAuditActor(request),
            after: group,
          },
          db,
          request.log,
        );
        await publishPricingChanged({ pricingGroupId: group.id, action: 'group.created' });
      }
      await reply.status(201).send(group);
    },
  );

  app.patch(
    '/pricing-groups/:id',
    {
      onRequest: [authorize('pricing:write')],
      schema: {
        tags: ['Pricing'],
        summary: 'Update a pricing group',
        operationId: 'updatePricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(groupParams),
        body: zodSchema(updateGroupBody),
        response: {
          200: itemResponse(pricingGroupItem),
          404: errorWith('Pricing group not found', [ERROR_CODES.PRICING_GROUP_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PRICING_GROUP_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof groupParams>;
      const body = request.body as z.infer<typeof updateGroupBody>;

      const [existing] = await db.select().from(pricingGroups).where(eq(pricingGroups.id, id));
      if (existing == null) {
        await reply
          .status(404)
          .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
        return;
      }

      const [updated] = await db
        .update(pricingGroups)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(pricingGroups.id, id))
        .returning();
      await writeAudit(
        { table: pricingGroupAuditLog, idColumn: 'pricing_group_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'updated',
          ...getAuditActor(request),
          before: existing,
          after: updated,
        },
        db,
        request.log,
      );
      await publishPricingChanged({ pricingGroupId: id, action: 'group.updated' });
      return updated;
    },
  );

  app.delete(
    '/pricing-groups/:id',
    {
      onRequest: [authorize('pricing:write')],
      schema: {
        tags: ['Pricing'],
        summary: 'Delete a pricing group and its tariffs',
        description:
          'The default pricing group cannot be deleted. A group in use is deleted only when the confirmed counts cover every station, site, driver, fleet and roaming tariff that uses it (usage of GET /v1/pricing-groups/:id); with fewer it answers 409 PRICING_GROUP_IN_USE. Their price then comes from the next pricing group that applies to them, else from the default group; its roaming tariffs are no longer published.',
        operationId: 'deletePricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(groupParams),
        querystring: zodSchema(deleteGroupQuery),
        response: {
          204: { type: 'null' as const },
          404: errorWith('Pricing group not found', [ERROR_CODES.PRICING_GROUP_NOT_FOUND]),
          409: errorWith('The default group, or a group or its tariffs in use', [
            ERROR_CODES.PRICING_GROUP_IS_DEFAULT,
            ERROR_CODES.PRICING_GROUP_IN_USE,
            ERROR_CODES.PRICING_GROUP_TARIFFS_IN_USE,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PRICING_GROUP_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof groupParams>;

      const [group] = await db.select().from(pricingGroups).where(eq(pricingGroups.id, id));
      if (group == null) {
        await reply
          .status(404)
          .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
        return;
      }

      const sendIsDefault = async (): Promise<void> => {
        await reply.status(409).send({
          error: 'The default pricing group cannot be deleted',
          code: 'PRICING_GROUP_IS_DEFAULT',
        });
      };
      if (group.isDefault) {
        await sendIsDefault();
        return;
      }

      // Both charging_sessions.tariff_id AND session_tariff_segments.tariff_id
      // reference tariffs.id with ON DELETE NO ACTION. The per-tariff DELETE
      // checks both; the group cascade DELETE must too, or a tariff used only
      // as a split-billing segment slips past and the cascade DELETE throws
      // a raw 500.
      const [sessionUsage, segmentUsage] = await Promise.all([
        db
          .select({ count: count() })
          .from(chargingSessions)
          .innerJoin(tariffs, eq(chargingSessions.tariffId, tariffs.id))
          .where(eq(tariffs.pricingGroupId, id)),
        db
          .select({ count: count() })
          .from(sessionTariffSegments)
          .innerJoin(tariffs, eq(sessionTariffSegments.tariffId, tariffs.id))
          .where(eq(tariffs.pricingGroupId, id)),
      ]);
      const inUse = (sessionUsage[0]?.count ?? 0) > 0 || (segmentUsage[0]?.count ?? 0) > 0;
      if (inUse) {
        await reply.status(409).send({
          error: 'Pricing group has tariffs referenced by charging sessions',
          code: 'PRICING_GROUP_TARIFFS_IN_USE',
        });
        return;
      }

      const query = request.query as z.infer<typeof deleteGroupQuery>;
      const confirmed: Record<PricingGroupUser, number> = {
        stations: query.confirmedStations,
        sites: query.confirmedSites,
        drivers: query.confirmedDrivers,
        fleets: query.confirmedFleets,
        roamingTariffs: query.confirmedRoamingTariffs,
      };
      const groupTariffs = await db.select().from(tariffs).where(eq(tariffs.pricingGroupId, id));
      // Read before the assignments go with the group.
      const pricedSites = await publishedSitesOfPricingGroup(id);
      let outcome: 'missing' | 'default' | 'in_use' | { users: Record<PricingGroupUser, string[]> };
      try {
        outcome = await db.transaction(async (tx) => {
          // The lock keeps a new assignment (its foreign key) and a change of the
          // default out until the group is gone.
          const [locked] = await tx
            .select({ isDefault: pricingGroups.isDefault })
            .from(pricingGroups)
            .where(eq(pricingGroups.id, id))
            .for('update');
          // Another delete was first: it wrote the history.
          if (locked == null) return 'missing';
          if (locked.isDefault) return 'default';
          const users = await pricingGroupUserIds(tx, id);
          if (PRICING_GROUP_USERS.some((kind) => users[kind].length > confirmed[kind])) {
            return 'in_use';
          }
          await tx.delete(tariffs).where(eq(tariffs.pricingGroupId, id));
          await tx.delete(pricingGroups).where(eq(pricingGroups.id, id));
          await auditLostPricingGroup(tx, group, users, getAuditActor(request));
          return { users };
        });
      } catch (err) {
        // Race window: a session could start between the check above and the
        // delete here. Map FK violation back to 409 so the operator sees the
        // same code regardless of which path tripped it.
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
          await reply.status(409).send({
            error: 'Pricing group has tariffs referenced by charging sessions',
            code: 'PRICING_GROUP_TARIFFS_IN_USE',
          });
          return;
        }
        throw err;
      }
      if (outcome === 'missing') {
        await reply
          .status(404)
          .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
        return;
      }
      if (outcome === 'default') {
        await sendIsDefault();
        return;
      }
      if (outcome === 'in_use') {
        await reply.status(409).send({
          error: 'Stations, sites, drivers, fleets or roaming tariffs use this pricing group',
          code: 'PRICING_GROUP_IN_USE',
        });
        return;
      }
      // Audit the cascading deletes too so the pricing audit log shows every
      // tariff that disappeared with the group, not just the group itself.
      for (const t of groupTariffs) {
        await writeAudit(
          { table: tariffAuditLog, idColumn: 'tariff_id' },
          {
            entityId: t.id,
            entityIdSnapshot: t.id,
            action: 'deleted',
            ...getAuditActor(request),
            before: t,
            notes: `cascade from pricing_group ${id}`,
          },
          db,
          request.log,
        );
      }
      await writeAudit(
        { table: pricingGroupAuditLog, idColumn: 'pricing_group_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'deleted',
          ...getAuditActor(request),
          before: { ...group, ...pricingGroupUsersAudit(outcome.users) },
        },
        db,
        request.log,
      );
      await publishPricingChanged({ pricingGroupId: id, action: 'group.deleted' });
      // Their connectors name another tariff now, or none.
      for (const siteId of pricedSites) await publishOcpiLocationPush(siteId, null, request.log);

      await reply.status(204).send();
    },
  );

  // Flat tariff list across all pricing groups. Used by the OCPI tariff
  // mapping UI (which needs a single dropdown of every internal tariff)
  // and any other consumer that does not care which pricing group a tariff
  // belongs to. Returns the page envelope ({ data, total }) so the frontend
  // can switch to a paginated helper later without an API change.
  app.get(
    '/pricing/tariffs',
    {
      onRequest: [authorize('pricing:read')],
      schema: {
        tags: ['Pricing'],
        summary: 'List all tariffs across every pricing group',
        operationId: 'listAllTariffs',
        security: [{ bearerAuth: [] }],
        response: {
          200: paginatedResponse(
            tariffItem.extend({
              pricingGroupName: z
                .string()
                .nullish()
                .describe('Name of the pricing group the tariff belongs to'),
            }),
          ),
        },
      },
    },
    async (request) => {
      const rows = await db
        .select({ ...getTableColumns(tariffs), pricingGroupName: pricingGroups.name })
        .from(tariffs)
        .leftJoin(pricingGroups, eq(tariffs.pricingGroupId, pricingGroups.id))
        .orderBy(desc(tariffs.createdAt), desc(tariffs.id));
      return { data: await tariffViews(request, rows), total: rows.length };
    },
  );

  // Tariff CRUD
  app.get(
    '/pricing-groups/:id/tariffs',
    {
      onRequest: [authorize('pricing:read')],
      schema: {
        tags: ['Pricing'],
        summary: 'List tariffs in a pricing group',
        operationId: 'listGroupTariffs',
        security: [{ bearerAuth: [] }],
        params: zodSchema(groupParams),
        response: { 200: arrayResponse(tariffItem) },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof groupParams>;
      const rows = await db
        .select()
        .from(tariffs)
        .where(eq(tariffs.pricingGroupId, id))
        .orderBy(desc(tariffs.createdAt), desc(tariffs.id));
      return tariffViews(request, rows);
    },
  );

  app.get(
    '/pricing-groups/:id/tariffs/:tariffId',
    {
      onRequest: [authorize('pricing:read')],
      schema: {
        tags: ['Pricing'],
        summary: 'Get a single tariff',
        operationId: 'getGroupTariff',
        security: [{ bearerAuth: [] }],
        params: zodSchema(tariffParams),
        response: {
          200: itemResponse(tariffItem),
          404: errorWith('Tariff not found', [ERROR_CODES.TARIFF_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, tariffId } = request.params as z.infer<typeof tariffParams>;
      // The tariff must belong to the group in the path.
      const [tariff] = await db
        .select()
        .from(tariffs)
        .where(and(eq(tariffs.id, tariffId), eq(tariffs.pricingGroupId, id)));
      if (tariff == null) {
        await reply.status(404).send({ error: 'Tariff not found', code: 'TARIFF_NOT_FOUND' });
        return;
      }
      const [view] = await tariffViews(request, [tariff]);
      return view;
    },
  );

  app.post(
    '/pricing-groups/:id/tariffs',
    {
      onRequest: [authorize('pricing:write')],
      schema: {
        tags: ['Pricing'],
        summary: 'Create a tariff in a pricing group',
        operationId: 'createGroupTariff',
        security: [{ bearerAuth: [] }],
        params: zodSchema(groupParams),
        body: zodSchema(createTariffBody),
        response: {
          201: itemResponse(tariffItem),
          400: errorWith('Invalid restrictions, sites or current limit', [
            ERROR_CODES.INVALID_RESTRICTIONS,
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.TARIFF_CURRENT_LIMIT_DC,
          ]),
          409: errorWith('Tariff conflict', [
            ERROR_CODES.TARIFF_OVERLAP,
            ERROR_CODES.TARIFF_DEFAULT_REQUIRED,
            ERROR_CODES.TARIFF_SITE_AVAILABILITY_NOT_ALLOWED,
          ]),
          404: errorWith('Pricing group not found, or the user is restricted to some sites', [
            ERROR_CODES.PRICING_GROUP_NOT_FOUND,
            ERROR_CODES.TARIFF_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_TARIFF_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof groupParams>;
      const body = parseZodRequest(createTariffBody, request.body);
      if (!(await pricingGroupExists(id))) {
        await reply.status(404).send(PRICING_GROUP_NOT_FOUND);
        return;
      }
      if (body.maxCurrentA != null && body.chargingType === 'dc') {
        await reply.status(400).send(CURRENT_LIMIT_DC);
        return;
      }

      // Validate restrictions
      const restrictions = body.restrictions as TariffRestrictions | null | undefined;
      if (restrictions != null) {
        const parsed = tariffRestrictionsSchema.safeParse(restrictions);
        if (!parsed.success) {
          await reply.status(400).send({
            error: parsed.error.issues.map((i) => i.message).join('; '),
            code: 'INVALID_RESTRICTIONS',
          });
          return;
        }
      }

      const priority = derivePriority(restrictions ?? null);
      const chargingType = body.chargingType;
      const siteIds = body.siteIds ?? null;
      const scope = { chargingType, siteIds };
      // The default rule: an active tariff without
      // restrictions is the group's default, and only it can be. The default
      // is always Both at All Sites.
      const isDefault =
        body.isActive && isDefaultCapableTariff({ restrictions: restrictions ?? null, ...scope });
      if (body.isDefault !== undefined && body.isDefault !== isDefault) {
        await sendDefaultRequired(
          reply,
          defaultFlagMessage(priority, body.isActive, chargingType !== 'both' || siteIds != null),
        );
        return;
      }

      // The overlap and default rules over the group's tariffs. Checked
      // before the transaction for a fast answer, and again inside it under
      // the group's scope lock, so two concurrent writes cannot both pass.
      const ruleRefusal = (groupTariffs: GroupTariffRow[]): WriteRefusal | null => {
        const overlap = overlapRefusal(
          groupTariffs,
          restrictions ?? null,
          priority,
          undefined,
          scope,
        );
        if (overlap != null) return overlap;
        // A restricted tariff needs the group's default first, so a time or
        // energy the restrictions leave out never bills zero.
        const after: GroupDefaultTariff[] = [
          ...groupTariffs.map((t) => ({ ...t, isDefault: isDefault ? false : t.isDefault })),
          {
            id: '',
            restrictions: restrictions ?? null,
            isDefault,
            isActive: body.isActive,
            ...scope,
          },
        ];
        return checkGroupDefault(after).valid ? null : DEFAULT_REQUIRED_REFUSAL;
      };
      const early = ruleRefusal(await loadGroupDefaultTariffs(id));
      if (early != null) {
        await reply.status(early.status).send(early.body);
        return;
      }

      // The scope checks, the default swap, the insert and the sites in one
      // transaction (uq_tariffs_one_default_per_group), under the group's
      // scope lock (D-B).
      let created: (typeof tariffs.$inferSelect & { siteIds: string[] | null }) | undefined;
      try {
        created = await db.transaction(async (tx) => {
          const refusal = await scopeRefusal(tx, id, chargingType, siteIds);
          if (refusal != null) throw new ScopeRefused(refusal);
          const locked = ruleRefusal(await loadGroupDefaultTariffs(id, tx));
          if (locked != null) throw new ScopeRefused(locked);
          if (isDefault) {
            await tx
              .update(tariffs)
              .set({ isDefault: false, updatedAt: new Date() })
              .where(and(eq(tariffs.pricingGroupId, id), eq(tariffs.isDefault, true)));
          }
          const [inserted] = await tx
            .insert(tariffs)
            .values({
              pricingGroupId: id,
              name: body.name,
              pricePerKwh: body.pricePerKwh,
              pricePerMinute: body.pricePerMinute,
              pricePerSession: body.pricePerSession,
              isActive: body.isActive,
              idleFeePricePerMinute: body.idleFeePricePerMinute,
              reservationFeePerMinute: body.reservationFeePerMinute,
              taxRate: body.taxRate,
              restrictions: restrictions ?? null,
              priority,
              isDefault,
              chargingType,
              siteScope: siteIds != null ? 'selected' : 'all',
              maxCurrentA: body.maxCurrentA ?? null,
              loadPriority: body.loadPriority ?? DEFAULT_TARIFF_LOAD_PRIORITY,
            })
            .returning();
          if (inserted == null) return undefined;
          await writeTariffSites(tx, inserted.id, siteIds);
          return tariffWithSites(inserted, siteIds);
        });
      } catch (err) {
        if (err instanceof ScopeRefused) {
          await reply.status(err.refusal.status).send(err.refusal.body);
          return;
        }
        // Somebody deleted the group between the check above and the insert.
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION && !(await pricingGroupExists(id))) {
          await reply.status(404).send(PRICING_GROUP_NOT_FOUND);
          return;
        }
        throw err;
      }
      const tariff = created;
      if (tariff != null) {
        await writeAudit(
          { table: tariffAuditLog, idColumn: 'tariff_id' },
          {
            entityId: tariff.id,
            entityIdSnapshot: tariff.id,
            action: 'created',
            ...getAuditActor(request),
            after: tariff,
          },
          db,
          request.log,
        );
        await publishPricingChanged({
          pricingGroupId: id,
          tariffId: tariff.id,
          action: 'tariff.created',
        });
      }
      await reply
        .status(201)
        .send(tariff == null ? tariff : (await tariffViews(request, [tariff]))[0]);
    },
  );

  app.patch(
    '/pricing-groups/:id/tariffs/:tariffId',
    {
      onRequest: [authorize('pricing:write')],
      schema: {
        tags: ['Pricing'],
        summary: 'Update a tariff',
        operationId: 'updateGroupTariff',
        security: [{ bearerAuth: [] }],
        params: zodSchema(tariffParams),
        body: zodSchema(updateTariffBody),
        response: {
          200: itemResponse(tariffItem),
          400: errorWith('Invalid restrictions, sites or current limit', [
            ERROR_CODES.INVALID_RESTRICTIONS,
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.TARIFF_CURRENT_LIMIT_DC,
          ]),
          404: errorWith('Tariff not found', [ERROR_CODES.TARIFF_NOT_FOUND]),
          409: errorWith('Tariff conflict', [
            ERROR_CODES.TARIFF_OVERLAP,
            ERROR_CODES.TARIFF_DEFAULT_REQUIRED,
            ERROR_CODES.TARIFF_SITE_AVAILABILITY_NOT_ALLOWED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_TARIFF_NOT_FOUND))) return;
      const { id, tariffId } = request.params as z.infer<typeof tariffParams>;
      const body = parseZodRequest(updateTariffBody, request.body);

      // The tariff must belong to the group in the path.
      const [existing] = await db
        .select()
        .from(tariffs)
        .where(and(eq(tariffs.id, tariffId), eq(tariffs.pricingGroupId, id)));
      if (existing == null) {
        await reply.status(404).send({ error: 'Tariff not found', code: 'TARIFF_NOT_FOUND' });
        return;
      }

      // Validate restrictions if being updated
      const restrictions =
        body.restrictions !== undefined
          ? (body.restrictions as TariffRestrictions | null)
          : (existing.restrictions as TariffRestrictions | null);

      if (restrictions != null) {
        const parsed = tariffRestrictionsSchema.safeParse(restrictions);
        if (!parsed.success) {
          await reply.status(400).send({
            error: parsed.error.issues.map((i) => i.message).join('; '),
            code: 'INVALID_RESTRICTIONS',
          });
          return;
        }
      }

      const priority = derivePriority(restrictions);
      const isActive = body.isActive ?? existing.isActive;
      const groupTariffs = await loadGroupDefaultTariffs(existing.pricingGroupId);
      const before = groupTariffs.find((t) => t.id === tariffId);
      const chargingType = body.chargingType ?? (existing.chargingType as TariffChargingType);
      const limitAfter = body.maxCurrentA !== undefined ? body.maxCurrentA : existing.maxCurrentA;
      if (limitAfter != null && chargingType === 'dc') {
        await reply.status(400).send(CURRENT_LIMIT_DC);
        return;
      }
      const siteIds = body.siteIds !== undefined ? body.siteIds : (before?.siteIds ?? null);
      const scope = { chargingType, siteIds };
      // The default follows the rule only when the edit touches it (activity,
      // restrictions, charging type, sites, the flag); a price edit keeps the
      // flag as it is.
      const touchesDefault =
        body.isActive !== undefined ||
        body.restrictions !== undefined ||
        body.isDefault !== undefined ||
        body.chargingType !== undefined ||
        body.siteIds !== undefined;
      const isDefault = touchesDefault
        ? isActive && isDefaultCapableTariff({ restrictions, ...scope })
        : existing.isDefault;
      if (body.isDefault !== undefined && body.isDefault !== isDefault) {
        await sendDefaultRequired(
          reply,
          defaultFlagMessage(priority, isActive, chargingType !== 'both' || siteIds != null),
        );
        return;
      }

      const takesDefault = isDefault && !existing.isDefault;
      // The overlap and default rules, before the transaction and again
      // inside it under the group's scope lock (concurrent writes).
      const ruleRefusal = (rows: GroupTariffRow[]): WriteRefusal | null => {
        const overlap = overlapRefusal(rows, restrictions, priority, tariffId, scope);
        if (overlap != null) return overlap;
        if (!touchesDefault) return null;
        const after: GroupDefaultTariff[] = rows.map((t) =>
          t.id === tariffId
            ? { id: t.id, restrictions, isDefault, isActive, ...scope }
            : { ...t, isDefault: takesDefault ? false : t.isDefault },
        );
        return checkGroupDefault(after).valid ? null : DEFAULT_REQUIRED_REFUSAL;
      };
      const early = ruleRefusal(groupTariffs);
      if (early != null) {
        await reply.status(early.status).send(early.body);
        return;
      }

      const updateData: Record<string, unknown> = { updatedAt: new Date() };
      if (body.name !== undefined) updateData['name'] = body.name;
      if (body.pricePerKwh !== undefined) updateData['pricePerKwh'] = body.pricePerKwh;
      if (body.pricePerMinute !== undefined) updateData['pricePerMinute'] = body.pricePerMinute;
      if (body.pricePerSession !== undefined) updateData['pricePerSession'] = body.pricePerSession;
      if (body.isActive !== undefined) updateData['isActive'] = body.isActive;
      if (body.idleFeePricePerMinute !== undefined)
        updateData['idleFeePricePerMinute'] = body.idleFeePricePerMinute;
      if (body.reservationFeePerMinute !== undefined)
        updateData['reservationFeePerMinute'] = body.reservationFeePerMinute;
      if (body.taxRate !== undefined) updateData['taxRate'] = body.taxRate;
      if (body.restrictions !== undefined) {
        updateData['restrictions'] = body.restrictions;
        updateData['priority'] = priority;
      }
      // Only persist isDefault when it changes, so an unrelated edit writes no
      // spurious "isDefault: true -> true" audit rows.
      if (isDefault !== existing.isDefault) {
        updateData['isDefault'] = isDefault;
      }
      if (body.chargingType !== undefined) updateData['chargingType'] = body.chargingType;
      if (body.maxCurrentA !== undefined) updateData['maxCurrentA'] = body.maxCurrentA;
      if (body.loadPriority !== undefined) updateData['loadPriority'] = body.loadPriority;
      if (body.siteIds !== undefined) {
        updateData['siteScope'] = body.siteIds != null ? 'selected' : 'all';
      }
      const beforeRow = tariffWithSites(existing, before?.siteIds);

      // The scope checks, the default swap, the update and the sites in one
      // transaction (uq_tariffs_one_default_per_group), under the group's
      // scope lock (D-B). Only a changed scope is checked, so a price edit
      // of a tariff in a group written before still saves.
      // Reactivating an AC or DC tariff makes the group publish per kind
      // again, so it takes the same checks (the OCPI id length).
      const scopeChanged =
        body.chargingType !== undefined ||
        body.siteIds !== undefined ||
        (body.isActive === true && !existing.isActive && chargingType !== 'both');
      let updated: (typeof tariffs.$inferSelect & { siteIds: string[] | null }) | undefined;
      try {
        updated = await db.transaction(async (tx) => {
          await lockPricingGroupScope(tx, existing.pricingGroupId);
          const locked = ruleRefusal(await loadGroupDefaultTariffs(existing.pricingGroupId, tx));
          if (locked != null) throw new ScopeRefused(locked);
          if (scopeChanged) {
            const refusal = await scopeRefusal(
              tx,
              existing.pricingGroupId,
              chargingType,
              body.siteIds !== undefined ? siteIds : null,
            );
            if (refusal != null) throw new ScopeRefused(refusal);
          }
          if (takesDefault) {
            await tx
              .update(tariffs)
              .set({ isDefault: false, updatedAt: new Date() })
              .where(
                and(
                  eq(tariffs.pricingGroupId, existing.pricingGroupId),
                  eq(tariffs.isDefault, true),
                  ne(tariffs.id, tariffId),
                ),
              );
          }
          const [row] = await tx
            .update(tariffs)
            .set(updateData)
            .where(eq(tariffs.id, tariffId))
            .returning();
          if (row == null) return undefined;
          if (body.siteIds !== undefined) await writeTariffSites(tx, tariffId, siteIds);
          return tariffWithSites(row, siteIds);
        });
      } catch (err) {
        if (err instanceof ScopeRefused) {
          await reply.status(err.refusal.status).send(err.refusal.body);
          return;
        }
        throw err;
      }
      await writeAudit(
        { table: tariffAuditLog, idColumn: 'tariff_id' },
        {
          entityId: tariffId,
          entityIdSnapshot: tariffId,
          action: 'updated',
          ...getAuditActor(request),
          before: beforeRow,
          after: updated,
        },
        db,
        request.log,
      );
      await publishPricingChanged({
        pricingGroupId: id,
        tariffId,
        action: 'tariff.updated',
      });
      return updated == null ? updated : (await tariffViews(request, [updated]))[0];
    },
  );

  app.delete(
    '/pricing-groups/:id/tariffs/:tariffId',
    {
      onRequest: [authorize('pricing:write')],
      schema: {
        tags: ['Pricing'],
        summary: 'Delete a tariff from a pricing group',
        operationId: 'deleteGroupTariff',
        security: [{ bearerAuth: [] }],
        params: zodSchema(tariffParams),
        response: {
          204: { type: 'null' as const },
          404: errorWith('Tariff not found', [ERROR_CODES.TARIFF_NOT_FOUND]),
          409: errorWith('Tariff in use or the group default', [
            ERROR_CODES.TARIFF_IN_USE,
            ERROR_CODES.TARIFF_DEFAULT_REQUIRED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_TARIFF_NOT_FOUND))) return;
      const { id, tariffId } = request.params as z.infer<typeof tariffParams>;

      // The tariff must belong to the group in the path.
      const [tariff] = await db
        .select()
        .from(tariffs)
        .where(and(eq(tariffs.id, tariffId), eq(tariffs.pricingGroupId, id)));
      if (tariff == null) {
        await reply.status(404).send({ error: 'Tariff not found', code: 'TARIFF_NOT_FOUND' });
        return;
      }

      // Two FKs reference tariffs.id: charging_sessions.tariff_id (the
      // session's primary tariff snapshot) and session_tariff_segments.tariff_id
      // (per-segment snapshots when split-billing crossed tariff boundaries).
      // A tariff used only as a non-primary segment would slip past a
      // sessions-only check and then fail with a raw 500 on the DELETE
      // (the FK is ON DELETE NO ACTION). Check both so the operator gets
      // a clean 409.
      const [sessionUsage, segmentUsage] = await Promise.all([
        db
          .select({ count: count() })
          .from(chargingSessions)
          .where(eq(chargingSessions.tariffId, tariffId)),
        db
          .select({ count: count() })
          .from(sessionTariffSegments)
          .where(eq(sessionTariffSegments.tariffId, tariffId)),
      ]);
      const inUse = (sessionUsage[0]?.count ?? 0) > 0 || (segmentUsage[0]?.count ?? 0) > 0;
      if (inUse) {
        await reply.status(409).send({
          error: 'Tariff is referenced by charging sessions and cannot be deleted',
          code: 'TARIFF_IN_USE',
        });
        return;
      }

      // The default stays while the group has other active tariffs, read
      // under the group's scope lock so a concurrent create cannot add one.
      const defaultKept = await db.transaction(async (tx) => {
        await lockPricingGroupScope(tx, tariff.pricingGroupId);
        const rows = await loadGroupDefaultTariffs(tariff.pricingGroupId, tx);
        const self = rows.find((t) => t.id === tariffId);
        if (
          self?.isDefault === true &&
          !checkGroupDefault(rows.filter((t) => t.id !== tariffId)).valid
        ) {
          return false;
        }
        await tx.delete(tariffs).where(eq(tariffs.id, tariffId));
        return true;
      });
      if (!defaultKept) {
        await sendDefaultRequired(reply, DEFAULT_REQUIRED_MESSAGE);
        return;
      }
      await writeAudit(
        { table: tariffAuditLog, idColumn: 'tariff_id' },
        {
          entityId: tariffId,
          entityIdSnapshot: tariffId,
          action: 'deleted',
          ...getAuditActor(request),
          before: tariff,
        },
        db,
        request.log,
      );
      await publishPricingChanged({
        pricingGroupId: tariff.pricingGroupId,
        tariffId,
        action: 'tariff.deleted',
      });
      await reply.status(204).send();
    },
  );

  /** The time zones sessions are priced in: every site's, else the company's. */
  async function pricingTimezones(): Promise<string[]> {
    const rows = await db.select({ timezone: sites.timezone }).from(sites).groupBy(sites.timezone);
    const zones = rows.map((row) => row.timezone).filter((zone) => isValidTimezone(zone));
    return zones.length > 0 ? zones : [await getSystemTimezone()];
  }

  // Schedule endpoint
  app.get(
    '/pricing-groups/:id/schedule',
    {
      onRequest: [authorize('pricing:read')],
      schema: {
        tags: ['Pricing'],
        summary: 'Get tariff schedule for a pricing group',
        operationId: 'getPricingGroupSchedule',
        security: [{ bearerAuth: [] }],
        params: zodSchema(groupParams),
        querystring: zodSchema(scheduleQuery),
        response: {
          200: arrayResponse(scheduleItem),
          400: errorWith('Invalid timezone', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Pricing group not found', [ERROR_CODES.PRICING_GROUP_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof groupParams>;
      const query = request.query as z.infer<typeof scheduleQuery>;

      if (query.timezone !== undefined && !isValidTimezone(query.timezone)) {
        await reply.status(400).send({ error: 'Invalid IANA timezone', code: 'VALIDATION_ERROR' });
        return;
      }

      const [group] = await db.select().from(pricingGroups).where(eq(pricingGroups.id, id));
      if (group == null) {
        await reply
          .status(404)
          .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
        return;
      }

      // A session is priced in the time zone of its site. The caller names one
      // (a site's, when shown for a site or station); a group on its own asks
      // for every site's zone, and a tariff is current only when all agree.
      const timezones = query.timezone !== undefined ? [query.timezone] : await pricingTimezones();
      const at = new Date();
      const { tariffs: activeTariffs } = await resolveGroupTariffs(
        id,
        { at, timezone: timezones[0] ?? null },
        client,
      );
      // The tariff in force for each charging kind: an AC or DC tariff applies
      // only to sessions of its kind, the Both tariffs while the kind is unknown.
      const holidays = await getPricingHolidays(client);
      const currentByZone = timezones.map((timezone) => {
        const pick = (chargingKind: 'ac' | 'dc' | null): string | null =>
          pickTariff(activeTariffs, { at, timezone, chargingKind }, holidays)?.id ?? null;
        return { any: pick(null), ac: pick('ac'), dc: pick('dc') };
      });
      const isCurrentIn = (tariffId: string, zone: (typeof currentByZone)[number]): boolean =>
        zone.any === tariffId || zone.ac === tariffId || zone.dc === tariffId;

      const schedule = activeTariffs
        .map((t) => ({
          id: t.id,
          name: t.name,
          pricePerKwh: t.pricePerKwh,
          pricePerMinute: t.pricePerMinute,
          pricePerSession: t.pricePerSession,
          idleFeePricePerMinute: t.idleFeePricePerMinute,
          reservationFeePerMinute: t.reservationFeePerMinute,
          taxRate: t.taxRate,
          restrictions: t.restrictions,
          priority: t.priority,
          isDefault: t.isDefault,
          chargingType: t.chargingType,
          siteScope: t.siteIds != null ? ('selected' as const) : ('all' as const),
          isCurrent: currentByZone.every((zone) => isCurrentIn(t.id, zone)),
          currentFor: (['ac', 'dc'] as const).filter((kind) =>
            currentByZone.every((zone) => zone[kind] === t.id),
          ),
          currentAtSomeSites:
            currentByZone.some((zone) => isCurrentIn(t.id, zone)) &&
            !currentByZone.every((zone) => isCurrentIn(t.id, zone)),
        }))
        .sort((a, b) => b.priority - a.priority);

      return schedule;
    },
  );

  // Station active tariff endpoint
  app.get(
    '/stations/:id/active-tariff',
    {
      onRequest: [authorize('pricing:read')],
      schema: {
        tags: ['Pricing'],
        summary: 'Get the currently active tariff for a station',
        operationId: 'getStationActiveTariff',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: itemResponse(activeTariffItem),
          404: errorWith('Station not found, or no pricing for the station', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.NO_PRICING_GROUP,
            ERROR_CODES.NO_TARIFFS,
            ERROR_CODES.NO_MATCHING_TARIFF,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as { userId: string };
      // A station outside the user's sites answers like a missing one (P11).
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // The station's pricing groups in resolution order, their active tariffs
      // and the site timezone (off-peak and holiday boundaries fire at the
      // operator's local clock). A group without a tariff that applies passes
      // to the next one, as billing does.
      const chain = await loadStationPricingChain({ stationUuid: id, driverUuid: null }, client);
      if (chain.length === 0) {
        await reply
          .status(404)
          .send({ error: 'No pricing group found for station', code: 'NO_PRICING_GROUP' });
        return;
      }

      if (!chain.some((p) => p.tariffs.length > 0)) {
        await reply.status(404).send({ error: 'No active tariffs found', code: 'NO_TARIFFS' });
        return;
      }

      // AC or DC: a station whose EVSEs are all of one kind is priced with
      // that kind; a station with both shows the tariff of each kind, and the
      // Both tariff on top (what an unknown kind pays).
      const kinds = chargingKindsOf([...(await loadStationEvseKinds(client, id)).values()]);
      const holidays = await getPricingHolidays(client);
      const at = new Date();
      const topKind = kinds.length === 1 ? (kinds[0] ?? null) : null;
      const picked = pickFromChain(chain, { at, chargingKind: topKind }, holidays);
      if (picked == null) {
        await reply
          .status(404)
          .send({ error: 'No matching tariff for current time', code: 'NO_MATCHING_TARIFF' });
        return;
      }
      const { pricing, tariff: current } = picked;

      const byChargingKind = kinds.flatMap((kind) => {
        const forKind = pickFromChain(chain, { at, chargingKind: kind }, holidays);
        if (forKind == null) return [];
        const t = forKind.tariff;
        return [
          {
            chargingKind: kind,
            id: t.id,
            name: t.name,
            pricePerKwh: t.pricePerKwh,
            pricePerMinute: t.pricePerMinute,
            pricePerSession: t.pricePerSession,
            idleFeePricePerMinute: t.idleFeePricePerMinute,
            taxRate: t.taxRate,
          },
        ];
      });

      const { name, ...tariff } = current;
      return {
        ...tariff,
        name,
        pricingGroupId: pricing.group.id,
        pricingGroupName: pricing.group.name,
        byChargingKind,
      };
    },
  );

  // Pricing audit log: who changed what, when, with before/after snapshots.
  // Filter by entityType + entityId to scope to one pricing group, tariff, or
  // holiday. When called without filters, returns recent activity across the
  // whole pricing system (limited to the configured page size).
  const auditQuery = paginationQuery.extend({
    entityType: z
      .enum(['pricing_group', 'tariff', 'holiday', 'pricing_assignment'])
      .optional()
      .describe('Filter by entity type'),
    entityId: z.string().optional().describe('Filter by entity id (group, tariff, or holiday)'),
    pricingGroupId: z
      .string()
      .optional()
      .describe(
        'Convenience filter: returns audit rows for this pricing group AND every tariff that ever lived inside it. Equivalent to OR-joining (entity_type=pricing_group AND entity_id=:id) with (entity_type=tariff AND entity_id IN (tariffs of this group)).',
      ),
  });

  const auditItem = z
    .object({
      id: z.number().describe('Audit row id'),
      entityType: z.string().describe('pricing_group | tariff | holiday'),
      entityId: z.string().describe('id of the audited entity'),
      action: z.string().describe('created | updated | deleted'),
      actorUserId: z.string().nullable().describe('Operator user id'),
      before: z
        .unknown()
        .nullable()
        .describe('JSONB snapshot of the entity before the mutation')
        .optional(),
      after: z
        .unknown()
        .nullable()
        .describe('JSONB snapshot of the entity after the mutation')
        .optional(),
      notes: z.string().nullable().describe('Optional free-text note'),
      createdAt: z.coerce.date().describe('Audit timestamp'),
    })
    .loose();

  app.get(
    '/pricing-audit',
    {
      onRequest: [authorize('pricing:read')],
      schema: {
        tags: ['Pricing'],
        summary: 'List pricing audit log entries',
        operationId: 'listPricingAudit',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(auditQuery),
        response: {
          200: paginatedResponse(auditItem),
          404: errorWith('No pricing found, or the user is restricted to some sites', [
            ERROR_CODES.PRICING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_PRICING_NOT_FOUND))) return;
      const { page, limit, entityType, entityId, pricingGroupId } = request.query as z.infer<
        typeof auditQuery
      >;
      const offset = (page - 1) * limit;

      // The old single-table pricing_audit_log was split into 4 per-entity
      // tables in migration 0035. The endpoint preserves the unified shape
      // (entity_type + entity_id) by UNION ALL'ing across all four.
      const branches: Array<{ entityType: string; tableName: string; idCol: string }> = [
        {
          entityType: 'pricing_group',
          tableName: 'pricing_group_audit_log',
          idCol: 'pricing_group_id',
        },
        { entityType: 'tariff', tableName: 'tariff_audit_log', idCol: 'tariff_id' },
        { entityType: 'holiday', tableName: 'holiday_audit_log', idCol: 'holiday_id' },
        {
          entityType: 'pricing_assignment',
          tableName: 'pricing_assignment_audit_log',
          idCol: 'pricing_assignment_id',
        },
      ];

      // Build the pricingGroupId filter expression once, used inside the
      // pricing_group and tariff branches below.
      const tariffIdsInGroup =
        pricingGroupId != null
          ? sql`
          ARRAY(
            SELECT id FROM tariffs WHERE pricing_group_id = ${pricingGroupId}
            UNION
            SELECT tariff_id_snapshot FROM tariff_audit_log
            WHERE (before->>'pricingGroupId' = ${pricingGroupId})
               OR (after->>'pricingGroupId' = ${pricingGroupId})
          )
        `
          : null;

      function buildBranch(
        branch: { entityType: string; tableName: string; idCol: string },
        projection: 'data' | 'count',
      ): ReturnType<typeof sql> | null {
        if (entityType != null && entityType !== branch.entityType) return null;
        const conds: ReturnType<typeof sql>[] = [];
        const snapshotCol = `${branch.idCol}_snapshot`;
        if (entityId != null) {
          conds.push(
            sql`(${sql.identifier(branch.idCol)} = ${entityId} OR ${sql.identifier(snapshotCol)} = ${entityId})`,
          );
        }
        if (pricingGroupId != null) {
          if (branch.entityType === 'pricing_group') {
            conds.push(
              sql`(${sql.identifier(branch.idCol)} = ${pricingGroupId} OR ${sql.identifier(snapshotCol)} = ${pricingGroupId})`,
            );
          } else if (branch.entityType === 'tariff' && tariffIdsInGroup != null) {
            conds.push(sql`${sql.identifier(snapshotCol)} = ANY(${tariffIdsInGroup})`);
          } else {
            // pricingGroupId filter does not apply to holiday or
            // pricing_assignment branches; exclude them entirely.
            return null;
          }
        }
        const whereClause = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
        if (projection === 'count') {
          return sql`SELECT 1 AS one FROM ${sql.identifier(branch.tableName)} ${whereClause}`;
        }
        return sql`
          SELECT id,
                 ${branch.entityType}::text AS entity_type,
                 ${sql.identifier(snapshotCol)} AS entity_id,
                 action::text AS action,
                 actor_user_id,
                 before,
                 after,
                 notes,
                 created_at
          FROM ${sql.identifier(branch.tableName)}
          ${whereClause}
        `;
      }

      const dataBranches = branches
        .map((b) => buildBranch(b, 'data'))
        .filter((b): b is ReturnType<typeof sql> => b != null);
      const countBranches = branches
        .map((b) => buildBranch(b, 'count'))
        .filter((b): b is ReturnType<typeof sql> => b != null);

      if (dataBranches.length === 0) {
        return { data: [], total: 0 };
      }

      const dataSql = sql`
        ${sql.join(dataBranches, sql` UNION ALL `)}
        ORDER BY created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
      const countSql = sql`SELECT COUNT(*)::int AS total FROM (${sql.join(countBranches, sql` UNION ALL `)}) sub`;

      const [rowsRes, countRes] = await Promise.all([db.execute(dataSql), db.execute(countSql)]);
      const data = (rowsRes as unknown as Array<Record<string, unknown>>).map((r) => {
        const created = r['created_at'];
        const createdStr =
          created instanceof Date
            ? created
            : typeof created === 'string' || typeof created === 'number'
              ? new Date(created)
              : new Date();
        return {
          id: Number(r['id']),
          entityType: (r['entity_type'] as string | null) ?? '',
          entityId: (r['entity_id'] as string | null) ?? '',
          action: (r['action'] as string | null) ?? '',
          actorUserId: (r['actor_user_id'] as string | null) ?? null,
          before: r['before'] ?? null,
          after: r['after'] ?? null,
          notes: (r['notes'] as string | null) ?? null,
          createdAt: createdStr,
        };
      });
      const total = (countRes as unknown as Array<{ total: number }>)[0]?.total ?? 0;

      return { data, total };
    },
  );
}
