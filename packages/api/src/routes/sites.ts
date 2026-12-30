// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { roundedUtilization } from '@evtivity/lib/utilization';
import { EMAIL_ADDRESS_MAX } from '@evtivity/lib/email-address';
import { DOWN_STATUSES, isStatusIn } from '@evtivity/lib/charger-status';
import {
  endedSessionCountSql,
  roundDowntimeMinutes,
  sessionSuccessPercent,
} from '../lib/session-success.js';
import {
  assignToStationOrSite,
  SITE_LIMITED_GROUP_REPLY,
  SiteLimitedGroupError,
} from '../lib/tariff-sites.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  sessionChargingPointColumns,
  sessionChargingPointShape,
  sessionListStateColumns,
  sessionListStateShape,
  sessionConnector,
  sessionConnectorJoin,
  sessionEvse,
  sessionEvseJoin,
  sessionUnit,
  sessionUnitJoin,
} from '../lib/session-charging-point.js';
import { invalidateAutochargeCaches } from '../lib/autocharge-invalidation.js';
import {
  eq,
  or,
  ilike,
  sql,
  type SQL,
  gt,
  gte,
  lt,
  lte,
  and,
  desc,
  count,
  inArray,
  isNotNull,
  isNull,
} from 'drizzle-orm';
import {
  db,
  insertAudits,
  writeAudit,
  siteAuditLog,
  clearAiUsageCache,
  getCompanyCurrency,
  pgErrorCode,
  PG_FOREIGN_KEY_VIOLATION,
  PG_UNIQUE_VIOLATION,
  isCountedStation,
  isOperatorStation,
  countedStationSql,
  inCountedStation,
  isLocalControllerEnabled,
  siteCapacityKwSql,
  vehicles,
  siteLiveDrawKwSql,
  inOperatorStation,
  SITE_INSIGHT_SUPPRESSION_SOURCES,
  siteInsightsOperatorSuppressedSql,
  siteInsightsSuppressedSql,
  siteInsightSuppressionSourcesSql,
  getPlatformFeePercent,
  readStationDataPlans,
  readLayoutPowerEquipment,
  readSiteLayout,
  setSiteType,
  readSiteLayoutDesignType,
  ChargerPlacementSiteTypeError,
  isFleetEnabled,
  DEPARTURE_READINESS_STATES,
  DEPARTURE_READINESS_REASONS,
  recomputeSiteContinuousCapacity,
  siteHasLoadManagementTree,
  readSiteLayoutFloorPlanObjects,
} from '@evtivity/database';
import { portOutageCtes, roundedUptime } from '@evtivity/services/port-outages';
import { countryContinuousLoadPercent } from '@evtivity/load-rules/load-allocation';
import { loadTreeContext } from '../lib/load-management-audit.js';
import type { SiteTypeChange, SiteLayoutFloorPlanObject } from '@evtivity/database';
import type { SiteInsightSuppressionSource } from '@evtivity/database';
import {
  resumeSiteAiInsights,
  suppressSiteAiInsights,
} from '../services/site-ai-insights.service.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { changedFields } from '../lib/audit-diff.js';
import { sessionCurrencySql } from '@evtivity/services/company-currency';
import {
  itemProfitCents,
  queryRevenue,
  queryRevenueTotal,
  revenueItem,
} from '@evtivity/services/session-revenue';
import { ROW_IMPORT_BODY_LIMIT } from '../lib/import-limits.js';
import { siteNameEq } from '../lib/site-lookup.js';
import {
  readLayoutMaintenanceWindows,
  readLayoutReservations,
  type LayoutTimeWindow,
} from '../lib/site-layout-status-windows.js';
import { publishPricingChanged } from '../lib/pricing-events.js';
import { announceSiteChanged } from '../lib/site-events.js';
import { pricingGroupExists } from '../lib/pricing-group-lookup.js';
import {
  sites,
  guestSessions,
  chargingStations,
  chargingSessions,
  drivers,
  meterValues,
  evses,
  connectors,
  siteLoadManagement,
  displayMessages,
  pricingGroupSites,
  pricingGroups,
  carbonIntensityFactors,
  pricingAssignmentAuditLog,
  siteElectricityRatePeriods,
  sitePaymentConfigs,
  paymentRecords,
  vendors,
  readUnitsOfStations,
} from '@evtivity/database';
import {
  isValidTimezone,
  electricityRateRestrictionsSchema,
  deriveElectricityRatePriority,
  STATION_MESSAGE_LANGUAGES,
  isKnownCountry,
  DATA_PLANS,
  ENERGY_ASSET_TYPES,
  TRANSFORMER_KINDS,
} from '@evtivity/lib';
import { SITE_IMPORT_REASONS } from '@evtivity/lib/site-import';
import {
  changeSiteDataPlan,
  siteDataPlanImpact,
} from '@evtivity/services/station-data-plan.service';
import type { ElectricityRatePeriodRestrictions } from '@evtivity/lib';
import { AppError, ValidationError } from '@evtivity/lib';
import { CHARGER_PLACEMENTS, SITE_TYPES, type SiteLayoutSettings } from '@evtivity/lib/site-layout';
import { DESIGNER_SITE_TYPES, isDesignerSiteType } from '@evtivity/lib/site-layout-design';
import { VEHICLE_BODY_TYPES, VEHICLE_COLORS } from '@evtivity/lib/vehicle-appearance';
import { avatarItem } from '../lib/avatar-item.js';
import { readLayoutEvseSessions, readLayoutStationSessions } from '../lib/site-layout-sessions.js';
import {
  connectorPluggedIn,
  downConnectorKey,
  readStatusesBeforeDown,
} from '../lib/site-layout-plugged.js';
import type { LayoutEvseSession, LayoutStationSession } from '../lib/site-layout-sessions.js';
import {
  resolveLayoutScreenMessages,
  SCREEN_MESSAGE_SOURCES,
  viewerScreenLanguage,
} from '../lib/site-layout-screen-message.js';
import { resolveLayoutPriceDisplays } from '../lib/site-layout-price-display.js';
import {
  layoutOcppVersion,
  readLayoutStationLinks,
  readLayoutWiredLinks,
} from '../lib/site-layout-connectivity.js';
import type { LayoutStationLink, LayoutWiredLink } from '../lib/site-layout-connectivity.js';
import {
  REPLAY_MAX_CHANGES,
  REPLAY_MAX_DAYS_BACK,
  REPLAY_MAX_STATIONS,
  readSiteLayoutReplay,
  replayDayBounds,
} from '../lib/site-layout-replay.js';
import { freePlacementSchema, siteLayoutSettingsSchema } from '@evtivity/lib/site-layout-schema';
import { assertWholePosition, coordinateField } from '../lib/coordinate-field.js';
import { parseZodRequest, rejectUnknownBodyKeys, zodSchema } from '../lib/zod-schema.js';
import { sessionListSort } from '../lib/sorts/session-list-sort.js';
import {
  sessionBillingColumns,
  sessionBillingShape,
  withBillingFor,
  sessionVehicleColumns,
  sessionVehicleShape,
  withVehicleCapture,
} from '../lib/session-list-columns.js';
import {
  stationBadgeSelect,
  stationListShape,
  stationUnitSummarySelect,
  withoutStationReadFields,
} from '../lib/station-list-columns.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  successResponse,
  paginatedResponse,
  itemResponse,
  arrayResponse,
  errorWith,
} from '../lib/response-schemas.js';
import {
  buildDerivedStatusSubquery,
  buildStatusReasonSubquery,
} from '@evtivity/services/station-derived-status';
import { ERROR_CODES, ERROR_MESSAGES } from '../lib/error-codes.generated.js';
import { AI_INSIGHT_SCOPE_REASONS } from '@evtivity/lib/ai-insights';
import {
  initialSiteAiInsightsSelected,
  isOutsideAiInsightScope,
  siteAiInsightsScopeStatus,
} from '../services/ai-insight-scope.service.js';
import {
  exportSitesCsv,
  exportSitesTemplateCsv,
  importSitesCsv,
} from '../services/site-import.service.js';
import { siteSearchCondition } from '../lib/site-search.js';
import { getUserSiteIds, requireAllSiteAccess } from '../lib/site-access.js';
import { dateRangeQuery, fillDates, resolveCalendarRange } from '../lib/date-range.js';
import { buildUnderMaintenanceSubquery } from '../lib/station-maintenance-flag.js';
import { siteListSort } from '../lib/sorts/site-list-sort.js';
import { siteStationListSort } from '../lib/sorts/station-list-sort.js';
import type { JwtPayload } from '../plugins/auth.js';
import {
  canReadMoney,
  maskMoneyFields,
  METRICS_MONEY_FIELDS,
  REVENUE_HISTORY_MONEY_FIELDS,
} from '../lib/money-visibility.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { replanSiteAfterWrite } from '../lib/site-plan-stale.js';
import { requestStationMessageRepush } from '@evtivity/services/station-message.service';
import {
  countStoredElectricityCosts,
  recalculateSiteElectricityCost,
  replaceSiteElectricityCosts,
  type ElectricityCostPeriod,
} from '@evtivity/services/electricity-cost.service';
import { zonedDayRange } from '@evtivity/lib/timezone';
import { currentTimezone } from '@evtivity/lib/timezone-names';
import { forgetRememberedEnergyAssets } from '@evtivity/services/load-management-energy-assets';
import { setSiteFreeVend } from '../services/free-vend.service.js';
import { deleteSiteFloorPlanObjects } from '../services/site-floor-plan-upload.js';
import { siteInScope } from '../lib/site-scope.js';
import {
  captureDeletedSiteLocation,
  keepDeletedSiteLocation,
  publishOcpiDeletedSiteLocation,
  publishOcpiLocationPush,
} from '../lib/ocpi-location-push.js';
import type { DeletedSiteLocation } from '../lib/ocpi-location-push.js';
import { meterMinuteSeries } from '../lib/meter-minute-series.js';
import { siteStationWindows } from '@evtivity/services/station-site-windows';

/**
 * One row of the file. The limits stand in `SITE_IMPORT_COLUMNS`: the import checks every row by
 * itself, so the schema takes any text and a wrong row never refuses the others.
 * onboardingStatus is left out: it has approve and reject endpoints of its own, which the import
 * would bypass. The export holds it so operators can see it.
 */
const importCell = (description: string): z.ZodType => z.string().nullish().describe(description);
const importSiteRow = z.object({
  siteName: importCell('Name of the site, 1 to 255 characters. Required'),
  stationId: importCell('OCPP station ID, 1 to 128 letters, digits and * - _ = : + | @ .'),
  stationModel: importCell('Model, at most 100 characters'),
  stationSerialNumber: importCell('Serial number, at most 100 characters'),
  stationStatus: importCell('available, unavailable or faulted'),
  evseId: importCell('EVSE number, a whole number from 1. Needs stationId'),
  connectorId: importCell('Connector number, a whole number from 1. Needs evseId'),
  connectorType: importCell('Connector type, such as CCS2 or Type2'),
  maxPowerKw: importCell(
    'Maximum power in kW, 0 to 10000. A connector needs it or maxCurrentAmps, above 0',
  ),
  maxCurrentAmps: importCell(
    'Maximum current in amps, 0 to 1000, at most 1 decimal. A connector needs it or maxPowerKw, above 0',
  ),
  stationVendor: importCell('Name of a vendor, any case'),
  stationUsesUnits: importCell(
    'Uses Station Units: true or false (any case). Empty is off for a new station and unchanged for an existing one. True is refused for the row while the Enable Station Units setting is off, false while the station has units',
  ),
});

const importSiteBody = z.object({
  rows: z.array(importSiteRow).max(10000),
  updateExisting: z
    .boolean()
    .describe('When true, updates existing sites/stations matched by name/stationId'),
});

const siteParams = z.object({
  id: ID_PARAMS.siteId.describe('Site ID'),
});

const sitePricingGroupItem = z
  .object({
    id: z.string().describe('Pricing group identifier'),
    name: z.string().max(255).describe('Display name of the pricing group'),
    description: z.string().nullable().describe('Description of the pricing group'),
    isDefault: z.boolean().describe('Whether this is the system default pricing group'),
    tariffCount: z.number().int().min(0).describe('Number of tariffs in this pricing group'),
  })
  .loose();

const sitePricingGroupRecordItem = z
  .object({
    siteId: z.string().describe('Site identifier'),
    pricingGroupId: z.string().describe('Pricing group identifier assigned to the site'),
  })
  .loose();

const addSitePricingGroupBody = z.object({
  pricingGroupId: ID_PARAMS.pricingGroupId.describe('Pricing group ID to assign to the site'),
});

const sitePricingGroupParams = z.object({
  id: ID_PARAMS.siteId.describe('Site ID'),
  pricingGroupId: ID_PARAMS.pricingGroupId.describe('Pricing group ID'),
});

// Free-form operating hours: null/empty/whitespace-only collapses to null so
// downstream renderers and the OCPI opening_times override don't have to
// distinguish "" from null.
const hoursOfOperationField = z
  .string()
  .max(500)
  .nullable()
  .optional()
  .transform((v) => {
    if (v == null) return v;
    const trimmed = v.trim();
    return trimmed === '' ? null : trimmed;
  });

// Roaming partners get the site's country as an ISO 3166-1 alpha-3 code
// (OCPI Location.country), so a site takes only a value that converts to one.
const COUNTRY_MESSAGE = 'Unknown country: use an ISO 3166-1 code or the English country name';
const emptyOrCountry = (value: string): boolean => value.trim() === '' || isKnownCountry(value);

// The site type, set on the site form until the site has a saved layout design.
const siteTypeField = z
  .enum(SITE_TYPES)
  .optional()
  .describe(
    'Site type: parking_lot, office_retail, curbside, depot or custom. A site without a saved layout design is drawn as this type around its stations, which are arranged again: on a depot the stations with an MCS connector into truck lanes and the others into bus bays, on the other types grouped AC and DC. Omitted keeps the type. Once the site has a saved layout design (layoutDesignType is not null) its layout sets the type: another type answers 400 VALIDATION_ERROR (field siteType)',
  );

// The parking lot's charger placement, set on the site form.
const chargerPlacementField = z
  .enum(CHARGER_PLACEMENTS)
  .optional()
  .describe(
    'Parking lot only: islands (chargers on the islands of rows back to back and at the lot edge rows) or lot_edge (chargers only along the lot edge: the first and the last row, the inner rows ordinary parking). 400 VALIDATION_ERROR for another site type, and for a change once the site has a saved layout design (field chargerPlacement). Omitted keeps it',
  );

const createSiteBody = z.object({
  name: z
    .string()
    .min(1)
    .max(255)
    .transform((s) => s.trim())
    .pipe(z.string().min(1, 'Name is required')),
  address: z.string().max(500).optional(),
  city: z.string().max(255).optional(),
  state: z.string().max(100).optional(),
  postalCode: z.string().max(20).optional(),
  country: z
    .string()
    .max(100)
    .refine(emptyOrCountry, { error: COUNTRY_MESSAGE })
    .optional()
    .describe('Country: ISO 3166-1 alpha-2 or alpha-3 code, or English name'),
  latitude: coordinateField('latitude')
    .optional()
    .transform((text) => (text === '' ? undefined : text)),
  longitude: coordinateField('longitude')
    .optional()
    .transform((text) => (text === '' ? undefined : text)),
  timezone: z
    .string()
    .max(100)
    .refine((zone) => currentTimezone(zone) != null, { error: 'Invalid IANA timezone' })
    .transform((zone) => currentTimezone(zone) ?? zone)
    .optional(),
  contactName: z.string().max(255).optional(),
  contactEmail: z.email().max(EMAIL_ADDRESS_MAX).optional(),
  contactPhone: z.string().max(50).optional(),
  contactIsPublic: z.boolean().optional(),
  hoursOfOperation: hoursOfOperationField,
  metadata: z.record(z.string(), z.unknown()).optional(),
  siteType: siteTypeField,
  chargerPlacement: chargerPlacementField,
});

// An optional site field that an update can clear: null or an empty string
// stores null, omitted keeps the stored value.
function clearable(field: z.ZodType<string, string>, description: string) {
  return field
    .nullable()
    .optional()
    .transform((v) => (v === '' ? null : v))
    .describe(`${description}. Null or an empty string clears it`);
}

const emptyOr = (check: (value: string) => boolean) => (value: string) =>
  value === '' || check(value);
const isEmail = (value: string): boolean => z.email().safeParse(value).success;

const updateSiteBody = z.object({
  name: z
    .string()
    .min(1)
    .max(255)
    .transform((s) => s.trim())
    .pipe(z.string().min(1, 'Name is required'))
    .optional(),
  address: clearable(z.string().max(500), 'Street address'),
  city: clearable(z.string().max(255), 'City name'),
  state: clearable(z.string().max(100), 'State, province, or region'),
  postalCode: clearable(z.string().max(20), 'Postal or ZIP code'),
  country: clearable(
    z.string().max(100).refine(emptyOrCountry, { error: COUNTRY_MESSAGE }),
    'Country: ISO 3166-1 alpha-2 or alpha-3 code, or English name',
  ),
  latitude: clearable(coordinateField('latitude'), 'Latitude in decimal degrees'),
  longitude: clearable(coordinateField('longitude'), 'Longitude in decimal degrees'),
  timezone: z
    .string()
    .max(100)
    .refine((zone) => currentTimezone(zone) != null, { error: 'Invalid IANA timezone' })
    .transform((zone) => currentTimezone(zone) ?? zone)
    .optional(),
  contactName: clearable(z.string().max(255), 'Site contact person name'),
  contactEmail: clearable(
    z.string().max(EMAIL_ADDRESS_MAX).refine(emptyOr(isEmail), { error: 'Invalid email' }),
    'Site contact email address',
  ),
  contactPhone: clearable(z.string().max(50), 'Site contact phone number'),
  contactIsPublic: z.boolean().optional(),
  hoursOfOperation: hoursOfOperationField,
  metadata: z.record(z.string(), z.unknown()).optional(),
  reservationsEnabled: z
    .boolean()
    .optional()
    .describe('Whether reservations are allowed at this site'),
  autochargeEnabled: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      'Autocharge (charge by plugging in) at this site. Null follows the autocharge.enabled setting',
    ),
  stationMessageLanguage: z
    .enum(STATION_MESSAGE_LANGUAGES)
    .nullable()
    .optional()
    .describe(
      'Display language of the station screens at this site. Null follows the stationMessage.language setting',
    ),
  aiMonthlyTokenBudget: z
    .number()
    .int()
    .min(0)
    .max(1_000_000_000_000)
    .nullable()
    .optional()
    .describe(
      'Monthly AI token budget of this site. Null follows the ai.budget.siteMonthlyTokens setting, 0 means no limit. Users with access to every site and settings.ai:write only (else 404 or 403 INSUFFICIENT_PERMISSIONS)',
    ),
  dataPlan: z
    .enum(DATA_PLANS)
    .nullable()
    .optional()
    .describe(
      "The site's data plan (wifi_or_wired or cellular), null for not set. Stations without their own plan and without a confirmed SIM run it; online ones get the settings at once",
    ),
  siteType: siteTypeField,
  chargerPlacement: chargerPlacementField,
});

/** Site fields only a user with access to every site may change (a restricted user gets 404). */
const ALL_SITE_FIELDS = ['aiMonthlyTokenBudget'] as const;

/** Site columns the OCPI location carries: a change pushes the location to partners. */
const OCPI_LOCATION_FIELDS = [
  'name',
  'address',
  'city',
  'state',
  'postalCode',
  'country',
  'latitude',
  'longitude',
  'timezone',
  'hoursOfOperation',
  'contactName',
  'contactIsPublic',
  'freeVendEnabled',
] as const;

/** Whether a site write changed what roaming partners see in its OCPI location. */
function ocpiLocationChanged(
  before: Partial<Record<(typeof OCPI_LOCATION_FIELDS)[number], unknown>>,
  after: Partial<Record<(typeof OCPI_LOCATION_FIELDS)[number], unknown>>,
): boolean {
  return OCPI_LOCATION_FIELDS.some((field) => before[field] !== after[field]);
}

/** The site name unique index answers a name taken by a concurrent write. */
function isSiteNameUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === PG_UNIQUE_VIOLATION;
}

const siteSelect = {
  id: sites.id,
  name: sites.name,
  address: sites.address,
  city: sites.city,
  state: sites.state,
  postalCode: sites.postalCode,
  country: sites.country,
  latitude: sites.latitude,
  longitude: sites.longitude,
  timezone: sites.timezone,
  contactName: sites.contactName,
  contactEmail: sites.contactEmail,
  contactPhone: sites.contactPhone,
  contactIsPublic: sites.contactIsPublic,
  hoursOfOperation: sites.hoursOfOperation,
  metadata: sites.metadata,
  createdAt: sites.createdAt,
  updatedAt: sites.updatedAt,
  stationCount: sql<number>`count(${chargingStations.id})::int`,
  loadManagementEnabled: sql<boolean>`coalesce(${siteLoadManagement.isEnabled}, false)`,
  reservationsEnabled: sites.reservationsEnabled,
  dataPlan: sites.dataPlan,
  siteType: sites.siteType,
  chargerPlacement: sites.chargerPlacement,
  autochargeEnabled: sites.autochargeEnabled,
  carbonRegionCode: sites.carbonRegionCode,
  freeVendEnabled: sites.freeVendEnabled,
  freeVendTemplateId21: sites.freeVendTemplateId21,
  freeVendTemplateId16: sites.freeVendTemplateId16,
  freeVendRestoreTemplateId21: sites.freeVendRestoreTemplateId21,
  freeVendRestoreTemplateId16: sites.freeVendRestoreTemplateId16,
  stationMessageLanguage: sites.stationMessageLanguage,
  aiInsightsEnabled: sites.aiInsightsEnabled,
  aiMonthlyTokenBudget: sites.aiMonthlyTokenBudget,
  aiInsightsSuppressed: sql<boolean>`${sql.raw(siteInsightsSuppressedSql('sites'))}`,
  aiInsightsSuppressedSources: sql<
    SiteInsightSuppressionSource[]
  >`${sql.raw(siteInsightSuppressionSourcesSql('sites'))}`,
  // The operator suppression, null once its end date passed.
  aiInsightsSuppressedAt:
    sql<Date | null>`CASE WHEN ${sql.raw(siteInsightsOperatorSuppressedSql('sites'))} THEN ${sites.aiInsightsSuppressedAt} END`.mapWith(
      sites.aiInsightsSuppressedAt,
    ),
  aiInsightsSuppressedUntil:
    sql<Date | null>`CASE WHEN ${sql.raw(siteInsightsOperatorSuppressedSql('sites'))} THEN ${sites.aiInsightsSuppressedUntil} END`.mapWith(
      sites.aiInsightsSuppressedUntil,
    ),
  aiInsightsSuppressedBy: sql<
    string | null
  >`CASE WHEN ${sql.raw(siteInsightsOperatorSuppressedSql('sites'))} THEN ${sites.aiInsightsSuppressedBy} END`,
  aiInsightsSuppressedByName: sql<
    string | null
  >`CASE WHEN ${sql.raw(siteInsightsOperatorSuppressedSql('sites'))} THEN (SELECT NULLIF(trim(concat_ws(' ', u.first_name, u.last_name)), '') FROM users u WHERE u.id = ${sites.aiInsightsSuppressedBy}) END`,
  aiInsightsSuppressedReason: sql<
    string | null
  >`CASE WHEN ${sql.raw(siteInsightsOperatorSuppressedSql('sites'))} THEN ${sites.aiInsightsSuppressedReason} END`,
  underMaintenance: sql<boolean>`EXISTS (
    SELECT 1
    FROM maintenance_events me
    WHERE me.site_id = ${sites.id}
      AND me.status = 'active'
  )`,
  maxPowerKw: sql<number | null>`${sql.raw(siteCapacityKwSql('sites.id'))}`,
  totalDrawKw: sql<number>`${sql.raw(siteLiveDrawKwSql('sites.id'))}`,
};

const siteItem = z
  .object({
    id: z.string().describe('Site identifier'),
    name: z.string().describe('Display name of the site'),
    address: z.string().nullable().describe('Street address'),
    city: z.string().nullable().describe('City name'),
    state: z.string().nullable().describe('State, province, or region'),
    postalCode: z.string().nullable().describe('Postal or ZIP code'),
    country: z.string().nullable().describe('Country name or ISO code'),
    latitude: z.string().nullable().describe('Latitude in decimal degrees as string for precision'),
    longitude: z
      .string()
      .nullable()
      .describe('Longitude in decimal degrees as string for precision'),
    timezone: z.string().nullable().describe('IANA timezone name (e.g. America/Los_Angeles)'),
    contactName: z.string().nullable().describe('Site contact person name'),
    contactEmail: z.string().nullable().describe('Site contact email address'),
    contactPhone: z.string().nullable().describe('Site contact phone number'),
    contactIsPublic: z
      .boolean()
      .describe('Whether contact information is visible to drivers in the portal'),
    hoursOfOperation: z.string().nullable().describe('Free-form description of operating hours'),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Arbitrary site metadata as JSON object'),
    createdAt: z.coerce.date().describe('Timestamp when the site was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the site was last updated'),
    stationCount: z
      .number()
      .describe(
        'Number of accepted charging stations at this site; stations that wait for approval or are blocked do not count',
      ),
    loadManagementEnabled: z.boolean().describe('Whether site-level load management is enabled'),
    underMaintenance: z
      .boolean()
      .describe('True when the site currently has an active maintenance event'),
    maxPowerKw: z
      .number()
      .nullable()
      .describe(
        'What the service transformers and top-level panels of the site can carry in kilowatts, less their safety margins; null without a panel, and without loadManagement:read',
      ),
    totalDrawKw: z.number().describe('Current total power draw across all stations in kilowatts'),
    stationMessageLanguage: z
      .string()
      .nullable()
      .describe(
        'Display language of the station screens at this site (en, de, es, zh, zh-TW). Null follows the stationMessage.language setting',
      ),
    aiInsightsEnabled: z
      .boolean()
      .describe(
        'Selected in the AI insights scope (true for every site while every site is analyzed); aiInsightsScope tells whether insights run',
      ),
    dataPlan: z
      .enum(DATA_PLANS)
      .nullable()
      .describe(
        "The site's data plan (wifi_or_wired or cellular), null for not set. Stations without their own plan and without a confirmed SIM run it",
      ),
    siteType: z
      .enum(SITE_TYPES)
      .describe(
        'Site type: parking_lot, office_retail, curbside, depot or custom. With a saved layout design the type the design has (custom for the eight types only a design has)',
      ),
    chargerPlacement: z
      .enum(CHARGER_PLACEMENTS)
      .describe('Parking lot: islands or lot_edge; islands on every other type'),
    aiMonthlyTokenBudget: z
      .number()
      .nullable()
      .describe(
        'Monthly AI token budget of this site. Null follows the ai.budget.siteMonthlyTokens setting, 0 means no limit',
      ),
    aiInsightsSuppressed: z
      .boolean()
      .describe(
        'True while no site-level AI insight is created for the site: an operator suppressed the site (until aiInsightsSuppressedUntil, or until resumed), or an active maintenance event covers all of it. While an operator suppression holds, every station of the site is suppressed too',
      ),
    aiInsightsSuppressedSources: z
      .array(z.enum(SITE_INSIGHT_SUPPRESSION_SOURCES))
      .describe(
        'What suppresses the AI insights of the site now: site (the operator suppression, fields below), maintenance (an active maintenance event of the whole site). Empty when in scope',
      ),
    aiInsightsSuppressedAt: z.coerce
      .date()
      .nullable()
      .describe(
        'When an operator suppressed the AI insights of the site, null when not suppressed',
      ),
    aiInsightsSuppressedUntil: z.coerce
      .date()
      .nullable()
      .describe('End of the operator suppression, null for until resumed'),
    aiInsightsSuppressedBy: z.string().nullable().describe('User who suppressed them'),
    aiInsightsSuppressedByName: z.string().nullable().describe('Name of that user'),
    aiInsightsSuppressedReason: z.string().nullable().describe('Reason given for the suppression'),
    aiInsightsScope: z
      .object({
        enabled: z
          .boolean()
          .describe('AI insights are produced for the site now: AI Insights on and in the scope'),
        reason: z
          .enum(AI_INSIGHT_SCOPE_REASONS)
          .describe(
            'all_sites or selected: in scope; feature_off: AI Insights (system-initiated AI) are off; site_not_selected: only selected sites are analyzed and this one is not',
          ),
      })
      .optional()
      .describe(
        'Whether AI insights run for the site and why (Settings > AI > Automatic Insights). Site detail only',
      ),
  })
  .loose();

// The power equipment rows the layout labels (GET /v1/sites/{id} only): the
// layout settings hold positions by id, the names and ratings live here.
const layoutPowerEquipmentSchema = z
  .object({
    transformers: z
      .array(
        z
          .object({
            id: z
              .string()
              .describe('Transformer id (transformers.id), as in layoutSettings.transformers'),
            kind: z
              .enum(TRANSFORMER_KINDS)
              .describe(
                'service (the utility transformer of a service, drawn on the layout) or step_down (fed from a panel)',
              ),
            name: z.string().describe('Name shown on the layout'),
            ratedKva: z.number().nullable().describe('Rated power in kVA, null when unrated'),
            maxContinuousKw: z
              .number()
              .nullable()
              .describe(
                'Continuous capacity in kW (kVA, power factor and loading limit), null when unrated',
              ),
            stationIds: z
              .array(z.string())
              .optional()
              .describe(
                'Stations the transformer feeds through the load management tree (its panels, sub-panels, circuits and step-down transformers); a transformer without a layout position stands next to them. Absent when it feeds none',
              ),
          })
          .loose(),
      )
      .describe('Transformers of the site, in their sort order'),
    energyAssets: z
      .array(
        z
          .object({
            id: z
              .string()
              .describe(
                'Energy asset id (site_energy_assets.id), as in layoutSettings.energyAssets',
              ),
            type: z.enum(ENERGY_ASSET_TYPES).describe('battery or solar'),
            name: z.string().describe('Name shown on the layout'),
            capacityKwh: z.number().nullable().describe('Battery: usable capacity in kWh'),
            peakKwp: z.number().nullable().describe('Solar: DC peak power in kWp'),
          })
          .loose(),
      )
      .describe('Batteries and solar of the site, in creation order'),
  })
  .loose()
  .describe(
    "The site's transformers and energy assets as the layout labels them (names, kinds, ratings and capacities). The layout settings place them by id; one without a stored position stands at the default place of its kind, and a stored position whose equipment is gone is ignored. Changed through the Load Management routes (GET /v1/sites/{siteId}/transformers, GET /v1/sites/{siteId}/energy-assets)",
  );

/** The layout settings without the places of the site's transformers and energy assets. */
function withoutEquipmentPlaces(settings: SiteLayoutSettings | null): SiteLayoutSettings | null {
  if (settings == null) return null;
  const shown = { ...settings, transformers: [] };
  delete shown.energyAssets;
  return shown;
}

const siteDetailItem = siteItem
  .extend({
    hasStations: z
      .boolean()
      .describe(
        'Whether any station is at the site, also one that waits for approval or is blocked and so is not in stationCount. A site with a station cannot be deleted',
      ),
    powerEquipment: layoutPowerEquipmentSchema
      .optional()
      .describe(
        "The site's transformers, batteries and solar arrays with their names and ratings. Present only with loadManagement:read",
      ),
    layoutSettings: siteLayoutSettingsSchema
      .nullable()
      .describe(
        "What the layout of the site is drawn from (read only): the size of the lot, yard or street and the places of the site's transformers and energy assets by id (none without loadManagement:read). Null for a parking lot of 2 rows of 10 spots grown to hold the stations, with the equipment at its default places. Worked out from the site type and the stations; for a site with a saved layout design as it was when the design was made",
      ),
    layoutDesignType: z
      .enum(DESIGNER_SITE_TYPES)
      .nullable()
      .describe(
        'The site type of the saved layout design (blank, parking_lot, office_retail, curbside, depot, custom or one of the eight types only a design has), null when the site has none. With a saved design the type changes with the design (PUT /v1/sites/{id}/layout-design), not with PATCH /v1/sites/{id}',
      ),
    platformFeePercent: z
      .number()
      .optional()
      .describe(
        'The platform fee percent of charges at the site (the site value, else the company default; read only). Present only with payments:read',
      ),
  })
  .loose();

const siteBase = z
  .object({
    id: z.string().describe('Site identifier'),
    name: z.string().describe('Display name of the site'),
    address: z.string().nullable().describe('Street address'),
    city: z.string().nullable().describe('City name'),
    state: z.string().nullable().describe('State, province, or region'),
    postalCode: z.string().nullable().describe('Postal or ZIP code'),
    country: z.string().nullable().describe('Country name or ISO code'),
    latitude: z.string().nullable().describe('Latitude in decimal degrees as string for precision'),
    longitude: z
      .string()
      .nullable()
      .describe('Longitude in decimal degrees as string for precision'),
    timezone: z.string().nullable().describe('IANA timezone name (e.g. America/Los_Angeles)'),
    hoursOfOperation: z.string().nullable().describe('Free-form description of operating hours'),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Arbitrary site metadata as JSON object'),
    dataPlan: z
      .enum(DATA_PLANS)
      .nullable()
      .describe("The site's data plan (wifi_or_wired or cellular), null for not set"),
    carbonRegionCode: z
      .string()
      .nullable()
      .describe(
        'Region whose grid carbon intensity counts for the CO2 of the site, null when none is assigned (set with PUT /v1/sites/{id}/carbon-region)',
      ),
    autochargeEnabled: z
      .boolean()
      .nullable()
      .describe(
        'Autocharge (charge by plugging in) at this site. Null follows the autocharge.enabled setting',
      ),
    stationMessageLanguage: z
      .string()
      .nullable()
      .describe(
        'Display language of the station screens at this site (en, de, es, zh, zh-TW). Null follows the stationMessage.language setting',
      ),
    aiInsightsEnabled: z
      .boolean()
      .describe(
        'Selected in the AI insights scope (true for every site while every site is analyzed); aiInsightsScope tells whether insights run',
      ),
    aiMonthlyTokenBudget: z
      .number()
      .nullable()
      .describe(
        'Monthly AI token budget of this site. Null follows the ai.budget.siteMonthlyTokens setting, 0 means no limit',
      ),
    createdAt: z.coerce.date().describe('Timestamp when the site was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the site was last updated'),
  })
  .loose();

const importResultResponse = z
  .object({
    sitesCreated: z.number().describe('Number of new sites created from the import'),
    sitesUpdated: z.number().describe('Number of existing sites updated by the import'),
    stationsCreated: z.number().describe('Number of new charging stations created'),
    stationsUpdated: z.number().describe('Number of existing charging stations updated'),
    evsesCreated: z.number().describe('Number of new EVSEs created'),
    evsesUpdated: z.number().describe('Number of existing EVSEs updated'),
    connectorsCreated: z.number().describe('Number of new connectors created'),
    connectorsUpdated: z.number().describe('Number of existing connectors updated'),
    errors: z
      .array(z.string())
      .describe('What was not imported, in English, one line per row or record'),
    problems: z
      .array(
        z
          .object({
            row: z
              .number()
              .int()
              .nullable()
              .describe('Row of the file, 1 for the first one after the header'),
            reason: z.enum(SITE_IMPORT_REASONS).describe('Why it was not imported'),
            column: z.string().optional().describe('The column it is about'),
            value: z.string().optional().describe('The value of the file or the record'),
            limit: z.number().optional().describe('The limit the value breaks'),
          })
          .loose(),
      )
      .describe('The same as errors, in parts, to show them in any language'),
  })
  .loose();

const siteMetricsResponse = z
  .object({
    uptimePercent: z
      .number()
      .nullable()
      .describe(
        'Average port uptime percentage over the reporting period (0-100), null when no port has a recorded status',
      ),
    portCount: z.number().describe('Total number of charging ports at the site'),
    utilizationPercent: z
      .number()
      .describe('Percentage of total port-hours occupied by sessions over the reporting period'),
    totalSessions: z.number().describe('Total number of charging sessions in the reporting period'),
    completedSessions: z.number().describe('Number of sessions that completed successfully'),
    faultedSessions: z.number().describe('Number of sessions that ended in a fault state'),
    endedSessions: z
      .number()
      .describe(
        'Number of sessions that ended, the base of the success rate; the others still run',
      ),
    sessionSuccessPercent: z
      .number()
      .describe('Percentage of sessions that completed successfully (0-100)'),
    totalEnergyWh: z.number().describe('Total energy delivered in watt-hours'),
    avgSessionDurationMinutes: z
      .number()
      .describe('Average session duration in minutes for completed sessions'),
    disconnectCount: z
      .number()
      .describe('Number of station disconnect events in the reporting period'),
    avgDowntimeMinutes: z.number().describe('Average duration of disconnect outages in minutes'),
    maxDowntimeMinutes: z.number().describe('Longest single disconnect outage duration in minutes'),
    totalRevenueCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe(
        'Total revenue in the period in cents, tax included. Revenue is the final cost of ended sessions plus reservation fees charged, minus refunds, in the company currency; active sessions are not counted',
      ),
    avgRevenueCentsPerSession: z
      .number()
      .nullable()
      .describe('Average revenue per ended session billed in the company currency, in cents'),
    totalTransactions: z
      .number()
      .describe('Number of revenue items: ended billed sessions plus reservation fee charges'),
    totalElectricityCostCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe('Total wholesale electricity cost in cents over the reporting period'),
    totalNetRevenueCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe(
        'Total revenue excluding tax in cents. Each amount is split at its own tax rate (a session at its tariff tax rate, a reservation fee at the rate it was taxed at).',
      ),
    totalTaxCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe('Tax collected in cents (total revenue minus total net revenue)'),
    totalProfitCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'Total profit in cents (revenue excluding tax minus electricity cost); may be negative. Sessions without an electricity cost (costMissingSessionCount) are left out.',
      ),
    costMissingSessionCount: z
      .number()
      .int()
      .min(0)
      .describe(
        'Ended billed sessions in the period that delivered energy but have no electricity cost (no matching site rate period, or no site). Left out of profit.',
      ),
    costMissingRevenueCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe('Revenue of those sessions in cents, tax included. Left out of profit.'),
    uncollectedSessionCount: z
      .number()
      .int()
      .min(0)
      .describe(
        'Ended sessions of the period with a cost that nobody can be billed for: no driver, no fleet account, no guest payment and no payment. Not part of revenue, tax or profit. GET /v1/sessions?status=uncollected lists them.',
      ),
    billedOnAccountCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe(
        'Final cost of account sessions of the period whose fleet invoice is not paid yet, tax included. Not part of revenue or profit until it is paid. Null without payments:read',
      ),
    billedOnAccountCount: z
      .number()
      .int()
      .min(0)
      .describe('Account sessions of the period whose fleet invoice is not paid yet'),
    billedOnAccountElectricityCostCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'The electricity cost of those account sessions, not in totalElectricityCostCents. Profit leaves it out until the invoice is paid. Null without payments:read',
      ),
    uncollectedCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe('Cost of those sessions in cents, tax included. Not part of revenue.'),
    periodMonths: z.number().describe('Number of months covered by this metrics report'),
    currency: z
      .string()
      .length(3)
      .describe(
        'Company currency (ISO 4217) of the revenue, cost, and profit amounts. Those amounts sum only sessions billed in this currency.',
      ),
  })
  .loose();

const siteStationItem = z
  .object({
    id: z.string().describe('Internal station identifier (UUID)'),
    stationId: z.string().describe('OCPP station identifier used by the charging station'),
    siteId: z.string().nullable().describe('Identifier of the site this station belongs to'),
    vendorId: z.string().nullable().describe('Vendor (manufacturer) identifier, if known'),
    vendorName: z
      .string()
      .nullable()
      .describe('Vendor display name (from the vendors table), null when the vendor is unknown'),
    model: z.string().nullable().describe('Hardware model name reported by the station'),
    serialNumber: z.string().nullable().describe('Hardware serial number reported by the station'),
    availability: z
      .string()
      .describe('Station-level availability state (available, unavailable, faulted)'),
    securityProfile: z
      .number()
      .describe('OCPP security profile level (0=none, 1=basic auth, 2=basic auth + TLS, 3=mTLS)'),
    ocppProtocol: z
      .string()
      .nullable()
      .describe('OCPP protocol the station speaks (ocpp1.6 or ocpp2.1), null before it connects'),
    lastHeartbeat: z.coerce
      .date()
      .nullable()
      .describe('Timestamp of the most recent heartbeat received from the station'),
    isOnline: z.boolean().describe('Whether the station is currently connected to the CSMS'),
    createdAt: z.coerce.date().describe('Timestamp when the station was registered'),
    updatedAt: z.coerce.date().describe('Timestamp when the station record was last updated'),
    status: z
      .string()
      .describe(
        'Station status: a disable, firmware, or station-reported state first, else the connector summary (charging, ev_connected, reserved, faulted, available, unavailable, unknown)',
      ),
    onboardingStatus: z
      .enum(['pending', 'accepted', 'blocked'])
      .describe('Onboarding status: a blocked or pending station cannot charge'),
    statusReason: z
      .string()
      .nullable()
      .describe(
        'Why the station is not available (operator_disabled, security_disabled, firmware_failed, station_faulted, connector_faulted, firmware_installing, station_unavailable), null when it is',
      ),
    connectorCount: z.number().describe('Number of connectors installed on this station'),
    connectorTypes: z
      .array(z.string())
      .nullable()
      .describe('Distinct connector types present on this station (e.g. CCS2, CHAdeMO, Type2)'),
    underMaintenance: z
      .boolean()
      .describe('Whether an active maintenance event currently covers this station'),
    // All but siteFreeVendEnabled only with stations:read.
    ...z.object(stationListShape).partial().shape,
  })
  .loose();

const energyHistoryItem = z
  .object({
    date: z.string().describe('Calendar date in YYYY-MM-DD format (in site timezone)'),
    energyWh: z.number().describe('Total energy delivered on this date in watt-hours'),
  })
  .loose();

const revenueHistoryItem = z
  .object({
    date: z.string().describe('Calendar date in YYYY-MM-DD format (in site timezone)'),
    revenueCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe(
        'Revenue on this date in cents, tax included: final costs of sessions started that day plus reservation fees charged that day, minus refunds, in the company currency. Active sessions are not counted',
      ),
    sessionCount: z
      .number()
      .describe(
        'Number of ended sessions billed in the company currency that started on this date',
      ),
  })
  .loose();

const meterValueGroup = z
  .object({
    measurand: z
      .string()
      .describe('OCPP measurand name (e.g. Energy.Active.Import.Register, Power.Active.Import)'),
    unit: z.string().nullable().describe('Unit of measure for the values (e.g. Wh, kW, V, A)'),
    values: z
      .array(
        z
          .object({
            timestamp: z.coerce.date().describe('Timestamp when this meter sample was taken'),
            value: z.string().describe('Meter reading value as a string for numeric precision'),
          })
          .loose(),
      )
      .describe('Chronologically ordered list of meter readings for this measurand'),
  })
  .loose();

const siteSessionItem = z
  .object({
    id: z.string().describe('Session identifier'),
    stationId: z.string().describe('Internal station identifier (UUID)'),
    stationName: z.string().nullable().describe('OCPP station identifier of the charging station'),
    siteName: z.string().nullable().describe('Display name of the site'),
    siteTimezone: z
      .string()
      .nullable()
      .optional()
      .describe('IANA time zone of the site; the times of this row are shown in it'),
    ...sessionChargingPointShape,
    ...sessionListStateShape,
    driverId: z.string().nullable().describe('Identifier of the driver, if known'),
    driverName: z.string().nullable().describe('Full name of the driver (first + last)'),
    transactionId: z
      .string()
      .nullable()
      .describe('OCPP transaction identifier reported by the station'),
    status: z.string().describe('Session status (active, completed, faulted, failed, idling)'),
    energyDeliveredWh: z.coerce
      .number()
      .nullable()
      .describe('Total energy delivered during the session in watt-hours'),
    currentCostCents: z
      .number()
      .nullable()
      .describe('Current accrued cost in cents while the session is active'),
    finalCostCents: z
      .number()
      .nullable()
      .describe('Final billed cost in cents after the session ended'),
    currency: z.string().length(3).describe('ISO 4217 currency the session is billed in'),
    startedAt: z.coerce.date().describe('Timestamp when the charging session started'),
    endedAt: z.coerce
      .date()
      .nullable()
      .describe('Timestamp when the session ended, or null if still active'),
    freeVend: z
      .boolean()
      .describe('Whether the session was a free-vend session (no driver authorization or payment)'),
    isGuestSession: z
      .boolean()
      .describe('Whether this session was started by an unauthenticated guest with a card payment'),
    ...sessionVehicleShape,
    ...sessionBillingShape,
  })
  .loose();

const layoutConnector = z
  .object({
    connectorId: z.number().describe('OCPP connector ID within the EVSE'),
    retired: z
      .boolean()
      .describe(
        'Whether the connector is retired (out of service). The layout counts only in-service connectors of in-service EVSEs for a charger kind and its ports, as the placement does',
      ),
    connectorType: z
      .string()
      .nullable()
      .describe('Connector type (e.g. CCS2, CHAdeMO, Type2, Type1, NACS)'),
    maxPowerKw: z.number().nullable().describe('Maximum power rating in kilowatts'),
    status: z.string().describe('Current connector status'),
    isPluggedIn: z
      .boolean()
      .describe(
        'Whether a vehicle is plugged in: an active session, a status that reports a cable, or a fault or outage after one',
      ),
    energyDeliveredWh: z
      .number()
      .nullable()
      .describe('Energy delivered during the active session in watt-hours, or null if idle'),
  })
  .loose();

const layoutUnit = z
  .object({
    id: z.string().describe('Unit id (unt_)'),
    name: z.string().describe('Unit name, as the operator set it'),
    evseIds: z.array(z.number()).describe('OCPP EVSE IDs of the unit, ascending'),
  })
  .loose();

const layoutSessionDriver = z
  .object({
    id: z.string().describe('Driver id'),
    name: z
      .string()
      .nullable()
      .describe('First and last name of the driver, null when both are blank'),
    avatar: avatarItem,
  })
  .loose();

const layoutSessionVehicle = z
  .object({
    color: z
      .enum(VEHICLE_COLORS)
      .nullable()
      .describe('Color group of the vehicle, null when not set'),
    bodyType: z
      .enum(VEHICLE_BODY_TYPES)
      .nullable()
      .describe('Body type of the vehicle, null when not set'),
  })
  .loose();

const layoutEvseSession = z
  .object({
    id: z.string().describe('Charging session id'),
    startedAt: z
      .string()
      .describe(
        'When the session started (ISO 8601; the creation time when the station sent none)',
      ),
    energyDeliveredWh: z.number().describe('Energy delivered so far in watt-hours'),
    currentCostCents: z
      .number()
      .nullable()
      .describe('Running cost in cents of the session currency, null when not priced yet'),
    currency: z.string().describe('ISO 4217 currency of the session cost'),
    driver: layoutSessionDriver
      .nullable()
      .describe(
        'The driver of the session, null without drivers:read, for a session without a driver, or for an erased driver',
      ),
    vehicle: layoutSessionVehicle
      .nullable()
      .describe(
        "The car the layout draws at this EVSE: the session's vehicle, else the driver's only vehicle, else the driver's most recently used vehicle; null when none",
      ),
  })
  .loose();

const layoutEvse = z
  .object({
    evseId: z.number().describe('OCPP EVSE ID within the station'),
    unitId: z
      .string()
      .nullable()
      .describe('The unit (unt_) the EVSE belongs to, null when it belongs to none'),
    retired: z
      .boolean()
      .describe(
        'Whether the EVSE is retired (out of service). A station with units draws only in-service EVSEs with a connector, as the placement counts them',
      ),
    session: layoutEvseSession
      .nullable()
      .describe(
        "The newest active session of this EVSE (start, energy, cost, car and driver): the layout parks its car at this EVSE's stall. Null when no session is active on the EVSE, when the station has not named the session's EVSE, or without sessions:read",
      ),
    connectors: z.array(layoutConnector).describe('Connectors belonging to this EVSE'),
  })
  .loose();

const layoutSession = z
  .object({
    id: z.string().describe('Charging session id'),
    startedAt: z
      .string()
      .describe(
        'When the session started (ISO 8601; the creation time when the station sent none)',
      ),
    energyDeliveredWh: z.number().describe('Energy delivered so far in watt-hours'),
    currentCostCents: z
      .number()
      .nullable()
      .describe('Running cost in cents of the session currency, null when not priced yet'),
    currency: z.string().describe('ISO 4217 currency of the session cost'),
    evseId: z
      .number()
      .nullable()
      .describe('The OCPP EVSE id the session runs on, null when the station has not named it'),
    driver: layoutSessionDriver
      .nullable()
      .describe(
        'The driver of the session, null without drivers:read, for a session without a driver, or for an erased driver',
      ),
    vehicle: layoutSessionVehicle
      .nullable()
      .describe(
        "The car the layout draws: the session's vehicle, else the driver's only vehicle, else the driver's most recently used vehicle; null when none (the layout draws a grey sedan). Color and body type only, shown without drivers:read",
      ),
    departure: z
      .object({
        id: z.string().describe('Departure id (vdp_)'),
        departureAt: z
          .string()
          .nullable()
          .describe(
            'When the vehicle must be ready (ISO 8601); null for an ad hoc request of a bus depot system, which charges from arrival',
          ),
        timezone: z.string().describe('IANA time zone of the depot, for showing the time'),
        readiness: z
          .enum(DEPARTURE_READINESS_STATES)
          .nullable()
          .describe('What the depot plan predicts; null while the plan does not run'),
        reason: z
          .enum(DEPARTURE_READINESS_REASONS)
          .nullable()
          .describe('Why the plan expects it short or late; null while the plan does not run'),
        targetKwh: z
          .number()
          .nullable()
          .describe('Energy target in kWh, null for a state of charge target'),
        targetSocPercent: z
          .number()
          .int()
          .nullable()
          .describe('State of charge target in percent, null for an energy target'),
        deliveredKwh: z.number().nullable().describe('Energy delivered for it so far, kWh'),
        shortfallKwh: z
          .number()
          .nullable()
          .describe('Energy the plan expects to miss, kWh; null while the plan does not run'),
        predictedReadyAt: z
          .string()
          .nullable()
          .describe('When the plan expects it ready (ISO 8601); null while the plan does not run'),
      })
      .loose()
      .nullable()
      .optional()
      .describe(
        'The scheduled departure of this site the session charges for (route-aware charging): present only with fleets:read while the Fleet feature is on, null when the session charges for none. No vehicle or driver id',
      ),
  })
  .loose();

const layoutTimeWindow = z
  .object({
    startsAt: z
      .string()
      .nullable()
      .describe('When it started, ISO 8601 (null: a reservation that holds from its creation)'),
    endsAt: z.string().describe('When it ends, ISO 8601'),
  })
  .loose();

const layoutStation = z
  .object({
    id: z.string().describe('Internal station identifier (UUID)'),
    stationId: z.string().describe('OCPP station identifier'),
    model: z.string().nullable().describe('Hardware model name'),
    status: z
      .string()
      .nullable()
      .describe(
        'Station status: a disable, firmware, or station-reported state first, else the connector summary (charging, ev_connected, reserved, faulted, available, unavailable, unknown)',
      ),
    statusReason: z
      .string()
      .nullable()
      .describe(
        'Why the station is not available (operator_disabled, security_disabled, firmware_failed, station_faulted, connector_faulted, firmware_installing, station_unavailable), null when it is',
      ),
    isOnline: z.boolean().describe('Whether the station is currently connected to the CSMS'),
    securityProfile: z.number().describe('OCPP security profile level (0-3)'),
    positionX: z
      .number()
      .describe(
        'X coordinate on the site layout canvas in px. For a station with no saved position (placed false), the first free grid slot that overlaps no other station',
      ),
    positionY: z
      .number()
      .describe(
        'Y coordinate on the site layout canvas in px. For a station with no saved position (placed false), the first free grid slot that overlaps no other station',
      ),
    placed: z
      .boolean()
      .describe(
        'True when the position is saved for this site; false when it is a free slot the server picked, saved by the next layout save. On a custom site, false also while the free position is one the server picked',
      ),
    freePosition: freePlacementSchema
      .nullable()
      .describe(
        'Custom site: where the station stands (meters and turn), the saved one or, with placed false, one the server picked right of the others (saved by the next layout save). Null on the other site types',
      ),
    chargingKind: z
      .enum(['ac', 'dc'])
      .describe(
        'ac or dc from the connectors of in-service EVSEs: dc when any connector is CCS1, CCS2 or CHAdeMO, or GBT, Tesla or NACS above 22 kW',
      ),
    cellular: z
      .boolean()
      .describe(
        "True when the station's effective data plan is cellular or it has a confirmed SIM attachment",
      ),
    connectionType: z
      .enum(['cellular', 'wifi', 'wired', 'wifi_or_wired'])
      .nullable()
      .describe(
        "How the station connects, from what the CSMS knows: cellular when the station's effective data plan is cellular or it has a confirmed SIM attachment, else wifi or wired from the active network interface an OCPP 2.0.1 or 2.1 station reported (NetworkConfiguration.OcppInterface of the slot in use: Wireless0 to Wireless3 as wifi, Wired0 to Wired3 as wired; read only with stations:read), else wifi_or_wired (the effective data plan, which does not tell the two apart). Null only when the plan could not be read",
      ),
    ocppVersion: z
      .enum(['1.6', '2.0.1', '2.1'])
      .nullable()
      .describe(
        "The station's OCPP version from its stored protocol (ocpp1.6, ocpp2.0.1, ocpp2.1), null when not known or when the request lacks stations:read",
      ),
    networkType: z
      .string()
      .nullable()
      .describe(
        "The radio access technology of a cellular station as its SIM provider reported it for the newest session of the station's confirmed SIM attachment (for example LTE or LTE-M), shown as reported. Null when not reported, for a station that is not cellular, while the SIM features are off, or when the request lacks stations:read",
      ),
    signal: z
      .object({
        bars: z
          .number()
          .int()
          .min(0)
          .max(4)
          .describe(
            'Signal bars from the RSSI: 4 above -70 dBm, 3 from -70 to -85, 2 from -86 to -100, 1 from -101 to -109, 0 at -110 dBm or below',
          ),
        dbm: z
          .number()
          .describe('The signal in dBm as the station reported it (ASU converted to dBm)'),
      })
      .loose()
      .nullable()
      .describe(
        'The cellular signal the station last reported (OCPP 2.0.1 and 2.1 DataLink SignalStrength, stored by a station signal read or a device model report). Null when not known, for a station that is not cellular, while station signal reads are off, or when the request lacks stations:read',
      ),
    inMaintenance: z
      .boolean()
      .describe('Whether an active maintenance event currently covers this station'),
    isSimulator: z
      .boolean()
      .describe(
        'Whether the station is a simulator station (the layout popup offers simulator actions)',
      ),
    displayMessage: z
      .string()
      .nullable()
      .describe(
        'Text of the newest display message the station accepted that is active now (started, not ended), if any',
      ),
    screenMessage: z
      .object({
        text: z
          .string()
          .describe(
            "What the charger screen shows, rendered in the requesting user's language (line breaks as \\n; a display message as the station holds it)",
          ),
        source: z
          .enum(SCREEN_MESSAGE_SOURCES)
          .describe(
            "Where the text comes from: display_message (the station's active display message), station_message_template (the station message template of its current state, while station messages are on and the station's OCPP version receives that state), default_welcome (a welcome with the company name)",
          ),
      })
      .loose()
      .nullable()
      .describe(
        'What the charger screen shows now. Set for every station of the reply; null only if it could not be decided',
      ),
    priceDisplay: z
      .object({
        currency: z.string().describe('ISO 4217 code of the company currency'),
        pricePerKwh: z
          .number()
          .nullable()
          .describe(
            'Ad hoc price per kWh in major units, with or without tax as the company price display setting shows prices; null when the tariff has no energy price',
          ),
        pricePerMinute: z
          .number()
          .nullable()
          .describe(
            'Ad hoc price per charging minute in major units, as pricePerKwh; null when the tariff has no time price',
          ),
      })
      .nullable()
      .describe(
        "The prices the station's price display shows (AFIR Art. 5(4), on DC chargers of German and other EU sites): its walk-up tariff, the DC tariff when its AC and DC prices differ. Set for DC stations only; null for AC stations or when no tariff applies. Public prices, as the screen text: sites:read is enough",
      ),
    evses: z.array(layoutEvse).describe('EVSEs installed on this station'),
    units: z
      .array(layoutUnit)
      .describe(
        'The units of the station (physical charger boxes under one OCPP station) in their order, each drawn as its own charger; empty for a station without units, which is drawn as one charger',
      ),
    session: layoutSession
      .nullable()
      .describe(
        'The newest active charging session of the station, null when none is active or the request lacks sessions:read',
      ),
    reservation: layoutTimeWindow
      .nullable()
      .describe(
        'The reservation holding the station now (active or in use, or scheduled with its start passed; the earliest ending one). Null when none holds it or the request lacks reservations:read',
      ),
    maintenanceWindow: layoutTimeWindow
      .nullable()
      .describe(
        'The active maintenance event covering the station now (the earliest ending one), null when none does',
      ),
  })
  .loose();

const replayQuery = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .describe(
      `Calendar day (YYYY-MM-DD) in the site timezone: today or up to ${String(REPLAY_MAX_DAYS_BACK)} days back`,
    ),
});

const replayConnector = z
  .object({
    evseId: z.number().describe('OCPP EVSE ID within the station'),
    connectorId: z
      .number()
      .nullable()
      .describe(
        'OCPP connector ID within the EVSE, null for a status the station sent for the whole EVSE',
      ),
    initialStatus: z
      .string()
      .nullable()
      .describe(
        'Connector status at the start of the day (the last status before it), null when none was ever recorded',
      ),
    changes: z
      .array(
        z
          .object({
            at: z.string().describe('When the status changed (ISO 8601)'),
            status: z.string().describe('New connector status'),
          })
          .loose(),
      )
      .describe(
        `Status changes during the day, in time order (at most ${String(REPLAY_MAX_CHANGES)})`,
      ),
  })
  .loose();

const replayStation = z
  .object({
    id: z.string().describe('Internal station identifier, the id of GET /v1/sites/{id}/layout'),
    initialOnline: z
      .boolean()
      .describe(
        'Whether the station was connected at the start of the day: the last connected or disconnected event before it; none: the opposite of the first change of the day, else the current state',
      ),
    onlineChanges: z
      .array(
        z
          .object({
            at: z.string().describe('When the station connected or disconnected (ISO 8601)'),
            online: z.boolean().describe('True for a connect, false for a disconnect'),
          })
          .loose(),
      )
      .describe(
        `Connection changes during the day from the connection log (events connected and disconnected; repeats dropped; at most ${String(REPLAY_MAX_CHANGES)})`,
      ),
    connectors: z
      .array(replayConnector)
      .describe('Connector status timeline per EVSE and connector'),
    sessions: z
      .array(
        z
          .object({
            startedAt: z.string().describe('When the session started (ISO 8601)'),
            endedAt: z.string().nullable().describe('When the session ended, null while active'),
            energyWh: z.number().describe('Energy delivered by the session in watt-hours'),
            evseId: z
              .number()
              .nullable()
              .describe('OCPP EVSE ID the session ran on, null when not known'),
            id: z.string().nullable().describe('Charging session id, null without sessions:read'),
            currency: z
              .string()
              .nullable()
              .describe('ISO 4217 currency of the session, null without sessions:read'),
            vehicle: layoutSessionVehicle
              .nullable()
              .describe(
                "The car the layout draws, as on GET /v1/sites/{id}/layout: the session's vehicle, else the driver's only vehicle, else the driver's most recently used one; null without sessions:read or when none",
              ),
            driver: layoutSessionDriver
              .nullable()
              .describe(
                'The driver of the session (name and avatar, as on GET /v1/sites/{id}/layout), null without sessions:read and drivers:read, for a session without a driver, or for an erased driver',
              ),
          })
          .loose(),
      )
      .describe(
        `Charging sessions of the station at this site (the session's own site) that overlap the day, by start (at most ${String(REPLAY_MAX_CHANGES)})`,
      ),
    power: z
      .array(
        z
          .object({
            at: z.string().describe('Start of the 5-minute bucket (ISO 8601)'),
            kw: z
              .number()
              .describe(
                'Average Power.Active.Import in kW over the bucket, summed over the EVSEs (a station-level reading counts when no EVSE reported)',
              ),
          })
          .loose(),
      )
      .describe('Power draw in 5-minute buckets that have readings, in time order'),
  })
  .loose();

const replayResponse = z
  .object({
    date: z.string().describe('The day replayed (YYYY-MM-DD)'),
    timezone: z
      .string()
      .describe(
        'IANA timezone the day is read in: the site timezone (UTC when the stored one is not a valid IANA name)',
      ),
    from: z.string().describe('Start of the day (ISO 8601)'),
    to: z.string().describe('End of the day: the start of the next day, exclusive (ISO 8601)'),
    stations: z
      .array(replayStation)
      .describe(
        `Operator stations of the site, oldest first (at most ${String(REPLAY_MAX_STATIONS)})`,
      ),
  })
  .loose();

const sitesListQuery = paginationQuery.extend({
  ids: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}(,[A-Za-z0-9_-]{1,64}){0,99}$/)
    .optional()
    .describe(
      "Comma-separated site IDs, at most 100: lists only these sites, still within the caller's sites (an ID outside them is left out)",
    ),
  city: z.string().optional().describe('Filter by city'),
  state: z.string().optional().describe('Filter by state'),
  loadManagement: z.enum(['true', 'false']).optional().describe('Filter by load management status'),
  aiInsights: z
    .enum(['in_scope', 'suppressed'])
    .optional()
    .describe(
      'Filter by AI insight scope: suppressed (by an operator, or by an active maintenance event of the whole site) or in_scope',
    ),
  ...siteListSort.query,
});

const locationOption = z
  .object({
    city: z.string().describe('City name'),
    state: z.string().describe('State, province, or region'),
  })
  .loose();
const filterOptionsResponse = z
  .object({
    locations: z
      .array(locationOption)
      .describe('Distinct city and state combinations across the user-accessible sites'),
  })
  .loose();

/** The name is taken. `field`: the form shows it at the name until the name changes. */
const DUPLICATE_SITE_NAME = {
  error: 'A site with this name already exists',
  code: 'DUPLICATE_SITE_NAME',
  field: 'name',
} as const;
const duplicateSiteName = errorWith(
  'A site with this name already exists',
  [ERROR_CODES.DUPLICATE_SITE_NAME],
  { field: z.string().optional().describe('The input to fix') },
);

export function siteRoutes(app: FastifyInstance): void {
  app.get(
    '/sites',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'List all sites',
        operationId: 'listSites',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(sitesListQuery),
        response: { 200: paginatedResponse(siteItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof sitesListQuery>;
      const { page, limit, search, ids, city, state, loadManagement, aiInsights } = query;
      const offset = (page - 1) * limit;

      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) {
        return { data: [], total: 0 } satisfies PaginatedResponse<never>;
      }

      const conditions = [];

      if (siteIds != null) {
        conditions.push(inArray(sites.id, siteIds));
      }

      if (ids != null) {
        conditions.push(inArray(sites.id, [...new Set(ids.split(','))]));
      }

      if (search) {
        conditions.push(siteSearchCondition(search));
      }
      if (city) {
        conditions.push(ilike(sites.city, city));
      }
      if (state) {
        conditions.push(ilike(sites.state, state));
      }
      if (loadManagement != null) {
        conditions.push(
          loadManagement === 'true'
            ? sql`coalesce(${siteLoadManagement.isEnabled}, false) = true`
            : sql`coalesce(${siteLoadManagement.isEnabled}, false) = false`,
        );
      }
      const aiSuppressed = sql<boolean>`${sql.raw(siteInsightsSuppressedSql('sites'))}`;
      if (aiInsights === 'suppressed') conditions.push(aiSuppressed);
      if (aiInsights === 'in_scope') conditions.push(sql`NOT ${aiSuppressed}`);

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      // The page is chosen first: LIMIT and OFFSET on the full query would compute the live draw,
      // the capacity and the maintenance of every site before the page too. The stations are
      // joined for their count only.
      const pageOfSites = db
        .select({ id: sites.id })
        .from(sites)
        .leftJoin(siteLoadManagement, eq(siteLoadManagement.siteId, sites.id))
        .$dynamic();
      const pageIds = (
        query.sort === 'stationCount'
          ? pageOfSites
              .leftJoin(
                chargingStations,
                and(eq(chargingStations.siteId, sites.id), isCountedStation()),
              )
              .groupBy(sites.id, siteLoadManagement.isEnabled)
          : pageOfSites
      )
        .where(where)
        .orderBy(...siteListSort.orderBy(query))
        .limit(limit)
        .offset(offset);

      const [data, countRows] = await Promise.all([
        db
          .select(siteSelect)
          .from(sites)
          // Only the stations in service count at a site, as on the Dashboard.
          .leftJoin(
            chargingStations,
            and(eq(chargingStations.siteId, sites.id), isCountedStation()),
          )
          .leftJoin(siteLoadManagement, eq(siteLoadManagement.siteId, sites.id))
          .where(inArray(sites.id, pageIds))
          .groupBy(sites.id, siteLoadManagement.isEnabled)
          .orderBy(...siteListSort.orderBy(query)),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(sites)
          .leftJoin(siteLoadManagement, eq(siteLoadManagement.siteId, sites.id))
          .where(where),
      ]);

      // The ratings of the equipment need the equipment routes' permission.
      const canReadEquipment = await requestHasPermission(request, 'loadManagement:read');
      const shown = canReadEquipment ? data : data.map((row) => ({ ...row, maxPowerKw: null }));
      return { data: shown, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof shown)[number]
      >;
    },
  );

  app.get(
    '/sites/filter-options',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get distinct filter values for sites',
        operationId: 'getSiteFilterOptions',
        security: [{ bearerAuth: [] }],
        response: { 200: zodSchema(filterOptionsResponse) },
      },
    },
    async (request) => {
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);

      const conditions = [isNotNull(sites.city), isNotNull(sites.state)];
      if (siteIds != null) {
        if (siteIds.length === 0) return { locations: [] };
        conditions.push(inArray(sites.id, siteIds));
      }

      const rows = await db
        .selectDistinct({ city: sites.city, state: sites.state })
        .from(sites)
        .where(and(...conditions))
        .orderBy(sites.city, sites.state);

      return {
        locations: rows.map((r) => ({ city: r.city as string, state: r.state as string })),
      };
    },
  );

  app.get(
    '/sites/export',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Export sites as CSV',
        description:
          'Exports every site matching the list filters (search, city, state, loadManagement, aiInsights), with their stations, EVSEs and connectors. page and limit are ignored.',
        operationId: 'exportSites',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(sitesListQuery),
      },
    },
    async (request, reply) => {
      const { search, city, state, loadManagement, aiInsights } = request.query as z.infer<
        typeof sitesListQuery
      >;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      const csv = await exportSitesCsv(search, siteIds ?? undefined, {
        city,
        state,
        loadManagement,
        aiInsights,
      });
      await reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename=sites.csv')
        .send(csv);
    },
  );

  app.get(
    '/sites/export/template',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Download site import CSV template',
        operationId: 'exportSiteTemplate',
        security: [{ bearerAuth: [] }],
      },
    },
    async (_request, reply) => {
      const csv = exportSitesTemplateCsv();
      await reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename=sites-template.csv')
        .send(csv);
    },
  );

  app.post(
    '/sites/import',
    {
      onRequest: [authorize('sites:write')],
      bodyLimit: ROW_IMPORT_BODY_LIMIT,
      schema: {
        tags: ['Sites'],
        summary: 'Import sites from parsed CSV rows',
        operationId: 'importSites',
        security: [{ bearerAuth: [] }],
        description:
          'Creates sites by name and, from rows with a stationId, stations with their EVSEs and connectors. Every row is checked by itself: a refused row changes nothing and is named in errors and problems, the others are imported. A row that would leave its connector with neither maxPowerKw nor maxCurrentAmps is refused (ratingNeeded); an empty cell keeps the stored value of an existing connector. Rows with a stationId also need stations:write (403 INSUFFICIENT_PERMISSIONS).',
        body: zodSchema(importSiteBody),
        response: {
          200: zodSchema(importResultResponse),
          403: errorWith('Station rows without stations:write', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
        },
      },
      // Station rows create, move and disable stations, which the station lists show.
      config: { invalidatesCacheTags: ['stations'] },
    },
    async (request, reply) => {
      const { rows, updateExisting } = parseZodRequest(importSiteBody, request.body);
      // Station rows create, move and disable stations: the station permission
      // applies as it does on the station routes.
      if (
        rows.some((row) => row.stationId != null && row.stationId !== '') &&
        !(await requestHasPermission(request, 'stations:write'))
      ) {
        await reply
          .status(403)
          .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
        return;
      }
      const { userId } = request.user as { userId: string };
      const allowedSiteIds = await getUserSiteIds(userId);
      return importSitesCsv(
        rows,
        updateExisting,
        getAuditActor(request),
        allowedSiteIds,
        request.log,
      );
    },
  );

  app.get(
    '/sites/:id',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get a site by ID',
        operationId: 'getSite',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        response: {
          200: itemResponse(siteDetailItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const [row] = await db
        .select({
          ...siteSelect,
          // Any station holds back the delete, as DELETE /sites/:id checks it.
          hasStations: sql<boolean>`EXISTS (SELECT 1 FROM charging_stations any_st WHERE any_st.site_id = ${sites.id})`,
        })
        .from(sites)
        // Only the stations in service count at a site, as on the Dashboard.
        .leftJoin(chargingStations, and(eq(chargingStations.siteId, sites.id), isCountedStation()))
        .leftJoin(siteLoadManagement, eq(siteLoadManagement.siteId, sites.id))
        .where(eq(sites.id, id))
        .groupBy(sites.id, siteLoadManagement.isEnabled);
      if (row == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      // The equipment names and ratings need the equipment routes' permission:
      // without loadManagement:read they are left out.
      const canReadEquipment = await requestHasPermission(request, 'loadManagement:read');
      // The fee decides whether a site user may turn on free vend; it is money, so payments:read.
      const canReadPayments = await requestHasPermission(request, 'payments:read');
      const design = await readSiteLayoutDesignType(db, row.id);
      const settings = (await readSiteLayout(row.id))?.settings ?? null;
      return {
        ...row,
        // A design saved before it always named its type is drawn as the stored one.
        layoutDesignType:
          design == null
            ? null
            : isDesignerSiteType(design.siteType)
              ? design.siteType
              : row.siteType,
        maxPowerKw: canReadEquipment ? row.maxPowerKw : null,
        layoutSettings: canReadEquipment ? settings : withoutEquipmentPlaces(settings),
        aiInsightsScope: await siteAiInsightsScopeStatus(row.id),
        ...(canReadEquipment ? { powerEquipment: await readLayoutPowerEquipment(row.id) } : {}),
        ...(canReadPayments ? { platformFeePercent: await getPlatformFeePercent(row.id) } : {}),
      };
    },
  );

  const dataPlanImpactQuery = z.object({
    dataPlan: z
      .enum(DATA_PLANS)
      .optional()
      .describe('The site data plan to check; omitted means not set'),
  });

  app.get(
    '/sites/:id/data-plan-impact',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Count the stations a site data plan change moves',
        description:
          "How many of the site's stations would run another data plan if the site's plan became dataPlan (omitted: not set). Stations with their own plan or a confirmed SIM keep theirs.",
        operationId: 'getSiteDataPlanImpact',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(dataPlanImpactQuery),
        response: {
          200: itemResponse(
            z
              .object({
                stationsChanging: z
                  .number()
                  .int()
                  .describe('Stations whose effective data plan would change'),
              })
              .loose(),
          ),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { dataPlan } = request.query as z.infer<typeof dataPlanImpactQuery>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      const [site] = siteInScope(siteIds, id)
        ? await db.select({ id: sites.id }).from(sites).where(eq(sites.id, id))
        : [];
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      return { stationsChanging: await siteDataPlanImpact(id, dataPlan ?? null) };
    },
  );

  const aiSuppressBody = z.object({
    reason: z.string().trim().min(1).max(500).describe('Why the AI insights are suppressed'),
    until: z.iso
      .datetime({ offset: true })
      .optional()
      .describe('End of the suppression (ISO 8601, in the future); omitted for until resumed'),
  });
  const aiSuppressionResponse = z
    .object({
      aiInsightsSuppressedAt: z.coerce.date().nullable().describe('When they were suppressed'),
      aiInsightsSuppressedUntil: z.coerce
        .date()
        .nullable()
        .describe('End of the suppression, null for until resumed'),
      aiInsightsSuppressedBy: z.string().nullable().describe('User who suppressed them'),
      aiInsightsSuppressedByName: z.string().nullable().describe('Name of that user'),
      aiInsightsSuppressedReason: z.string().nullable().describe('Reason of the suppression'),
      insightsDismissed: z
        .number()
        .int()
        .optional()
        .describe('Open insights of the site and its stations dismissed by the suppression'),
      actionsExpired: z
        .number()
        .int()
        .optional()
        .describe(
          'Waiting insight actions of the site and its stations expired by the suppression',
        ),
    })
    .loose();

  // Per-site AI insight suppression (site-ai-insights.service.ts).
  app.post(
    '/sites/:id/ai-insights/suppress',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Suppress the AI insights of a site',
        description:
          'Until `until` (or until resumed), every station of the site counts as suppressed (stations added later included: the insight scan and the AI workers create no station insight or action for them, as for a suppressed station), and the site gets no site-level insight (site incidents, site summaries, tariff findings). The open insights of the site and its stations close dismissed with the reason, and their waiting actions expire. The end date passing resumes the insights with no action. Audited in the site history. 400 VALIDATION_ERROR for an end date that is not in the future; 409 AI_INSIGHTS_NOT_IN_SCOPE for a site outside the AI insights scope (not selected), which gets no insight to suppress.',
        operationId: 'suppressSiteAiInsights',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(aiSuppressBody),
        response: {
          200: itemResponse(aiSuppressionResponse),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
          409: errorWith('Site outside the AI insights scope', [
            ERROR_CODES.AI_INSIGHTS_NOT_IN_SCOPE,
          ]),
        },
      },
      config: { invalidatesCacheTags: ['stations'] },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const body = parseZodRequest(aiSuppressBody, request.body);
      const { userId } = request.user as JwtPayload;
      if (!siteInScope(await getUserSiteIds(userId), id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const until = body.until == null ? null : new Date(body.until);
      if (until != null && until.getTime() <= Date.now()) {
        await reply
          .status(400)
          .send({ error: 'The end date must be in the future', code: 'VALIDATION_ERROR' });
        return;
      }
      // Suppression is offered only where insights run: a site outside the
      // scope gets none to suppress.
      const scope = await siteAiInsightsScopeStatus(id);
      if (scope != null && isOutsideAiInsightScope(scope)) {
        await reply.status(409).send({
          error: ERROR_MESSAGES.AI_INSIGHTS_NOT_IN_SCOPE,
          code: ERROR_CODES.AI_INSIGHTS_NOT_IN_SCOPE,
        });
        return;
      }
      const result = await suppressSiteAiInsights(
        id,
        { reason: body.reason, until },
        getAuditActor(request),
        request.log,
      );
      if (result == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      return {
        aiInsightsSuppressedAt: result.suppressedAt,
        aiInsightsSuppressedUntil: result.suppressedUntil,
        aiInsightsSuppressedBy: result.suppressedBy,
        aiInsightsSuppressedByName: result.suppressedByName,
        aiInsightsSuppressedReason: result.reason,
        insightsDismissed: result.insightsDismissed,
        actionsExpired: result.actionsExpired,
      };
    },
  );

  app.post(
    '/sites/:id/ai-insights/resume',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Resume the AI insights of a site',
        description:
          'Ends an operator suppression of the site AI insights; the insight scan and the AI workers watch the site and its stations again (a suppression of a single station and an active maintenance event still suppress them while they last). Audited in the site history.',
        operationId: 'resumeSiteAiInsights',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        response: {
          200: itemResponse(aiSuppressionResponse),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
      config: { invalidatesCacheTags: ['stations'] },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      if (!siteInScope(await getUserSiteIds(userId), id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const result = await resumeSiteAiInsights(id, getAuditActor(request), request.log);
      if (result == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      return {
        aiInsightsSuppressedAt: result.suppressedAt,
        aiInsightsSuppressedUntil: result.suppressedUntil,
        aiInsightsSuppressedBy: result.suppressedBy,
        aiInsightsSuppressedByName: result.suppressedByName,
        aiInsightsSuppressedReason: result.reason,
      };
    },
  );

  app.post(
    '/sites',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Create a new site',
        operationId: 'createSite',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createSiteBody),
        response: {
          201: itemResponse(siteBase),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
          409: duplicateSiteName,
        },
      },
    },
    async (request, reply) => {
      // Creating a site is company-wide: a site-restricted user gets 404.
      if (
        !(await requireAllSiteAccess(request, reply, {
          error: 'Site not found',
          code: 'SITE_NOT_FOUND',
        }))
      ) {
        return;
      }
      const { siteType, chargerPlacement, ...body } = parseZodRequest(createSiteBody, request.body);
      assertWholePosition(body);
      // A charger placement belongs to a parking lot only (400 VALIDATION_ERROR).
      if (chargerPlacement !== undefined && (siteType ?? 'parking_lot') !== 'parking_lot') {
        throw new ValidationError('Charger placement is a parking lot setting');
      }

      // Pre-check the unique name constraint (case-insensitive) so duplicate
      // names return a clean 409 instead of a Postgres unique-violation 500.
      const [existing] = await db
        .select({ id: sites.id })
        .from(sites)
        .where(siteNameEq(body.name))
        .limit(1);
      if (existing != null) {
        await reply.status(409).send(DUPLICATE_SITE_NAME);
        return;
      }

      let site: typeof sites.$inferSelect | undefined;
      try {
        // A site created while only selected sites are analyzed starts unselected.
        const aiInsightsEnabled = await initialSiteAiInsightsSelected();
        if (siteType === undefined && chargerPlacement === undefined) {
          [site] = await db
            .insert(sites)
            .values({ ...body, aiInsightsEnabled })
            .returning();
        } else {
          // The site type goes through its one writer, in the transaction of the insert.
          site = await db.transaction(async (tx) => {
            const [created] = await tx
              .insert(sites)
              .values({ ...body, aiInsightsEnabled })
              .returning();
            if (created == null) return created;
            const change = await setSiteType(tx, created.id, siteType, {
              chargerPlacement,
            });
            if (!change.changed) return created;
            const [withType] = await tx.select().from(sites).where(eq(sites.id, created.id));
            return withType ?? created;
          });
        }
      } catch (err) {
        // A concurrent create took the name after the check above.
        if (!isSiteNameUniqueViolation(err)) throw err;
        await reply.status(409).send(DUPLICATE_SITE_NAME);
        return;
      }
      if (site != null) {
        const actor = getAuditActor(request);
        await writeAudit(
          { table: siteAuditLog, idColumn: 'site_id' },
          {
            entityId: site.id,
            entityIdSnapshot: site.id,
            action: 'created',
            ...actor,
            after: site,
          },
          db,
          request.log,
        );
        announceSiteChanged(site.id);
      }
      await reply.status(201).send(site);
    },
  );

  app.patch(
    '/sites/:id',
    {
      onRequest: [authorize('sites:write')],
      // Ajv drops unknown keys, so `freeVendEnabled` here answered 200 and
      // changed nothing: refuse every key the body does not name.
      preValidation: [
        rejectUnknownBodyKeys(updateSiteBody, {
          freeVendEnabled: 'free vend is set with POST /v1/sites/:id/free-vend',
          aiInsightsEnabled:
            'the AI insights scope is set with PUT /v1/settings/ai/insights-scope (settings.system:write and settings.ai:write)',
        }),
      ],
      schema: {
        tags: ['Sites'],
        summary: 'Update a site',
        description:
          'Updates the given fields. A field the body does not define (such as freeVendEnabled, set with POST /v1/sites/:id/free-vend) answers 400 VALIDATION_ERROR.',
        operationId: 'updateSite',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(updateSiteBody),
        response: {
          200: itemResponse(siteBase),
          403: errorWith('Insufficient permissions', [ERROR_CODES.INSUFFICIENT_PERMISSIONS]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
          409: duplicateSiteName,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const { dataPlan, siteType, chargerPlacement, ...body } = parseZodRequest(
        updateSiteBody,
        request.body,
      );
      // A restricted operator cannot change company-wide AI controls of its own site.
      if (ALL_SITE_FIELDS.some((field) => body[field] !== undefined) && siteIds !== null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      // The site's AI token budget overrides ai.budget.siteMonthlyTokens (0 lifts the
      // limit), so it is an AI setting: it needs settings.ai:write like that key.
      if (
        body.aiMonthlyTokenBudget !== undefined &&
        !(await requestHasPermission(request, 'settings.ai:write'))
      ) {
        await reply
          .status(403)
          .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
        return;
      }
      const [before] = await db.select().from(sites).where(eq(sites.id, id));
      assertWholePosition(body, before);

      // A country change that moves the Continuous Load (%) default raises or
      // lowers the capacity of the site's load management equipment, so it
      // needs loadManagement:write too.
      const lacksEquipmentWrite = async (
        countryBefore: string | null,
        executor?: Parameters<typeof siteHasLoadManagementTree>[1],
      ): Promise<boolean> =>
        countryContinuousLoadPercent(body.country) !==
          countryContinuousLoadPercent(countryBefore) &&
        (await siteHasLoadManagementTree(id, executor)) &&
        !(await requestHasPermission(request, 'loadManagement:write'));
      if (
        body.country !== undefined &&
        before != null &&
        (await lacksEquipmentWrite(before.country))
      ) {
        await reply
          .status(403)
          .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
        return;
      }

      // If the name is actually changing, pre-check the unique constraint
      // (case-insensitive) so duplicates return a clean 409 instead of a
      // Postgres unique-violation 500.
      if (body.name != null && before != null && body.name !== before.name) {
        const [existing] = await db
          .select({ id: sites.id })
          .from(sites)
          .where(and(siteNameEq(body.name), sql`${sites.id} <> ${id}`))
          .limit(1);
        if (existing != null) {
          await reply.status(409).send(DUPLICATE_SITE_NAME);
          return;
        }
      }

      // A saved layout design sets the site type and the chargers' places: a change
      // here would not show, so it is refused. The values the site has already pass.
      const refused =
        siteType !== undefined && siteType !== before?.siteType
          ? 'siteType'
          : chargerPlacement !== undefined && chargerPlacement !== before?.chargerPlacement
            ? 'chargerPlacement'
            : null;
      if (refused != null && (await readSiteLayoutDesignType(db, id)) != null) {
        throw new ValidationError(
          'This site has a saved layout: change its site type in the layout designer',
          { field: refused },
        );
      }

      let site: typeof sites.$inferSelect | undefined;
      let typeChange: SiteTypeChange | null = null;
      const layoutChange = siteType !== undefined || chargerPlacement !== undefined;
      // A country change moves the Continuous Load (%) default of the site's
      // panels and circuits: the tree writer recomputes their capacity in the
      // transaction of the update.
      const countryChange = body.country !== undefined;
      try {
        if (!layoutChange && !countryChange) {
          [site] = await db
            .update(sites)
            .set({ ...body, updatedAt: new Date() })
            .where(eq(sites.id, id))
            .returning();
        } else {
          // The site type goes through its one writer, in the transaction of the update.
          site = await db.transaction(async (tx) => {
            // The country this write replaces, under the site row lock: another change may
            // have stored one since `before` was read, with the capacities of its default.
            const [locked] = countryChange
              ? await tx
                  .select({ country: sites.country })
                  .from(sites)
                  .where(eq(sites.id, id))
                  .for('update')
              : [];
            const countryBefore = locked?.country ?? null;
            if (
              locked != null &&
              countryBefore !== (before?.country ?? null) &&
              (await lacksEquipmentWrite(countryBefore, tx))
            ) {
              throw new AppError('Insufficient permissions', 403, 'INSUFFICIENT_PERMISSIONS');
            }
            const [updated] = await tx
              .update(sites)
              .set({ ...body, updatedAt: new Date() })
              .where(eq(sites.id, id))
              .returning();
            if (updated == null) return updated;
            if (countryChange && updated.country !== countryBefore) {
              await recomputeSiteContinuousCapacity(tx, id, loadTreeContext(request), {
                countryBefore,
              });
            }
            if (!layoutChange) return updated;
            typeChange = await setSiteType(tx, id, siteType, { chargerPlacement });
            if (!typeChange.changed) return updated;
            const [withType] = await tx.select().from(sites).where(eq(sites.id, id));
            return withType ?? updated;
          });
        }
      } catch (err) {
        if (err instanceof ChargerPlacementSiteTypeError) throw new ValidationError(err.message);
        // A concurrent write took the name after the check above.
        if (!isSiteNameUniqueViolation(err)) throw err;
        await reply.status(409).send(DUPLICATE_SITE_NAME);
        return;
      }
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const actor = getAuditActor(request);
      const change = typeChange as SiteTypeChange | null;
      const typeChanged = change?.changed === true;
      // A body with only a data plan is audited by the data plan service alone.
      if (dataPlan === undefined || Object.keys(body).length > 0 || typeChanged) {
        await writeAudit(
          { table: siteAuditLog, idColumn: 'site_id' },
          {
            entityId: site.id,
            entityIdSnapshot: site.id,
            action: 'updated',
            ...actor,
            before: before ?? null,
            after: site,
            ...(change?.typeChanged === true
              ? { notes: 'site type changed' }
              : change?.placementChanged === true
                ? { notes: 'charger placement changed' }
                : {}),
          },
          db,
          request.log,
        );
      }
      // The data plan service writes the plan, audits it and pushes the new
      // settings to the online stations whose plan changes.
      if (dataPlan !== undefined) {
        await changeSiteDataPlan(site.id, dataPlan, actor, { log: request.log });
        site = { ...site, dataPlan };
      }
      if (
        before != null &&
        body.stationMessageLanguage !== undefined &&
        before.stationMessageLanguage !== site.stationMessageLanguage
      ) {
        await requestStationMessageRepush(request.log, { siteId: site.id });
      }
      if (body.aiMonthlyTokenBudget !== undefined) clearAiUsageCache();
      // Push partners hold a copy of the location: send them the new address,
      // coordinates, hours or contact (OCPI 8.1, fail-open).
      if (before != null && ocpiLocationChanged(before, site)) {
        await publishOcpiLocationPush(site.id, null, request.log);
      }
      if (body.autochargeEnabled !== undefined) await invalidateAutochargeCaches(request.log);
      announceSiteChanged(site.id);
      return site;
    },
  );

  app.delete(
    '/sites/:id',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Delete a site',
        description:
          'Deletes a site that has no stations (a deleted station keeps its site for its history, so it still counts: 409 SITE_HAS_STATIONS). Its layout design and floor plan pictures go with it. The site payment configuration, its payout account link and open payout onboarding links go with the site; a site whose payment configuration has payments is kept (409 SITE_PAYMENT_CONFIG_IN_USE).',
        operationId: 'deleteSite',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        response: {
          200: itemResponse(siteBase),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
          409: errorWith(
            'The site has stations (deleted stations included), or its payment configuration has payments',
            [ERROR_CODES.SITE_HAS_STATIONS, ERROR_CODES.SITE_PAYMENT_CONFIG_IN_USE],
          ),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const hasStationsBody = {
        error: 'Cannot delete site with stations. Remove or reassign stations first.',
        code: 'SITE_HAS_STATIONS',
      };
      const hasPaymentsBody = {
        error: "This site's payment configuration has payments, so the site cannot be deleted.",
        code: 'SITE_PAYMENT_CONFIG_IN_USE',
      };
      // The site row lock orders this delete with a station or payment config
      // that names the site (their foreign key check locks the site row), so
      // the checks below cannot miss one written meanwhile.
      let outcome:
        | { kind: 'missing' }
        | { kind: 'stations' }
        | { kind: 'payments' }
        | {
            kind: 'deleted';
            site: typeof sites.$inferSelect;
            paymentConfig: typeof sitePaymentConfigs.$inferSelect | null;
            ocpiLocation: DeletedSiteLocation | null;
            floorPlanObjects: SiteLayoutFloorPlanObject[];
          };
      try {
        outcome = await db.transaction(async (tx) => {
          const [locked] = await tx.select().from(sites).where(eq(sites.id, id)).for('update');
          if (locked == null) return { kind: 'missing' as const };
          const [station] = await tx
            .select({ id: chargingStations.id })
            .from(chargingStations)
            .where(eq(chargingStations.siteId, id))
            .limit(1);
          if (station != null) return { kind: 'stations' as const };
          // The payment config goes with the site (cascade), but payments keep
          // their config for their history, so a site with payments stays.
          const [paymentConfig] = await tx
            .select()
            .from(sitePaymentConfigs)
            .where(eq(sitePaymentConfigs.siteId, id));
          if (paymentConfig != null) {
            const [payment] = await tx
              .select({ id: paymentRecords.id })
              .from(paymentRecords)
              .where(eq(paymentRecords.sitePaymentConfigId, paymentConfig.id))
              .limit(1);
            if (payment != null) return { kind: 'payments' as const };
          }
          // The delete cascades the publish row and the removed EVSEs: read
          // the location partners have before it goes.
          const ocpiLocation = await captureDeletedSiteLocation(locked, request.log);
          if (ocpiLocation != null) await keepDeletedSiteLocation(tx, ocpiLocation);
          // The floor plan rows go with the site (cascade): read their pictures first.
          const floorPlanObjects = await readSiteLayoutFloorPlanObjects(tx, id);
          await tx.delete(sites).where(eq(sites.id, id));
          return {
            kind: 'deleted' as const,
            site: locked,
            paymentConfig: paymentConfig ?? null,
            ocpiLocation,
            floorPlanObjects,
          };
        });
      } catch (err) {
        // A row written after the checks (outside the lock order) still names
        // the site or its payment config: answer as the checks would have.
        if (pgErrorCode(err) !== PG_FOREIGN_KEY_VIOLATION) throw err;
        const [station] = await db
          .select({ id: chargingStations.id })
          .from(chargingStations)
          .where(eq(chargingStations.siteId, id))
          .limit(1);
        await reply.status(409).send(station != null ? hasStationsBody : hasPaymentsBody);
        return;
      }

      if (outcome.kind === 'missing') {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      if (outcome.kind === 'stations') {
        await reply.status(409).send(hasStationsBody);
        return;
      }
      if (outcome.kind === 'payments') {
        await reply.status(409).send(hasPaymentsBody);
        return;
      }
      const { site, paymentConfig, ocpiLocation, floorPlanObjects } = outcome;
      await deleteSiteFloorPlanObjects(floorPlanObjects, request.log);
      // The battery and solar rows this process remembers for a failed read
      // go with the site (other processes drop theirs once they stop reading it).
      forgetRememberedEnergyAssets(id);
      if (ocpiLocation != null) await publishOcpiDeletedSiteLocation(ocpiLocation, request.log);
      const actor = getAuditActor(request);
      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        {
          entityId: null,
          entityIdSnapshot: site.id,
          action: 'deleted',
          ...actor,
          // The payment config and its payout account went with the site.
          before: paymentConfig != null ? { ...site, paymentConfig } : site,
        },
        db,
        request.log,
      );
      // An open page of the site reads it again and says that it is gone.
      announceSiteChanged(site.id);
      return site;
    },
  );

  const siteMetricsQuery = z.object({
    months: z.coerce
      .number()
      .int()
      .min(1)
      .max(24)
      .default(12)
      .describe('Number of months to look back for metrics'),
  });

  app.get(
    '/sites/:id/metrics',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get performance metrics for a site',
        operationId: 'getSiteMetrics',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(siteMetricsQuery),
        response: {
          200: zodSchema(siteMetricsResponse),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const { months } = request.query as z.infer<typeof siteMetricsQuery>;
      const since = new Date();
      since.setMonth(since.getMonth() - months);

      const periodMinutes = Math.floor((Date.now() - since.getTime()) / 60000);
      const sinceIso = since.toISOString();

      // A station that moved here counts from its arrival on: what happened at its
      // earlier site is not this site's.
      const windows = await siteStationWindows([id]);
      const from = (station: SQL): SQL =>
        sql`GREATEST(${sinceIso}::timestamptz, ${windows.since(station)})`;
      const uptimeRows = await db.execute(sql`
        WITH site_stations AS (
          SELECT id AS station_uuid FROM charging_stations
          WHERE site_id = ${id} AND ${sql.raw(countedStationSql('charging_stations'))}
        ),
        ports AS (
          SELECT e.id, e.station_id, e.evse_id
          FROM evses e
          INNER JOIN site_stations ss ON ss.station_uuid = e.station_id
          WHERE e.retired_at IS NULL
        ),
        ${portOutageCtes({ from, to: sql`now()` })}
        SELECT
          (SELECT AVG(uptime_pct) FROM port_uptime) AS uptime_percent,
          (SELECT COUNT(*) FROM ports) AS port_count
      `);

      // Sessions of conformance test stations never count at a site.
      const siteSessionsSince = and(
        eq(chargingSessions.siteId, id),
        gte(chargingSessions.startedAt, since),
        inOperatorStation(chargingSessions.stationId),
      );
      const [sessionStats] = await db
        .select({
          totalSessions: count(),
          completedSessions: sql<number>`count(*) filter (where ${chargingSessions.status} = 'completed')`,
          faultedSessions: sql<number>`count(*) filter (where ${chargingSessions.status} = 'faulted')`,
          endedSessions: endedSessionCountSql,
          totalEnergyWh: sql<number>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric), 0)`,
          avgDurationMinutes: sql<number>`coalesce(avg(extract(epoch from (${chargingSessions.endedAt} - ${chargingSessions.startedAt})) / 60) filter (where ${chargingSessions.endedAt} is not null), 0)`,
        })
        .from(chargingSessions)
        .where(siteSessionsSince);

      const [utilizationStats] = await db
        .select({
          sessionHours: sql<number>`coalesce(sum(extract(epoch from (coalesce(${chargingSessions.endedAt}, now()) - ${chargingSessions.startedAt})) / 3600), 0)`,
          portCount: sql<number>`(select count(*) from evses e inner join charging_stations cs on cs.id = e.station_id where cs.site_id = ${id} and ${sql.raw(countedStationSql('cs'))} and e.retired_at is null)`,
        })
        .from(chargingSessions)
        .where(and(siteSessionsSince, inCountedStation(chargingSessions.stationId)));

      const totalPortHours = (utilizationStats?.portCount ?? 1) * (periodMinutes / 60);
      const utilization = roundedUtilization(utilizationStats?.sessionHours ?? 0, totalPortHours);

      const currency = await getCompanyCurrency();
      // Revenue (session-revenue.ts): ended sessions and reservation fees, minus refunds,
      // with the electricity cost of the same sessions.
      const revenue = await queryRevenueTotal({
        companyCurrency: currency,
        where: [
          sql`${revenueItem.siteId} = ${id}`,
          sql`${revenueItem.occurredAt} >= ${since.toISOString()}::timestamptz`,
          inOperatorStation(revenueItem.stationId),
        ],
      });

      const total = sessionStats?.totalSessions ?? 0;
      const completed = sessionStats?.completedSessions ?? 0;

      const uptimeRow = uptimeRows[0] as
        | { uptime_percent: string | null; port_count: string }
        | undefined;

      const disconnectRows = await db.execute(sql`
        WITH ordered_events AS (
          SELECT
            cl.event,
            cl.created_at,
            LEAD(cl.created_at) OVER (PARTITION BY cl.station_id ORDER BY cl.created_at) AS next_at,
            LEAD(cl.event) OVER (PARTITION BY cl.station_id ORDER BY cl.created_at) AS next_event
          FROM connection_logs cl
          INNER JOIN charging_stations cs ON cs.id = cl.station_id
          WHERE cs.site_id = ${id}
            AND ${sql.raw(countedStationSql('cs'))}
            AND cl.created_at >= ${sinceIso}::timestamptz
            AND ${windows.contains(sql`cl.station_id`, sql`cl.created_at`)}
        )
        SELECT
          count(*) AS disconnect_count,
          coalesce(avg(EXTRACT(EPOCH FROM (next_at - created_at)) / 60) FILTER (WHERE next_event = 'connected'), 0) AS avg_downtime_minutes,
          coalesce(max(EXTRACT(EPOCH FROM (next_at - created_at)) / 60) FILTER (WHERE next_event = 'connected'), 0) AS max_downtime_minutes
        FROM ordered_events
        WHERE event = 'disconnected'
      `);

      const disconnectRow = disconnectRows[0] as
        | { disconnect_count: string; avg_downtime_minutes: string; max_downtime_minutes: string }
        | undefined;

      // Revenue, tax, cost and profit need payments:read (null without it).
      return maskMoneyFields(
        {
          uptimePercent: roundedUptime(uptimeRow?.uptime_percent),
          portCount: Number(uptimeRow?.port_count ?? 0),
          utilizationPercent: utilization,
          totalSessions: total,
          completedSessions: completed,
          faultedSessions: sessionStats?.faultedSessions ?? 0,
          endedSessions: sessionStats?.endedSessions ?? 0,
          sessionSuccessPercent: sessionSuccessPercent(completed, sessionStats?.endedSessions ?? 0),
          totalEnergyWh: sessionStats?.totalEnergyWh ?? 0,
          avgSessionDurationMinutes: Math.round(sessionStats?.avgDurationMinutes ?? 0),
          disconnectCount: Number(disconnectRow?.disconnect_count ?? 0),
          avgDowntimeMinutes: roundDowntimeMinutes(disconnectRow?.avg_downtime_minutes),
          maxDowntimeMinutes: roundDowntimeMinutes(disconnectRow?.max_downtime_minutes),
          totalRevenueCents: revenue.grossCents,
          avgRevenueCentsPerSession:
            revenue.sessionCount > 0
              ? Math.round(revenue.sessionGrossCents / revenue.sessionCount)
              : 0,
          totalTransactions: revenue.itemCount,
          totalElectricityCostCents: revenue.sessionElectricityCostCents,
          totalNetRevenueCents: revenue.netCents,
          totalTaxCents: revenue.taxCents,
          totalProfitCents: itemProfitCents(revenue),
          costMissingSessionCount: revenue.costMissingCount,
          costMissingRevenueCents: revenue.costMissingGrossCents,
          billedOnAccountCents: revenue.billedOnAccountCents,
          billedOnAccountCount: revenue.billedOnAccountCount,
          billedOnAccountElectricityCostCents: revenue.billedOnAccountElectricityCostCents,
          uncollectedSessionCount: revenue.uncollectedCount,
          uncollectedCents: revenue.uncollectedCents,
          periodMonths: months,
          currency,
        },
        METRICS_MONEY_FIELDS,
        await canReadMoney(request),
      );
    },
  );

  const stationsQuery = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
    ...siteStationListSort.query,
  });

  app.get(
    '/sites/:id/stations',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'List stations at a site',
        operationId: 'listSiteStations',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(stationsQuery),
        response: {
          200: paginatedResponse(siteStationItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const stationsParams = request.query as z.infer<typeof stationsQuery>;
      const { page, limit } = stationsParams;
      const offset = (page - 1) * limit;

      const [site] = await db.select({ id: sites.id }).from(sites).where(eq(sites.id, id));
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const where = and(eq(chargingStations.siteId, id), isOperatorStation());
      const localControllersOn = await isLocalControllerEnabled();
      const [data, countRows] = await Promise.all([
        db
          .select({
            id: chargingStations.id,
            stationId: chargingStations.stationId,
            siteId: chargingStations.siteId,
            vendorId: chargingStations.vendorId,
            vendorName: sql<
              string | null
            >`(SELECT sv.name FROM ${vendors} sv WHERE sv.id = ${chargingStations.vendorId})`,
            model: chargingStations.model,
            serialNumber: chargingStations.serialNumber,
            availability: chargingStations.availability,
            securityProfile: chargingStations.securityProfile,
            ocppProtocol: chargingStations.ocppProtocol,
            lastHeartbeat: chargingStations.lastHeartbeat,
            isOnline: chargingStations.isOnline,
            createdAt: chargingStations.createdAt,
            updatedAt: chargingStations.updatedAt,
            status: buildDerivedStatusSubquery(chargingStations.id),
            statusReason: buildStatusReasonSubquery(chargingStations.id),
            onboardingStatus: chargingStations.onboardingStatus,
            connectorCount: sql<number>`COUNT(${connectors.id})::int`,
            connectorTypes: sql<
              string[]
            >`array_agg(DISTINCT ${connectors.connectorType}) FILTER (WHERE ${connectors.connectorType} IS NOT NULL)`,
            underMaintenance: buildUnderMaintenanceSubquery(
              chargingStations.id,
              chargingStations.siteId,
            ),
            ...stationUnitSummarySelect,
            ...stationBadgeSelect(localControllersOn),
          })
          .from(chargingStations)
          .innerJoin(sites, eq(sites.id, chargingStations.siteId))
          .leftJoin(evses, eq(evses.stationId, chargingStations.id))
          .leftJoin(connectors, eq(connectors.evseId, evses.id))
          .where(where)
          .groupBy(chargingStations.id, sites.id)
          // Newest first by default, then id, so paging is stable.
          .orderBy(...siteStationListSort.orderBy(stationsParams))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(chargingStations)
          .where(where),
      ]);

      const readsStations = await requestHasPermission(request, 'stations:read');
      return {
        data: readsStations ? data : data.map(withoutStationReadFields),
        total: countRows[0]?.count ?? 0,
      };
    },
  );

  app.get(
    '/sites/:id/energy-history',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get daily energy delivery history for a site',
        operationId: 'getSiteEnergyHistory',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(dateRangeQuery),
        response: {
          200: arrayResponse(energyHistoryItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const [siteRow] = await db
        .select({ timezone: sites.timezone })
        .from(sites)
        .where(eq(sites.id, id));
      const tz = siteRow?.timezone ?? 'America/New_York';
      const { since, until, dates } = resolveCalendarRange(
        request.query as { days?: string; from?: string; to?: string },
        tz,
      );

      const rows = await db
        .select({
          date: sql<string>`date_trunc('day', ${chargingSessions.startedAt} AT TIME ZONE ${tz})::date::text`,
          energyWh:
            sql<number>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric), 0)`.mapWith(
              Number,
            ),
        })
        .from(chargingSessions)
        .where(
          and(
            eq(chargingSessions.siteId, id),
            gte(chargingSessions.startedAt, since),
            lt(chargingSessions.startedAt, until),
            inOperatorStation(chargingSessions.stationId),
          ),
        )
        .groupBy(sql`1`)
        .orderBy(sql`1`);

      return fillDates(dates, rows, (date) => ({ date, energyWh: 0 }));
    },
  );

  app.get(
    '/sites/:id/revenue-history',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get daily revenue history for a site',
        operationId: 'getSiteRevenueHistory',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(dateRangeQuery),
        response: {
          200: arrayResponse(revenueHistoryItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const [siteRow] = await db
        .select({ timezone: sites.timezone })
        .from(sites)
        .where(eq(sites.id, id));
      const tz = siteRow?.timezone ?? 'America/New_York';
      const { since, until, dates } = resolveCalendarRange(
        request.query as { days?: string; from?: string; to?: string },
        tz,
      );

      // Revenue per day (session-revenue.ts): ended sessions and reservation
      // fees billed in the company currency, minus refunds, tax included.
      const where = [
        sql`${revenueItem.siteId} = ${id}`,
        sql`${revenueItem.occurredAt} >= ${since.toISOString()}::timestamptz`,
        sql`${revenueItem.occurredAt} < ${until.toISOString()}::timestamptz`,
        inOperatorStation(revenueItem.stationId),
      ];
      const byDay = await queryRevenue({
        companyCurrency: await getCompanyCurrency(),
        key: sql`date_trunc('day', ${revenueItem.occurredAt} AT TIME ZONE ${tz})::date`,
        where,
      });

      // Revenue needs payments:read (null without it); the counts stay.
      const moneyVisible = await canReadMoney(request);
      return fillDates(
        dates,
        [...byDay]
          .filter((entry): entry is [string, (typeof entry)[1]] => entry[0] != null)
          .map(([date, revenue]) => ({
            date,
            revenueCents: revenue.grossCents,
            sessionCount: revenue.sessionCount,
          })),
        (date) => ({ date, revenueCents: 0, sessionCount: 0 }),
      ).map((day) => maskMoneyFields(day, REVENUE_HISTORY_MONEY_FIELDS, moneyVisible));
    },
  );

  const popularTimesQuery = z.object({
    weeks: z.coerce
      .number()
      .int()
      .min(1)
      .max(12)
      .default(4)
      .describe('Number of weeks to look back'),
  });

  const popularTimesItem = z
    .object({
      dow: z.number().describe('Day of week (0=Sunday through 6=Saturday) in site timezone'),
      hour: z.number().describe('Hour of day (0-23) in site timezone'),
      avgSessions: z
        .number()
        .describe('Average number of sessions started in this day-of-week and hour bucket'),
    })
    .loose();

  app.get(
    '/sites/:id/popular-times',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get average session count by day-of-week and hour for a site',
        operationId: 'getSitePopularTimes',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(popularTimesQuery),
        response: {
          200: arrayResponse(popularTimesItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const { weeks } = request.query as z.infer<typeof popularTimesQuery>;
      const since = new Date();
      since.setDate(since.getDate() - weeks * 7);

      const [siteRow] = await db
        .select({ timezone: sites.timezone })
        .from(sites)
        .where(eq(sites.id, id));
      const tz = siteRow?.timezone ?? 'America/New_York';

      const rows = await db
        .select({
          dow: sql<number>`extract(dow from ${chargingSessions.startedAt} at time zone ${tz})::int`,
          hour: sql<number>`extract(hour from ${chargingSessions.startedAt} at time zone ${tz})::int`,
          totalSessions: count(),
        })
        .from(chargingSessions)
        .where(
          and(
            eq(chargingSessions.siteId, id),
            gte(chargingSessions.startedAt, since),
            inOperatorStation(chargingSessions.stationId),
          ),
        )
        .groupBy(sql`1`, sql`2`)
        .orderBy(sql`1`, sql`2`);

      return rows.map((r) => ({
        dow: r.dow,
        hour: r.hour,
        avgSessions: Math.round((r.totalSessions / weeks) * 10) / 10,
      }));
    },
  );

  const meterValuesQuery = z.object({
    hours: z.coerce
      .number()
      .int()
      .min(1)
      .max(168)
      .default(24)
      .describe('Number of hours to look back'),
    measurand: z
      .string()
      .max(100)
      .optional()
      .describe(
        'Limit to one measurand, one value per minute: the readings of an EVSE in the minute averaged, then added over the EVSEs and stations',
      ),
  });

  app.get(
    '/sites/:id/meter-values',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get meter value time series for a site',
        operationId: 'getSiteMeterValues',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(meterValuesQuery),
        response: {
          200: arrayResponse(meterValueGroup),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const { hours, measurand } = request.query as z.infer<typeof meterValuesQuery>;
      const since = new Date(Date.now() - hours * 3600 * 1000);

      // A station that moved here shows its readings from its arrival on.
      const windows = await siteStationWindows([id]);
      // With a measurand filter, one value per station and minute, added over the
      // site: raw rows from many stations interleave into one zigzag series.
      if (measurand != null) {
        const where = windows.contains(sql`mv.station_id`, sql`mv.timestamp`);
        return [await meterMinuteSeries(measurand, { siteId: id, where }, since)];
      }

      const rows = await db
        .select({
          measurand: meterValues.measurand,
          unit: meterValues.unit,
          timestamp: meterValues.timestamp,
          value: meterValues.value,
        })
        .from(meterValues)
        .innerJoin(chargingStations, eq(meterValues.stationId, chargingStations.id))
        .where(
          and(
            eq(chargingStations.siteId, id),
            isOperatorStation(),
            gte(meterValues.timestamp, since),
            windows.contains(sql`${meterValues.stationId}`, sql`${meterValues.timestamp}`),
          ),
        )
        .orderBy(meterValues.measurand, meterValues.timestamp);

      const grouped = new Map<
        string,
        { measurand: string; unit: string | null; values: { timestamp: Date; value: string }[] }
      >();

      for (const row of rows) {
        const key = row.measurand ?? 'unknown';
        if (!grouped.has(key)) {
          grouped.set(key, { measurand: key, unit: row.unit, values: [] });
        }
        const group = grouped.get(key);
        if (group != null) {
          group.values.push({ timestamp: row.timestamp, value: row.value });
        }
      }

      return [...grouped.values()];
    },
  );

  const sessionsQuery = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
    status: z
      .enum(['active', 'completed', 'faulted', 'idling'])
      .optional()
      .describe('Filter by session status'),
    stationId: z.string().optional().describe('Filter by station ID'),
    ...sessionListSort.query,
  });

  app.get(
    '/sites/:id/sessions',
    {
      onRequest: [authorize('sites:read', 'sessions:read')],
      schema: {
        tags: ['Sites'],
        summary: 'List charging sessions at a site',
        operationId: 'listSiteSessions',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(sessionsQuery),
        response: {
          200: paginatedResponse(siteSessionItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const { page, limit, status, stationId } = request.query as z.infer<typeof sessionsQuery>;
      const offset = (page - 1) * limit;
      // Sessions that happened at the site, also from a station that moved away.
      // Sessions of conformance test stations are never listed.
      const conditions = [
        eq(chargingSessions.siteId, id),
        inOperatorStation(chargingSessions.stationId),
      ];
      if (stationId != null) {
        conditions.push(eq(chargingSessions.stationId, stationId));
      }
      if (status != null) {
        if (status === 'idling') {
          conditions.push(eq(chargingSessions.status, 'active'));
          conditions.push(isNotNull(chargingSessions.idleStartedAt));
        } else {
          conditions.push(eq(chargingSessions.status, status));
        }
      }
      const where = and(...conditions);

      const [readsPayments, rows, countRows] = await Promise.all([
        requestHasPermission(request, 'payments:read'),
        db
          .select({
            id: chargingSessions.id,
            stationId: chargingSessions.stationId,
            stationName: chargingStations.stationId,
            siteName: sites.name,
            siteTimezone: sites.timezone,
            ...sessionChargingPointColumns,
            ...sessionListStateColumns,
            driverId: chargingSessions.driverId,
            driverName: sql<
              string | null
            >`CASE WHEN ${drivers.firstName} IS NOT NULL THEN ${drivers.firstName} || ' ' || ${drivers.lastName} ELSE NULL END`,
            transactionId: chargingSessions.transactionId,
            status: chargingSessions.status,
            energyDeliveredWh: chargingSessions.energyDeliveredWh,
            currentCostCents: chargingSessions.currentCostCents,
            finalCostCents: chargingSessions.finalCostCents,
            currency: sessionCurrencySql(),
            startedAt: chargingSessions.startedAt,
            endedAt: chargingSessions.endedAt,
            freeVend: chargingSessions.freeVend,
            guestSessionToken: guestSessions.sessionToken,
            ...sessionVehicleColumns,
            ...sessionBillingColumns,
          })
          .from(chargingSessions)
          .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
          .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
          .leftJoin(drivers, eq(chargingSessions.driverId, drivers.id))
          .leftJoin(vehicles, eq(chargingSessions.vehicleId, vehicles.id))
          .leftJoin(guestSessions, eq(guestSessions.chargingSessionId, chargingSessions.id))
          .leftJoin(sessionEvse, sessionEvseJoin)
          .leftJoin(sessionUnit, sessionUnitJoin)
          .leftJoin(sessionConnector, sessionConnectorJoin)
          .where(where)
          .orderBy(...sessionListSort.orderBy(request.query as z.infer<typeof sessionsQuery>))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(chargingSessions)
          .where(where),
      ]);

      const data = rows.map(({ guestSessionToken, ...row }) => ({
        ...withBillingFor(readsPayments, withVehicleCapture(row)),
        isGuestSession: guestSessionToken != null,
      }));

      return { data, total: countRows[0]?.count ?? 0 };
    },
  );

  app.get(
    '/sites/:id/layout',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get station layout positions for a site',
        operationId: 'getSiteLayout',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        response: {
          200: arrayResponse(layoutStation),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const [site] = await db
        .select({ id: sites.id, timezone: sites.timezone })
        .from(sites)
        .where(eq(sites.id, id));
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const stationRows = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          model: chargingStations.model,
          status: buildDerivedStatusSubquery(chargingStations.id),
          statusReason: buildStatusReasonSubquery(chargingStations.id),
          isOnline: chargingStations.isOnline,
          securityProfile: chargingStations.securityProfile,
          ocppProtocol: chargingStations.ocppProtocol,
          inMaintenance: buildUnderMaintenanceSubquery(
            chargingStations.id,
            chargingStations.siteId,
          ),
          isSimulator: chargingStations.isSimulator,
        })
        .from(chargingStations)
        .where(and(eq(chargingStations.siteId, id), isOperatorStation()))
        .orderBy(chargingStations.createdAt, chargingStations.id);

      if (stationRows.length === 0) return [];

      const stationUuids = stationRows.map((s) => s.id);

      // Where each station stands: worked out from the site type and the stations, or
      // kept from when the site's layout design was made (lib/station-layout.ts).
      const layout = await readSiteLayout(id);
      const dataPlans = await readStationDataPlans(stationUuids);
      // The session needs sessions:read and its driver drivers:read too (API
      // key scopes count); the response cache keys by user and scope.
      const canReadSessions = await requestHasPermission(request, 'sessions:read');
      const canReadDrivers =
        canReadSessions && (await requestHasPermission(request, 'drivers:read'));
      // The departure a session charges for needs fleets:read too, while the Fleet feature is on.
      const canReadDepartures =
        canReadSessions &&
        (await requestHasPermission(request, 'fleets:read')) &&
        (await isFleetEnabled());
      const layoutSessions = canReadSessions
        ? canReadDepartures
          ? await readLayoutStationSessions(stationUuids, canReadDrivers, id)
          : await readLayoutStationSessions(stationUuids, canReadDrivers)
        : new Map<string, LayoutStationSession>();
      const isCellular = (stationId: string): boolean => {
        const plan = dataPlans.get(stationId);
        return plan != null && (plan.plan === 'cellular' || plan.hasConfirmedSim);
      };
      // The reported signal and network type need stations:read, as the
      // station SIM status; wired stations show none.
      const canReadStations = await requestHasPermission(request, 'stations:read');
      const stationLinks = canReadStations
        ? await readLayoutStationLinks(stationUuids.filter(isCellular), request.log)
        : new Map<string, LayoutStationLink>();
      // Wi-Fi or wired from the reported active network interface (stations:read,
      // as the station configuration); without a report, Wi-Fi or Wired.
      const wiredLinks = canReadStations
        ? await readLayoutWiredLinks(
            stationUuids.filter((sid) => dataPlans.get(sid) != null && !isCellular(sid)),
            request.log,
          )
        : new Map<string, LayoutWiredLink>();
      // The virtual Reserved and Maintenance signs and their hover times.
      const canReadReservations = await requestHasPermission(request, 'reservations:read');
      // The price display shows the prices a driver reads on the charger: public, as the
      // screen text, so sites:read is enough.
      const priceDisplays = await resolveLayoutPriceDisplays(
        stationRows.filter((st) => dataPlans.get(st.id)?.chargingKind === 'dc').map((st) => st.id),
        request.log,
      );
      const [reservationWindows, maintenanceWindows] = await Promise.all([
        canReadReservations
          ? readLayoutReservations(stationUuids)
          : Promise.resolve(new Map<string, LayoutTimeWindow>()),
        readLayoutMaintenanceWindows(id, stationUuids),
      ]);

      const unitsByStation = await readUnitsOfStations(stationUuids);
      // Each charging car parks at the stall of its own session's EVSE: the
      // session of every EVSE of every station, under the station session's
      // permission rules (security case 283).
      const evseSessions = canReadSessions
        ? await readLayoutEvseSessions(stationUuids, canReadDrivers)
        : new Map<string, LayoutEvseSession>();
      const [evseRows, connectorRows, sessionRows, displayMessageRows] = await Promise.all([
        db
          .select({
            id: evses.id,
            stationId: evses.stationId,
            evseId: evses.evseId,
            unitId: evses.unitId,
            retiredAt: evses.retiredAt,
          })
          .from(evses)
          .where(inArray(evses.stationId, stationUuids))
          // The drawing and the details show EVSEs and connectors in this order.
          .orderBy(evses.evseId),
        db
          .select({
            id: connectors.id,
            evseId: connectors.evseId,
            connectorId: connectors.connectorId,
            connectorType: connectors.connectorType,
            maxPowerKw: connectors.maxPowerKw,
            status: connectors.status,
            retiredAt: connectors.retiredAt,
          })
          .from(connectors)
          .innerJoin(evses, eq(connectors.evseId, evses.id))
          .where(inArray(evses.stationId, stationUuids))
          .orderBy(connectors.connectorId),
        db
          .select({
            stationId: chargingSessions.stationId,
            connectorId: chargingSessions.connectorId,
            energyDeliveredWh: chargingSessions.energyDeliveredWh,
          })
          .from(chargingSessions)
          .where(
            and(
              inArray(chargingSessions.stationId, stationUuids),
              eq(chargingSessions.status, 'active'),
            ),
          ),
        db
          .select({
            stationId: displayMessages.stationId,
            content: displayMessages.content,
            priority: displayMessages.priority,
          })
          .from(displayMessages)
          .where(
            and(
              inArray(displayMessages.stationId, stationUuids),
              eq(displayMessages.status, 'accepted'),
              // Active now: started and not ended.
              or(
                isNull(displayMessages.startDateTime),
                lte(displayMessages.startDateTime, sql`now()`),
              ),
              or(isNull(displayMessages.endDateTime), gt(displayMessages.endDateTime, sql`now()`)),
            ),
          )
          .orderBy(desc(displayMessages.createdAt)),
      ]);

      const evsesByStation = new Map<string, typeof evseRows>();
      for (const evse of evseRows) {
        const list = evsesByStation.get(evse.stationId) ?? [];
        list.push(evse);
        evsesByStation.set(evse.stationId, list);
      }

      const connectorsByEvse = new Map<string, typeof connectorRows>();
      for (const conn of connectorRows) {
        const list = connectorsByEvse.get(conn.evseId) ?? [];
        list.push(conn);
        connectorsByEvse.set(conn.evseId, list);
      }

      const activeSessionsByConnector = new Map<string, { energyDeliveredWh: string | null }>();
      for (const session of sessionRows) {
        if (session.connectorId != null) {
          activeSessionsByConnector.set(session.connectorId, {
            energyDeliveredWh: session.energyDeliveredWh,
          });
        }
      }

      // A fault ends the session but not the cable: a down connector keeps its car while
      // the status before the fault reported a cable (site-layout-plugged.ts).
      const evseById = new Map(evseRows.map((e) => [e.id, e]));
      const downConnectors = connectorRows.flatMap((conn) => {
        const evse = evseById.get(conn.evseId);
        if (evse == null || !isStatusIn(DOWN_STATUSES, conn.status)) return [];
        if (activeSessionsByConnector.has(conn.id)) return [];
        return [
          { stationUuid: evse.stationId, evseId: evse.evseId, connectorId: conn.connectorId },
        ];
      });
      const statusesBeforeDown = await readStatusesBeforeDown(downConnectors);

      // First accepted message per station (ordered by createdAt desc)
      const displayMessageByStation = new Map<string, string>();
      for (const msg of displayMessageRows) {
        if (!displayMessageByStation.has(msg.stationId)) {
          displayMessageByStation.set(msg.stationId, msg.content);
        }
      }

      // What each charger screen shows, in the viewer's language.
      const activeEnergyByStation = new Map<string, number>();
      for (const session of sessionRows) {
        activeEnergyByStation.set(
          session.stationId,
          (activeEnergyByStation.get(session.stationId) ?? 0) +
            Number(session.energyDeliveredWh ?? '0'),
        );
      }
      const screenMessages = await resolveLayoutScreenMessages(
        stationRows.map((station) => {
          const session = layoutSessions.get(station.id);
          return {
            id: station.id,
            stationOcppId: station.stationId,
            ocppProtocol: station.ocppProtocol,
            status: station.status,
            connectorStatuses: (evsesByStation.get(station.id) ?? []).flatMap((evse) =>
              (connectorsByEvse.get(evse.id) ?? []).map((conn) => conn.status),
            ),
            hasActiveSession: activeEnergyByStation.has(station.id),
            displayMessage: displayMessageByStation.get(station.id) ?? null,
            energyDeliveredWh: activeEnergyByStation.get(station.id) ?? null,
            session:
              session == null
                ? null
                : {
                    startedAt: session.startedAt,
                    currentCostCents: session.currentCostCents,
                    currency: session.currency,
                  },
            reservationEndsAt: reservationWindows.get(station.id)?.endsAt ?? null,
          };
        }),
        {
          language: await viewerScreenLanguage(userId),
          timezone: site.timezone,
          log: request.log,
        },
      );

      return stationRows.map((station) => {
        const stationEvses = evsesByStation.get(station.id) ?? [];
        const dataPlan = dataPlans.get(station.id);
        return {
          id: station.id,
          stationId: station.stationId,
          model: station.model,
          status: station.status,
          statusReason: station.statusReason,
          isOnline: station.isOnline,
          securityProfile: station.securityProfile,
          positionX: layout?.places.get(station.id)?.x ?? 0,
          positionY: layout?.places.get(station.id)?.y ?? 0,
          placed: layout?.held.has(station.id) === true,
          freePosition: layout?.places.get(station.id)?.free ?? null,
          chargingKind: dataPlan?.chargingKind ?? 'ac',
          cellular: isCellular(station.id),
          connectionType:
            dataPlan == null
              ? null
              : isCellular(station.id)
                ? 'cellular'
                : (wiredLinks.get(station.id) ?? 'wifi_or_wired'),
          ocppVersion: canReadStations ? layoutOcppVersion(station.ocppProtocol) : null,
          networkType: stationLinks.get(station.id)?.networkType ?? null,
          signal: stationLinks.get(station.id)?.signal ?? null,
          inMaintenance: station.inMaintenance,
          isSimulator: station.isSimulator,
          displayMessage: displayMessageByStation.get(station.id) ?? null,
          screenMessage: screenMessages.get(station.id) ?? null,
          priceDisplay: priceDisplays.get(station.id) ?? null,
          session: layoutSessions.get(station.id) ?? null,
          reservation: reservationWindows.get(station.id) ?? null,
          maintenanceWindow: station.inMaintenance
            ? (maintenanceWindows.get(station.id) ?? null)
            : null,
          units: (unitsByStation.get(station.id) ?? []).map((unit) => ({
            id: unit.id,
            name: unit.name,
            evseIds: unit.evseNumbers,
          })),
          evses: stationEvses.map((evse) => {
            const evseConnectors = connectorsByEvse.get(evse.id) ?? [];
            return {
              evseId: evse.evseId,
              unitId: evse.unitId ?? null,
              retired: evse.retiredAt != null,
              session: evseSessions.get(evse.id) ?? null,
              connectors: evseConnectors.map((conn) => {
                const session = activeSessionsByConnector.get(conn.id);
                return {
                  connectorId: conn.connectorId,
                  retired: conn.retiredAt != null,
                  connectorType: conn.connectorType,
                  maxPowerKw: conn.maxPowerKw,
                  status: conn.status,
                  isPluggedIn: connectorPluggedIn({
                    hasActiveSession: session != null,
                    status: conn.status,
                    statusBeforeDown:
                      statusesBeforeDown.get(
                        downConnectorKey({
                          stationUuid: station.id,
                          evseId: evse.evseId,
                          connectorId: conn.connectorId,
                        }),
                      ) ?? null,
                  }),
                  energyDeliveredWh:
                    session != null ? Number(session.energyDeliveredWh ?? '0') : null,
                };
              }),
            };
          }),
        };
      });
    },
  );

  app.get(
    '/sites/:id/layout/replay',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Replay one day of the site layout',
        description: `What each operator station of the site did during one calendar day in the site timezone: connection changes, connector statuses, sessions (with the EVSE they ran on; the car with sessions:read and the driver with drivers:read too, as on GET /v1/sites/{id}/layout) and the power draw in 5-minute buckets. 400 VALIDATION_ERROR for a day in the future or more than ${String(REPLAY_MAX_DAYS_BACK)} days back.`,
        operationId: 'getSiteLayoutReplay',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(replayQuery),
        response: {
          200: itemResponse(replayResponse),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { date } = request.query as z.infer<typeof replayQuery>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const [site] = await db
        .select({ id: sites.id, timezone: sites.timezone })
        .from(sites)
        .where(eq(sites.id, id));
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const timezone = isValidTimezone(site.timezone) ? site.timezone : 'UTC';
      const day = replayDayBounds(date, timezone);
      if (typeof day === 'string') {
        const message =
          day === 'future'
            ? 'The day is in the future'
            : day === 'too_old'
              ? `The day is more than ${String(REPLAY_MAX_DAYS_BACK)} days back`
              : 'Invalid date';
        await reply.status(400).send({ error: message, code: 'VALIDATION_ERROR' });
        return;
      }
      // The live layout's session rule: the car with sessions:read, the driver
      // with drivers:read too (API key scopes count); the response cache keys by
      // user and scope.
      const canReadSessions = await requestHasPermission(request, 'sessions:read');
      const canReadDrivers =
        canReadSessions && (await requestHasPermission(request, 'drivers:read'));
      return {
        date,
        timezone,
        from: day.from.toISOString(),
        to: day.to.toISOString(),
        stations: await readSiteLayoutReplay(id, day, {
          sessions: canReadSessions,
          drivers: canReadDrivers,
        }),
      };
    },
  );

  // --- Pricing Groups ---

  app.get(
    '/sites/:id/pricing-groups',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get the pricing group for a site',
        operationId: 'getSitePricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        response: {
          200: itemResponse(sitePricingGroupItem.nullable()),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const rows = await db
        .select({
          id: pricingGroups.id,
          name: pricingGroups.name,
          description: pricingGroups.description,
          isDefault: pricingGroups.isDefault,
          tariffCount: sql<number>`(select count(*)::int from tariffs where tariffs.pricing_group_id = ${pricingGroups.id})`,
        })
        .from(pricingGroupSites)
        .innerJoin(pricingGroups, eq(pricingGroupSites.pricingGroupId, pricingGroups.id))
        .where(eq(pricingGroupSites.siteId, id))
        .limit(1);
      return rows[0] ?? null;
    },
  );

  app.post(
    '/sites/:id/pricing-groups',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Assign a pricing group to a site',
        operationId: 'addSitePricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(addSitePricingGroupBody),
        response: {
          201: itemResponse(sitePricingGroupRecordItem),
          404: errorWith('Site or pricing group not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.PRICING_GROUP_NOT_FOUND,
          ]),
          409: errorWith('The pricing group has Selected Sites tariffs', [
            ERROR_CODES.PRICING_GROUP_HAS_SITE_LIMITED_TARIFFS,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const body = request.body as z.infer<typeof addSitePricingGroupBody>;
      // Pre-check the site exists so an FK race on the INSERT below can be
      // safely attributed to the pricing group (the only remaining unknown
      // FK). The siteIds filter above only covers non-all-access operators.
      const [siteRow] = await db.select({ id: sites.id }).from(sites).where(eq(sites.id, id));
      if (siteRow == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      if (!(await pricingGroupExists(body.pricingGroupId))) {
        await reply
          .status(404)
          .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
        return;
      }
      const [previous] = await db
        .select()
        .from(pricingGroupSites)
        .where(eq(pricingGroupSites.siteId, id));
      let record;
      try {
        // Under the group's scope lock: a group with Selected Sites tariffs
        // prices drivers and fleets only (D-B).
        [record] = await assignToStationOrSite(body.pricingGroupId, (tx) =>
          tx
            .insert(pricingGroupSites)
            .values({ siteId: id, pricingGroupId: body.pricingGroupId })
            .onConflictDoUpdate({
              target: [pricingGroupSites.siteId],
              set: { pricingGroupId: body.pricingGroupId, createdAt: new Date() },
            })
            .returning(),
        );
      } catch (err) {
        if (err instanceof SiteLimitedGroupError) {
          await reply.status(409).send(SITE_LIMITED_GROUP_REPLY);
          return;
        }
        // The pre-checks are non-transactional, so the pricing group can be
        // deleted between the check and this INSERT. Map the FK violation
        // to the same 404 the pre-check would have produced.
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
          await reply
            .status(404)
            .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
          return;
        }
        throw err;
      }
      await writeAudit(
        { table: pricingAssignmentAuditLog, idColumn: 'pricing_assignment_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: previous == null ? 'created' : 'updated',
          ...getAuditActor(request),
          before:
            previous == null
              ? null
              : { scope: 'site', siteId: id, pricingGroupId: previous.pricingGroupId },
          after: { scope: 'site', siteId: id, pricingGroupId: body.pricingGroupId },
        },
        db,
        request.log,
      );
      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'pricing_assignment_changed',
          ...getAuditActor(request),
          before: previous == null ? null : { pricingGroupId: previous.pricingGroupId },
          after: { pricingGroupId: body.pricingGroupId },
        },
        db,
        request.log,
      );
      await publishPricingChanged({
        pricingGroupId: body.pricingGroupId,
        action: 'assignment.changed',
        siteId: id,
      });
      await reply.status(201).send(record);
    },
  );

  app.delete(
    '/sites/:id/pricing-groups/:pricingGroupId',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Remove a pricing group from a site',
        operationId: 'removeSitePricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(sitePricingGroupParams),
        response: {
          200: itemResponse(sitePricingGroupRecordItem),
          404: errorWith('Site or pricing assignment not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.PRICING_ASSIGNMENT_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, pricingGroupId } = request.params as z.infer<typeof sitePricingGroupParams>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const [record] = await db
        .delete(pricingGroupSites)
        .where(
          and(
            eq(pricingGroupSites.siteId, id),
            eq(pricingGroupSites.pricingGroupId, pricingGroupId),
          ),
        )
        .returning();
      if (record == null) {
        await reply.status(404).send({
          error: 'Pricing group not found for site',
          code: 'PRICING_ASSIGNMENT_NOT_FOUND',
        });
        return;
      }
      await writeAudit(
        { table: pricingAssignmentAuditLog, idColumn: 'pricing_assignment_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'deleted',
          ...getAuditActor(request),
          before: { scope: 'site', siteId: id, pricingGroupId },
        },
        db,
        request.log,
      );
      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'pricing_assignment_changed',
          ...getAuditActor(request),
          before: { pricingGroupId },
        },
        db,
        request.log,
      );
      await publishPricingChanged({ pricingGroupId, action: 'assignment.changed', siteId: id });
      return record;
    },
  );

  // Free vend toggle
  const freeVendBody = z.object({
    enabled: z.boolean().describe('Enable or disable free vend mode for this site'),
  });

  const freeVendResponse = z
    .object({
      success: z.boolean().describe('True when the free vend toggle was applied successfully'),
      pushId21: z
        .string()
        .optional()
        .describe(
          'Identifier of the OCPP 2.1 config push (free vend on, or the authorization restore when off) for stations at the site, empty when no online station got one',
        ),
      pushId16: z
        .string()
        .optional()
        .describe(
          'Identifier of the OCPP 1.6 config push (free vend on, or the authorization restore when off) for stations at the site, empty when no online station got one',
        ),
    })
    .loose();

  app.post(
    '/sites/:id/free-vend',
    {
      // Free vend stops payment at the site: payments:write too.
      onRequest: [authorize('sites:write', 'payments:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Toggle free vend mode for a site',
        description:
          'Needs sites:write and payments:write. A site-restricted user cannot turn it on at a site with a platform fee (403). On: creates the free vend config templates when missing and pushes them to the online stations of the site. When the site was off, the values the stations report then (2.1 TxCtrlr.TxStartPoint, 1.6 LocalPreAuthorize and LocalAuthorizeOffline) are kept in the restore templates. Off: pushes the restore templates, which turn authorization back on (2.1 AuthCtrlr.Enabled true, 1.6 AllowOfflineTxForUnknownId false). A value no station reported restores to PowerPathClosed (2.1), LocalPreAuthorize false and LocalAuthorizeOffline true (1.6). pushId21 and pushId16 name the config pushes.',
        operationId: 'toggleSiteFreeVend',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(freeVendBody),
        response: {
          200: itemResponse(freeVendResponse),
          403: errorWith('Free vend at a site with a platform fee needs access to every site', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { enabled } = request.body as z.infer<typeof freeVendBody>;
      const { userId } = request.user as JwtPayload;

      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const [site] = await db.select().from(sites).where(eq(sites.id, id));
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      // Free vend zeroes the platform fee of the site's charges, which only a
      // user with access to every site changes: a site-restricted
      // user cannot turn it on while the site has a platform fee.
      if (enabled && siteIds != null && (await getPlatformFeePercent(id)) > 0) {
        await reply.status(403).send({
          error:
            'Only a user with access to every site turns on free vend at a site with a platform fee',
          code: 'INSUFFICIENT_PERMISSIONS',
        });
        return;
      }

      const { pushId21, pushId16 } = await setSiteFreeVend(
        site,
        enabled,
        getAuditActor(request),
        request.log,
      );
      return { success: true, pushId21, pushId16 };
    },
  );

  // --- Carbon Region ---

  const carbonRegionResponse = z
    .object({
      regionCode: z
        .string()
        .nullable()
        .describe('Carbon intensity region code assigned to the site, or null if unset'),
      regionName: z
        .string()
        .nullable()
        .describe('Human-readable name of the carbon intensity region'),
      carbonIntensityKgPerKwh: z
        .string()
        .nullable()
        .describe(
          'Carbon intensity for this region in kilograms of CO2 per kilowatt-hour, as string for precision',
        ),
    })
    .loose();

  const carbonRegionBody = z.object({
    regionCode: z.string().nullable().describe('Carbon intensity region code, or null to clear'),
  });

  app.get(
    '/sites/:id/carbon-region',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get carbon region for a site',
        operationId: 'getSiteCarbonRegion',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        response: {
          200: itemResponse(carbonRegionResponse),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const userSiteIds = await getUserSiteIds(userId);
      if (!siteInScope(userSiteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const [site] = await db
        .select({ carbonRegionCode: sites.carbonRegionCode })
        .from(sites)
        .where(eq(sites.id, id))
        .limit(1);
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      if (site.carbonRegionCode == null) {
        return { regionCode: null, regionName: null, carbonIntensityKgPerKwh: null };
      }
      const [factor] = await db
        .select()
        .from(carbonIntensityFactors)
        .where(eq(carbonIntensityFactors.regionCode, site.carbonRegionCode))
        .limit(1);
      return {
        regionCode: site.carbonRegionCode,
        regionName: factor?.regionName ?? null,
        carbonIntensityKgPerKwh: factor?.carbonIntensityKgPerKwh ?? null,
      };
    },
  );

  app.put(
    '/sites/:id/carbon-region',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Set carbon region for a site',
        operationId: 'updateSiteCarbonRegion',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(carbonRegionBody),
        response: {
          200: successResponse,
          400: errorWith('Invalid region code', [ERROR_CODES.INVALID_REGION_CODE]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { regionCode } = request.body as z.infer<typeof carbonRegionBody>;
      const { userId } = request.user as JwtPayload;
      const userSiteIds = await getUserSiteIds(userId);
      if (!siteInScope(userSiteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const [site] = await db.select().from(sites).where(eq(sites.id, id)).limit(1);
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      if (regionCode != null) {
        const [factor] = await db
          .select({ id: carbonIntensityFactors.id })
          .from(carbonIntensityFactors)
          .where(eq(carbonIntensityFactors.regionCode, regionCode))
          .limit(1);
        if (factor == null) {
          await reply
            .status(400)
            .send({ error: 'Invalid region code', code: 'INVALID_REGION_CODE' });
          return;
        }
      }
      const [updated] = await db
        .update(sites)
        .set({ carbonRegionCode: regionCode, updatedAt: new Date() })
        .where(eq(sites.id, id))
        .returning();
      const actor = getAuditActor(request);
      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        {
          entityId: site.id,
          entityIdSnapshot: site.id,
          action: 'updated',
          ...actor,
          before: site,
          after: updated ?? site,
          notes: 'carbon-region updated',
        },
        db,
        request.log,
      );
      announceSiteChanged(site.id);
      return { success: true };
    },
  );

  const electricityRateItem = z
    .object({
      id: z.number().int().describe('Rate period ID'),
      siteId: z.string().describe('Site ID'),
      name: z.string().describe('Rate period name'),
      ratePerKwh: z.number().describe('Wholesale electricity rate per kWh in the company currency'),
      restrictions: z
        .record(z.string(), z.unknown())
        .nullable()
        .describe(
          'When the period applies (timeRange/daysOfWeek/dateRange), or null for the default flat rate',
        ),
      priority: z.number().int().describe('Resolution priority derived from the restriction shape'),
      isDefault: z.boolean().describe('True for the flat-rate fallback period'),
    })
    .loose();

  const electricityRateBody = z.object({
    name: z.string().min(1).max(100).describe('Rate period name'),
    ratePerKwh: z
      .number()
      .nonnegative()
      .max(9999.999999)
      .describe(
        'Wholesale electricity rate per kWh in the company currency (major units, up to 6 decimals)',
      ),
    restrictions: electricityRateRestrictionsSchema
      .nullable()
      .optional()
      .describe('When the period applies, or null/omitted for the default flat rate'),
  });

  // A field left out keeps its stored value, so a client sends only what its user
  // edited and never puts back a price another user changed meanwhile.
  const updateElectricityRateBody = electricityRateBody.partial().extend({
    restrictions: electricityRateRestrictionsSchema
      .nullable()
      .optional()
      .describe('When the period applies; null for the default flat rate, left out: unchanged'),
  });

  // Rate periods by priority (the order the cost rule tries them in).
  const electricityRateListQuery = paginationQuery.pick({ page: true, limit: true });
  const electricityRateListResponse = itemResponse(
    z
      .object({
        data: z.array(electricityRateItem).describe('Rate periods of the page'),
        total: z.number().int().describe('Rate periods of the site in all pages'),
        hasDefault: z.boolean().describe('Whether a rate period of the site is the default'),
      })
      .loose(),
  );

  const electricityRateParams = z.object({
    id: ID_PARAMS.siteId.describe('Site ID'),
    periodId: z.coerce.number().int().describe('Electricity rate period ID'),
  });

  app.get(
    '/sites/:id/electricity-rates',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'List electricity rate periods for a site',
        description:
          'Rate periods by priority, highest first, a page at a time. `hasDefault` says whether any period of the site is the default.',
        operationId: 'listSiteElectricityRates',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(electricityRateListQuery),
        response: {
          200: electricityRateListResponse,
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { page, limit } = request.query as z.infer<typeof electricityRateListQuery>;
      const { userId } = request.user as JwtPayload;
      const userSiteIds = await getUserSiteIds(userId);
      if (!siteInScope(userSiteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const where = eq(siteElectricityRatePeriods.siteId, id);
      const [rows, totals] = await Promise.all([
        db
          .select()
          .from(siteElectricityRatePeriods)
          .where(where)
          .orderBy(desc(siteElectricityRatePeriods.priority), desc(siteElectricityRatePeriods.id))
          .limit(limit)
          .offset((page - 1) * limit),
        db
          .select({
            total: count(),
            defaults: sql<number>`count(*) FILTER (WHERE ${siteElectricityRatePeriods.isDefault})::int`,
          })
          .from(siteElectricityRatePeriods)
          .where(where),
      ]);
      return {
        data: rows.map((row) => ({
          id: row.id,
          siteId: row.siteId,
          name: row.name,
          ratePerKwh: parseFloat(row.ratePerKwh),
          restrictions: row.restrictions as Record<string, unknown> | null,
          priority: row.priority,
          isDefault: row.isDefault,
        })),
        total: totals[0]?.total ?? 0,
        hasDefault: (totals[0]?.defaults ?? 0) > 0,
      };
    },
  );

  app.post(
    '/sites/:id/electricity-rates',
    {
      onRequest: [authorize('sites:write')],
      onResponse: [replanSiteAfterWrite('electricity_rate_changed', 'id')],
      schema: {
        tags: ['Sites'],
        summary: 'Create an electricity rate period for a site',
        operationId: 'createSiteElectricityRate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(electricityRateBody),
        response: {
          201: itemResponse(electricityRateItem),
          400: errorWith('Invalid rate restrictions', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const body = request.body as z.infer<typeof electricityRateBody>;
      const { userId } = request.user as JwtPayload;
      const userSiteIds = await getUserSiteIds(userId);
      if (!siteInScope(userSiteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const restrictions = (body.restrictions ?? null) as ElectricityRatePeriodRestrictions | null;
      const parsedRestrictions = electricityRateRestrictionsSchema
        .nullable()
        .safeParse(restrictions);
      if (!parsedRestrictions.success) {
        await reply
          .status(400)
          .send({ error: 'Invalid rate restrictions', code: 'VALIDATION_ERROR' });
        return;
      }
      const [site] = await db.select({ id: sites.id }).from(sites).where(eq(sites.id, id)).limit(1);
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const [created] = await db
        .insert(siteElectricityRatePeriods)
        .values({
          siteId: id,
          name: body.name,
          ratePerKwh: String(body.ratePerKwh),
          restrictions,
          priority: deriveElectricityRatePriority(restrictions),
          isDefault: restrictions == null,
        })
        .returning();
      if (created == null) {
        throw new Error('Electricity rate insert returned no row');
      }
      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'electricity_rates_changed',
          ...getAuditActor(request),
          before: null,
          after: { electricityRate: created },
          notes: `electricity rate created: ${created.name}`,
        },
        db,
        request.log,
      );
      await reply.status(201).send({
        id: created.id,
        siteId: created.siteId,
        name: created.name,
        ratePerKwh: parseFloat(created.ratePerKwh),
        restrictions: created.restrictions as Record<string, unknown> | null,
        priority: created.priority,
        isDefault: created.isDefault,
      });
    },
  );

  app.patch(
    '/sites/:id/electricity-rates/:periodId',
    {
      onRequest: [authorize('sites:write')],
      onResponse: [replanSiteAfterWrite('electricity_rate_changed', 'id')],
      schema: {
        tags: ['Sites'],
        summary: 'Update an electricity rate period',
        description: 'Changes the fields sent; a field left out keeps its value.',
        operationId: 'updateSiteElectricityRate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(electricityRateParams),
        body: zodSchema(updateElectricityRateBody),
        response: {
          200: itemResponse(electricityRateItem),
          400: errorWith('Invalid rate restrictions', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Electricity rate not found', [ERROR_CODES.ELECTRICITY_RATE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, periodId } = request.params as z.infer<typeof electricityRateParams>;
      const body = request.body as z.infer<typeof updateElectricityRateBody>;
      const { userId } = request.user as JwtPayload;
      const userSiteIds = await getUserSiteIds(userId);
      if (!siteInScope(userSiteIds, id)) {
        await reply
          .status(404)
          .send({ error: 'Electricity rate not found', code: 'ELECTRICITY_RATE_NOT_FOUND' });
        return;
      }
      const restrictions = (body.restrictions ?? null) as ElectricityRatePeriodRestrictions | null;
      const parsedRestrictions = electricityRateRestrictionsSchema
        .nullable()
        .safeParse(restrictions);
      if (!parsedRestrictions.success) {
        await reply
          .status(400)
          .send({ error: 'Invalid rate restrictions', code: 'VALIDATION_ERROR' });
        return;
      }
      const ofSite = and(
        eq(siteElectricityRatePeriods.id, periodId),
        eq(siteElectricityRatePeriods.siteId, id),
      );
      // Read under the lock of the write: the audit row never names a change of somebody else.
      const saved = await db.transaction(async (tx) => {
        const [previous] = await tx
          .select()
          .from(siteElectricityRatePeriods)
          .where(ofSite)
          .for('update');
        if (previous == null) return null;
        const [updated] = await tx
          .update(siteElectricityRatePeriods)
          .set({
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.ratePerKwh !== undefined ? { ratePerKwh: String(body.ratePerKwh) } : {}),
            ...(body.restrictions !== undefined
              ? {
                  restrictions,
                  priority: deriveElectricityRatePriority(restrictions),
                  isDefault: restrictions == null,
                }
              : {}),
            updatedAt: new Date(),
          })
          .where(ofSite)
          .returning();
        return updated == null ? null : { previous, updated };
      });
      if (saved == null) {
        await reply
          .status(404)
          .send({ error: 'Electricity rate not found', code: 'ELECTRICITY_RATE_NOT_FOUND' });
        return;
      }
      const { previous, updated } = saved;
      const rateChange = changedFields(previous, updated);
      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'electricity_rates_changed',
          ...getAuditActor(request),
          before: { electricityRateId: updated.id, ...rateChange.before },
          after: { electricityRateId: updated.id, ...rateChange.after },
          notes: `electricity rate updated: ${updated.name}`,
        },
        db,
        request.log,
      );
      return {
        id: updated.id,
        siteId: updated.siteId,
        name: updated.name,
        ratePerKwh: parseFloat(updated.ratePerKwh),
        restrictions: updated.restrictions as Record<string, unknown> | null,
        priority: updated.priority,
        isDefault: updated.isDefault,
      };
    },
  );

  app.delete(
    '/sites/:id/electricity-rates/:periodId',
    {
      onRequest: [authorize('sites:write')],
      onResponse: [replanSiteAfterWrite('electricity_rate_changed', 'id')],
      schema: {
        tags: ['Sites'],
        summary: 'Delete an electricity rate period',
        operationId: 'deleteSiteElectricityRate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(electricityRateParams),
        response: {
          200: successResponse,
          404: errorWith('Electricity rate not found', [ERROR_CODES.ELECTRICITY_RATE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, periodId } = request.params as z.infer<typeof electricityRateParams>;
      const { userId } = request.user as JwtPayload;
      const userSiteIds = await getUserSiteIds(userId);
      if (!siteInScope(userSiteIds, id)) {
        await reply
          .status(404)
          .send({ error: 'Electricity rate not found', code: 'ELECTRICITY_RATE_NOT_FOUND' });
        return;
      }
      const [deleted] = await db
        .delete(siteElectricityRatePeriods)
        .where(
          and(
            eq(siteElectricityRatePeriods.id, periodId),
            eq(siteElectricityRatePeriods.siteId, id),
          ),
        )
        .returning();
      if (deleted == null) {
        await reply
          .status(404)
          .send({ error: 'Electricity rate not found', code: 'ELECTRICITY_RATE_NOT_FOUND' });
        return;
      }
      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'electricity_rates_changed',
          ...getAuditActor(request),
          before: { electricityRate: deleted },
          after: null,
          notes: `electricity rate deleted: ${deleted.name}`,
        },
        db,
        request.log,
      );
      return { success: true };
    },
  );

  const recalculateElectricityCostResponse = z
    .object({
      updated: z
        .number()
        .int()
        .min(0)
        .describe('Sessions that got an electricity cost from this request'),
      remaining: z
        .number()
        .int()
        .min(0)
        .describe(
          'Billed sessions at the site still without an electricity cost: not read yet (see next), or no rate period covers their charging time',
        ),
      next: z
        .string()
        .nullable()
        .describe(
          'Where the next request goes on (after), null when every session was read. One request reads at most 1000 sessions',
        ),
    })
    .loose();

  const storedCostDays = {
    from: z.iso.date().describe('First day, YYYY-MM-DD in the site timezone, by session start'),
    to: z.iso.date().describe('Last day, included'),
  };

  /** The site and its period, or null after a 404 or 400 reply. */
  async function storedCostScope(
    request: FastifyRequest,
    reply: FastifyReply,
    days: { from: string; to: string },
  ): Promise<{ id: string; period: ElectricityCostPeriod } | null> {
    const { id } = request.params as z.infer<typeof siteParams>;
    const { userId } = request.user as JwtPayload;
    const [site] = siteInScope(await getUserSiteIds(userId), id)
      ? await db.select({ timezone: sites.timezone }).from(sites).where(eq(sites.id, id)).limit(1)
      : [];
    if (site == null) {
      await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
      return null;
    }
    if (days.from > days.to) {
      await reply.status(400).send({
        error: '"from" date must be on or before "to" date',
        code: 'VALIDATION_ERROR',
      });
      return null;
    }
    const { startsAt, endsAt } = zonedDayRange(days.from, days.to, site.timezone);
    return { id, period: { since: startsAt, until: endsAt } };
  }

  app.get(
    '/sites/:id/electricity-cost/stored',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Count the stored electricity costs of a period',
        description: 'What a replacement of the stored electricity costs would look at.',
        operationId: 'countSiteStoredElectricityCosts',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(z.object(storedCostDays)),
        response: {
          200: itemResponse(
            z
              .object({
                sessions: z.number().int().min(0).describe('Sessions with a stored cost'),
              })
              .loose(),
          ),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const scope = await storedCostScope(
        request,
        reply,
        request.query as { from: string; to: string },
      );
      if (scope == null) return;
      return {
        sessions: await countStoredElectricityCosts(
          scope.id,
          await getCompanyCurrency(),
          scope.period,
        ),
      };
    },
  );

  const replaceStoredCostsBody = z.object({
    ...storedCostDays,
    after: ID_PARAMS.sessionId.optional().describe('The next value of the reply before'),
  });

  app.post(
    '/sites/:id/electricity-cost/replace',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Replace stored electricity costs of a period',
        description:
          "Calculates the stored electricity cost of the site's sessions started in the period again, from the site's current rate periods, and replaces it. Figures of closed months change. No other field of a session changes. A cost that cannot be calculated again stays. One request reads at most 1000 sessions: send the request again with after set to next until next is null.",
        operationId: 'replaceSiteElectricityCosts',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(replaceStoredCostsBody),
        response: {
          200: itemResponse(
            z
              .object({
                replaced: z.number().int().min(0).describe('Stored costs that changed'),
                kept: z
                  .number()
                  .int()
                  .min(0)
                  .describe(
                    'Costs left as they were: no rate covers the session, or the rate changed during it and some of its meter readings may be gone',
                  ),
                next: z
                  .string()
                  .nullable()
                  .describe('Where the next request goes on, null when the period is done'),
              })
              .loose(),
          ),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof replaceStoredCostsBody>;
      const scope = await storedCostScope(request, reply, body);
      if (scope == null) return;
      const { id, period } = scope;
      const result = await replaceSiteElectricityCosts(id, {
        companyCurrency: await getCompanyCurrency(),
        period,
        after: body.after,
        audit: (tx, { replaced, centsBefore, centsAfter }) =>
          insertAudits(tx, { table: siteAuditLog, idColumn: 'site_id' }, [
            {
              entityId: id,
              entityIdSnapshot: id,
              action: 'updated',
              ...getAuditActor(request),
              before: { electricityCostCents: centsBefore },
              after: { electricityCostCents: centsAfter },
              facts: { from: body.from, to: body.to, electricityCostsReplaced: replaced },
              notes: 'stored electricity costs replaced',
            },
          ]),
      });
      return { replaced: result.replaced, kept: result.kept, next: result.next };
    },
  );

  const recalculateCostsBody = z
    .object({
      after: ID_PARAMS.sessionId.optional().describe('The next value of the reply before'),
    })
    .nullish();

  app.post(
    '/sites/:id/electricity-cost/recalculate',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Fill missing electricity costs from the site rates',
        description:
          "Computes the electricity cost of the site's billed sessions in the company currency that delivered energy and have none, from the site's current rate periods, as session end does. Never overwrites a cost, so it is safe to repeat. One request reads at most 1000 sessions: send it again with after set to next until next is null.",
        operationId: 'recalculateSiteElectricityCost',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(recalculateCostsBody),
        response: {
          200: itemResponse(recalculateElectricityCostResponse),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const userSiteIds = await getUserSiteIds(userId);
      if (!siteInScope(userSiteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const [site] = await db.select({ id: sites.id }).from(sites).where(eq(sites.id, id)).limit(1);
      if (site == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const body = request.body as z.infer<typeof recalculateCostsBody>;
      const { before, updated, remaining, next } = await recalculateSiteElectricityCost(id, {
        companyCurrency: await getCompanyCurrency(),
        after: body?.after,
      });
      if (updated > 0) {
        await writeAudit(
          { table: siteAuditLog, idColumn: 'site_id' },
          {
            entityId: id,
            entityIdSnapshot: id,
            action: 'updated',
            ...getAuditActor(request),
            before: { sessionsWithoutElectricityCost: before },
            after: { sessionsWithoutElectricityCost: remaining },
            facts: { electricityCostsFilled: updated },
            notes: 'electricity cost recalculated',
          },
          db,
          request.log,
        );
      }
      return { updated, remaining, next };
    },
  );
}
