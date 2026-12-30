// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { certificateSignIn } from '@evtivity/services/certificate-install';
import { offeredPasswordOf } from '@evtivity/services/station-security-state';
import { roundedUtilization } from '@evtivity/lib/utilization';
import {
  REMOVAL_BLOCKING_STATUSES,
  STATION_STATUSES,
  isStatusIn,
} from '@evtivity/lib/charger-status';
import { stationStackLevelUnknown } from '../lib/station-stack-level.js';
import { hideInvisibleUsers } from '../lib/user-management-scope.js';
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
import { randomUUID, X509Certificate } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { hash } from 'argon2';
import {
  eq,
  or,
  ilike,
  and,
  sql,
  gte,
  lt,
  desc,
  count,
  inArray,
  isNotNull,
  isNull,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { containsPattern } from '../lib/like-pattern.js';
import { STATION_IDENTITY } from '@evtivity/lib/station-identity';
import { readStationFaults } from '../lib/station-faults.js';
import { stationIdMatches } from '../lib/station-id-search.js';
import {
  db,
  client,
  writeAudit,
  setStationUsesUnits,
  stationUnitsFeatureOnInTx,
  recordRemovedOcpiEvses,
  stationAuditLog,
  sessionAuditLog,
  getCompanyCurrency,
  setStationDisabled,
  pgErrorCode,
  PG_UNIQUE_VIOLATION,
  PG_FOREIGN_KEY_VIOLATION,
  toDate,
  STATION_INSIGHT_SUPPRESSION_SOURCES,
  stationInsightsOperatorSuppressedSql,
  stationInsightsSuppressedSql,
  stationInsightSuppressionSourcesSql,
  stationUnderActiveMaintenanceSql,
  isOperatorStation,
  isLocalControllerEnabled,
  dataPlanSourceSql,
  effectiveDataPlanSql,
  readStationDataPlans,
  markStationMoved,
  markSitePlanStale,
} from '@evtivity/database';
import { portOutageCtes, roundedUptime } from '@evtivity/services/port-outages';
import type { StationInsightSuppressionSource } from '@evtivity/database';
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
import {
  sessionVehicleShape,
  sessionVehicleColumns,
  withVehicleCapture,
} from '../lib/session-list-columns.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { AI_INSIGHT_SCOPE_REASONS } from '@evtivity/lib/ai-insights';
import { SECURITY_SEVERITIES } from '@evtivity/lib/security-severity';
import {
  isOutsideAiInsightScope,
  stationAiInsightsScopeStatus,
} from '../services/ai-insight-scope.service.js';
import { auditStationChange } from '../lib/station-audit.js';
import { stationUnitsFeatureOffError } from '../lib/station-units-feature.js';
import {
  offlineViaLocalControllerField,
  stationBadgeSelect,
  stationListShape,
  stationUnitSummarySelect,
} from '../lib/station-list-columns.js';
import {
  ReportedFieldLockedError,
  reportedFieldChange,
  type ReportedStationField,
} from '../lib/station-reported-fields.js';
import {
  assertNotLimitCheckProfileId,
  assertTemplateProfileIdAllowed,
  assertProfileIdAllowed,
  loadManagedStationIds,
  maxExternalConstraintsIds,
} from '../lib/charging-profile-id.js';
import {
  loadManagementProfileConflict,
  templateProfilePayload,
} from '../lib/load-management-profile-conflict.js';
import {
  clearProfileSlotBeforePush,
  pushFailureInfo,
  stationAnswered,
  type SlotClear,
} from '../lib/charging-profile-push.js';
import {
  templateProblemReply,
  templateStateProblem,
} from '../lib/charging-profile-template-rules.js';
import { requestSessionEnd } from '../lib/session-end.js';
import { publishPricingChanged } from '../lib/pricing-events.js';
import { requestStationMessageRepush } from '@evtivity/services/station-message.service';
import { applyStationSiteMove } from '@evtivity/services/maintenance.service';
import {
  enterStationIccid,
  handOffStationSimOnSiteMove,
  stationsAffectedByIccidEntry,
} from '@evtivity/services/sim-inventory.service';
import {
  changeStationDataPlan,
  pushStationDataPlanChanges,
  snapshotStationDataPlans,
} from '@evtivity/services/station-data-plan.service';
import { isSimFeatureOn, readSimSettings } from '../lib/sim.js';
import { pricingGroupExists } from '../lib/pricing-group-lookup.js';
import { listStationMessageLog } from '../lib/station-message-log.js';
import { hiddenOcppLogActions } from '../lib/ocpp-log-visibility.js';
import { inStationLogWindow, laterBound, stationLogSince } from '../lib/station-log-window.js';
import { ocppPayloadRedaction } from '../lib/ocpp-log-redaction.js';
import {
  chargingStations,
  evses,
  connectors,
  stationUnits,
  chargingSessions,
  drivers,
  meterValues,
  sites,
  vendors,
  stationCertificates,
  pricingGroupStations,
  pricingGroups,
  securityEvents,
  stationEvents,
  stationConfigurations,
  firmwareUpdates,
  firmwareCampaigns,
  chargingProfiles,
  evChargingNeeds,
  evChargingSchedules,
  variableMonitoringRules,
  eventAlerts,
  chargingProfileTemplates,
  guestSessions,
  vehicles,
  pricingAssignmentAuditLog,
} from '@evtivity/database';
import { parseZodRequest, zodSchema } from '../lib/zod-schema.js';
import { assertWholePosition, coordinateField } from '../lib/coordinate-field.js';
import { sessionListSort } from '../lib/sorts/session-list-sort.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { certificatesOnly } from '../lib/certificate-only.js';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  successResponse,
  paginatedResponse,
  itemResponse,
  arrayResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { sessionCurrencySql } from '@evtivity/services/company-currency';
import {
  itemProfitCents,
  queryRevenue,
  queryRevenueTotal,
  revenueItem,
  revenueAtSites,
} from '@evtivity/services/session-revenue';
import { ERROR_CODES, ERROR_MESSAGES } from '../lib/error-codes.generated.js';
import {
  getUserSiteIds,
  checkStationSiteAccess,
  isAllSiteUser,
  userCanAccessSite,
} from '../lib/site-access.js';
import { circuitIdAfterSiteChange } from '../lib/station-circuit.js';
import { siteInScope } from '../lib/site-scope.js';
import {
  findScopedConfigTemplate,
  findScopedChargingProfileTemplate,
  chargingProfileTemplateInScopeSql,
  isRestrictedCompanyWideWrite,
  TEMPLATE_NOT_FOUND,
} from '../lib/fleet-operation-scope.js';
import { dateRangeQuery, fillDates, resolveCalendarRange } from '../lib/date-range.js';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import {
  announceMonitoringRulesChange,
  insertPendingMonitorRule,
  monitorClearOutcome,
  monitorSetOutcome,
  setMonitoringDataItem,
} from '@evtivity/services/variable-monitoring';
import { sendStatusCheckError, triggerAndWaitForStatus } from '../lib/station-status-check.js';
import {
  buildDerivedStatusSubquery,
  buildStatusReasonSubquery,
} from '@evtivity/services/station-derived-status';
import { buildUnderMaintenanceSubquery } from '../lib/station-maintenance-flag.js';
import { stationListSort } from '../lib/sorts/station-list-sort.js';
import { stationVariableListSort } from '../lib/sorts/station-variable-list-sort.js';
import { stationFirmwareListSort } from '../lib/sorts/station-firmware-list-sort.js';
import { stationChargingProfileListSort } from '../lib/sorts/station-charging-profile-list-sort.js';
import { evChargingScheduleListSort } from '../lib/sorts/ev-charging-schedule-list-sort.js';
import { monitoringRuleListSort } from '../lib/sorts/monitoring-rule-list-sort.js';
import {
  resumeStationAiInsights,
  suppressStationAiInsights,
} from '../services/station-ai-insights.service.js';
import {
  enableCssPair,
  disableCssPair,
  mirrorCssConnectors,
  removeCssConnectors,
} from '../lib/css-pairing.js';
import { sendAvailabilityCommand } from '@evtivity/services/availability-command';
import { loadCoveredStations } from '@evtivity/services/maintenance-finish';
import { publishStationStatusChanged } from '../lib/station-status-events.js';
import { publishOcpiLocationPush, publishOcpiStationSiteMove } from '../lib/ocpi-location-push.js';
import {
  changeSecurityProfile,
  acceptOnlyOldPassword,
  changeStationPassword,
  rotateStationPassword,
} from '../services/station-security.service.js';
import { confirmRealStation } from '../services/station-simulator.service.js';
import { markStationLocalAuthListsChanged } from '../services/token.service.js';
import {
  retireEvse,
  restoreEvse,
  retireConnector,
  restoreConnector,
} from '../services/station-evse-retire.service.js';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import { createStationConfigTemplate } from '../lib/station-config-template.js';
import { config } from '../lib/config.js';
import {
  blockStation,
  changeStationOnboarding,
  deleteUnusedStation,
  stationDeletableSql,
  type OnboardedStation,
  type OnboardingTransition,
} from '../services/station-onboarding.service.js';
import {
  publishOcppCommand,
  STATION_PASSWORD_HASH_OPTIONS,
  validateStationPassword,
  CLEARABLE_PROFILE_PURPOSES,
  OCPP_PROTOCOLS,
  OCPP201_NETWORK_INTERFACES,
  isOcpp2x,
  isOcpp21,
  OCPP21_ONLY_MONITOR_TYPES,
  OCPP21_ONLY_PROFILE_PURPOSES,
  CHARGING_KINDS,
  OPERATOR_CONNECTOR_TYPES,
  DATA_PLANS,
  DATA_PLAN_SOURCES,
  escapeLikePattern,
  CONNECTOR_MAX_POWER_REQUIRED_MESSAGE,
  connectorNeedsMaxPower,
  AppError,
} from '@evtivity/lib';
import { ocppVersionMismatchReason } from '../lib/ocpp-version-mismatch.js';
import {
  sendCommandFailure,
  stationChangeTimeoutResponse,
  stationTimeoutResponse,
} from '../lib/command-failure.js';
import {
  connectorCurrentAmpsSchema,
  connectorPowerKwSchema,
} from '../lib/connector-rating-schema.js';
import { findRatingRefusal } from '../lib/connector-ratings.js';
import {
  canReadMoney,
  maskMoneyFields,
  METRICS_MONEY_FIELDS,
  REVENUE_HISTORY_MONEY_FIELDS,
} from '../lib/money-visibility.js';
import { authorize, authorizeStationWrite, requestHasPermission } from '../middleware/rbac.js';
import { sessionsAtSites } from '../lib/session-site-scope.js';
import { refuseSecurityProfileChange } from '../lib/security-profile-permission.js';
import { refuseConfirmedSimChange, SIM_CHANGE_PERMISSION } from '../lib/sim-change-permission.js';
import { ocppCommandRoutePermissions } from '@evtivity/lib/ocpp-command-permissions';
import {
  assertNoBootOwnedVariables,
  assertNoCredentialVariables,
} from '../lib/station-credential-guard.js';
import { invalidateStationSiteCaches } from '../lib/station-site-invalidation.js';
import { isTaken, setVariableTarget, unansweredVariables } from '@evtivity/services/config-push';
import type { ConfigPushVariable } from '@evtivity/services/config-push';
import { templateRefusalDetails } from './config-templates.js';
import { chargingProfileOcpp201Refusal } from '../lib/template-protocols.js';
import { meterMinuteSeries } from '../lib/meter-minute-series.js';
import type { JwtPayload } from '../plugins/auth.js';

// Who entered a station's ICCID: kept for the SIM attach, never in a station reply.
const ICCID_ORIGIN_KEYS = new Set(['iccidSource', 'iccidEnteredBy', 'iccidEnteredWithAllSites']);

// A station can be placed in a site only when the site exists: an unknown id
// would fail the foreign key with a 500. No site (null or undefined) is valid.
async function siteExists(siteId: string | null | undefined): Promise<boolean> {
  if (siteId == null) return true;
  const [row] = await db.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId));
  return row != null;
}

// An EVSE or connector that sessions, reservations or meter values refer to
// is kept: deleting it would fail their foreign keys.
/** Only a user with access to every site has stations without a site. */
const STATION_SITE_REQUIRED = {
  error: 'Only a user with access to every site can have a station without a site',
  code: 'STATION_SITE_REQUIRED',
} as const;

const EVSE_HAS_HISTORY = {
  error: 'The EVSE or connector has charging history and cannot be deleted. Retire it instead.',
  code: 'EVSE_HAS_HISTORY',
} as const;

const stationParams = z.object({
  id: ID_PARAMS.stationId.describe('Station ID'),
});

const stationPricingGroupItem = z
  .object({
    id: z.string().describe('Pricing group identifier'),
    name: z.string().describe('Pricing group display name'),
    description: z
      .string()
      .nullable()
      .describe('Operator-provided description of the pricing group'),
    isDefault: z
      .boolean()
      .describe('Whether this is the default pricing group used when no other group matches'),
    tariffCount: z.number().describe('Number of tariffs configured under this pricing group'),
  })
  .loose();

const stationPricingGroupRecordItem = z
  .object({
    stationId: z.string().describe('Internal station identifier (nanoid)'),
    pricingGroupId: z.string().describe('Pricing group identifier assigned to the station'),
  })
  .loose();

const addStationPricingGroupBody = z.object({
  pricingGroupId: ID_PARAMS.pricingGroupId.describe('Pricing group ID to assign to the station'),
});

const stationPricingGroupParams = z.object({
  id: ID_PARAMS.stationId.describe('Station ID'),
  pricingGroupId: ID_PARAMS.pricingGroupId.describe('Pricing group ID'),
});

const stationMeterValueItem = z
  .object({
    id: z.number().describe('Meter value row ID'),
    timestamp: z.coerce.date().describe('Timestamp when the meter sample was taken on the station'),
    measurand: z
      .string()
      .nullable()
      .describe('OCPP measurand name (e.g., Energy.Active.Import.Register, Power.Active.Import)'),
    value: z.string().describe('Reported numeric value (stored as string to preserve precision)'),
    unit: z.string().nullable().describe('Unit of measure (e.g., Wh, W, A, V)'),
    phase: z
      .string()
      .nullable()
      .describe('Electrical phase the value applies to (L1, L2, L3, N, etc.)'),
    location: z
      .string()
      .nullable()
      .describe('Physical location of the meter (Body, Cable, EV, Inlet, Outlet)'),
    context: z
      .string()
      .nullable()
      .describe('Reading context (e.g., Sample.Periodic, Transaction.Begin, Transaction.End)'),
  })
  .loose();

const stationVariablesQuery = paginationQuery.extend({ ...stationVariableListSort.query });
const stationFirmwareHistoryQuery = paginationQuery.extend({ ...stationFirmwareListSort.query });
const stationChargingProfilesQuery = paginationQuery.extend({
  ...stationChargingProfileListSort.query,
});
const stationEvChargingSchedulesQuery = paginationQuery.extend({
  ...evChargingScheduleListSort.query,
});
const stationMonitoringRulesQuery = paginationQuery.extend({ ...monitoringRuleListSort.query });

const stationMeterValueQuery = paginationQuery.extend({
  measurand: z.string().optional().describe('Filter by measurand name'),
});

const stationListQuery = paginationQuery.extend(
  z.object({
    siteId: ID_PARAMS.siteId.optional().describe('Filter by site ID'),
    status: z.enum(STATION_STATUSES).optional().describe('Filter by derived station status'),
    onboardingStatus: z
      .enum(['pending', 'accepted', 'blocked'])
      .optional()
      .describe('Filter by onboarding status'),
    isOnline: z.enum(['true', 'false']).optional().describe('Filter by online/offline state'),
    isSimulator: z.enum(['true', 'false']).optional().describe('Filter by simulator flag'),
    aiInsights: z
      .enum(['in_scope', 'suppressed'])
      .optional()
      .describe(
        'Filter by AI insight scope: suppressed (by an operator on the station or its site, or by an active maintenance event) or in_scope',
      ),
    ...stationListSort.query,
  }).shape,
);

// OCPP passwordString, 16-40 characters (2.1 A00.FR.205). The 1.6 limit of 20
// is checked against the station's protocol by the station security service.
const stationPassword = z
  .string()
  .min(16)
  .max(40)
  .regex(/^[a-zA-Z0-9*\-_=:+|@.]+$/)
  .describe(
    'Basic Auth password: 16-40 characters (16-20 for OCPP 1.6) from a-z A-Z 0-9 * - _ = : + | @ .',
  );

const stationCoordinate = (axis: 'latitude' | 'longitude') =>
  coordinateField(axis)
    .nullable()
    .optional()
    .transform((v) => (v === '' ? null : v))
    .describe(`Station ${axis} in decimal degrees. Null or an empty string clears it`);
const stationPosition = z.object({
  latitude: stationCoordinate('latitude'),
  longitude: stationCoordinate('longitude'),
});

const createStationBody = z.object({
  stationId: z
    .string()
    .min(1)
    .regex(STATION_IDENTITY)
    .describe(
      'OCPP identity of the station, the last part of the address it connects to: 1 to 128 letters, digits and * - _ = : + | @ .',
    ),
  model: z.string().max(255).optional(),
  serialNumber: z.string().max(255).optional(),
  vendorId: ID_PARAMS.vendorId.optional().describe('Vendor ID'),
  siteId: ID_PARAMS.siteId.optional().describe('Site ID to assign the station to'),
  ocppProtocol: z
    .enum(OCPP_PROTOCOLS)
    .optional()
    .default('ocpp1.6')
    .describe('OCPP protocol version: ocpp1.6, ocpp2.0.1 or ocpp2.1 (defaults to ocpp1.6)'),
  securityProfile: z
    .number()
    .int()
    .min(0)
    .max(3)
    .optional()
    .describe('OCPP security profile (0=none, 1=basic auth, 2=TLS+basic auth, 3=mTLS)'),
  password: stationPassword.optional(),
  isSimulator: z.boolean().optional().describe('Whether this station is a simulator'),
  ...stationPosition.shape,
  usesUnits: z
    .boolean()
    .optional()
    .describe(
      'Uses Station Units: the station has several physical units (a master box and its extenders) whose EVSEs the operator groups. Default false. True answers 409 STATION_UNITS_FEATURE_OFF while the Enable Station Units setting (stationUnits.enabled) is off',
    ),
});

/** Nobody has installed or uploaded a certificate for a station that does not exist yet. */
const NEW_STATION_CERTIFICATE_MISSING = {
  error:
    'A new station has no certificate the CSMS knows, so security profile 3 would lock it out. Create it with another profile and install a certificate',
  code: 'STATION_CERTIFICATE_MISSING',
};

const updateStationBody = z.object({
  model: z
    .string()
    .max(255)
    .nullable()
    .optional()
    .describe(
      'Null removes it. Read-only once a BootNotification reported it: another value answers 409 STATION_REPORTED_FIELD_LOCKED',
    ),
  serialNumber: z
    .string()
    .max(255)
    .nullable()
    .optional()
    .describe(
      'Null removes it. Read-only once a BootNotification reported one: another value answers 409 STATION_REPORTED_FIELD_LOCKED. A station that booted without a serial number keeps it editable',
    ),
  availability: z
    .enum(['available', 'unavailable'])
    .optional()
    .describe(
      'Enable (available) or disable (unavailable) the station. Sends ChangeAvailability to the station. Faulted is computed, not set.',
    ),
  siteId: ID_PARAMS.siteId.nullable().optional().describe('Site ID to assign the station to'),
  securityProfile: z
    .number()
    .int()
    .min(0)
    .max(3)
    .optional()
    .describe('OCPP security profile (0=none, 1=basic auth, 2=TLS+basic auth, 3=mTLS)'),
  password: stationPassword.optional(),
  confirmMayStillSwitch: z
    .boolean()
    .optional()
    .describe(
      'Change the security profile although the station may still switch to its certificate by itself (409 CHARGER_MAY_STILL_SWITCH): it is shut out then',
    ),
  confirmCertificateUnknown: z
    .boolean()
    .optional()
    .describe(
      'Change to security profile 3 although the CSMS does not know whether the station behind its Local Controller has a certificate (409 STATION_CERTIFICATE_UNKNOWN): without one it is shut out',
    ),
  ocppInterface: z
    .enum(OCPP201_NETWORK_INTERFACES)
    .optional()
    .describe(
      'Network interface of the new network profile when an online OCPP 2.0.1 station moves to a higher security profile (required there, ignored otherwise)',
    ),
  isSimulator: z.boolean().optional().describe('Whether this station is a simulator'),
  ...stationPosition.shape,
  reservationsEnabled: z
    .boolean()
    .optional()
    .describe('Whether reservations are allowed at this station'),
  portalListed: z
    .boolean()
    .optional()
    .describe(
      'Whether the driver portal lists the station in its search, map and location pages. False hides it there only: drivers still reach it by its QR code or a link and can charge.',
    ),
  usesUnits: z
    .boolean()
    .optional()
    .describe(
      'Uses Station Units. Off is refused with 409 STATION_UNITS_IN_USE while the station has a unit; units can be created only while it is on. On is refused with 409 STATION_UNITS_FEATURE_OFF while the Enable Station Units setting (stationUnits.enabled) is off',
    ),
  iccid: z
    .string()
    .regex(/^([0-9]{19}[Ff]?|[0-9]{20})$/)
    .nullable()
    .optional()
    .describe(
      'SIM card ICCID of a station that does not report one: 19 or 20 digits, a 19-digit ICCID may end in an F; null removes it. A later BootNotification with another ICCID replaces it.',
    ),
  imsi: z
    .string()
    .regex(/^[0-9]{1,15}$/)
    .nullable()
    .optional()
    .describe('SIM card IMSI (up to 15 digits); null removes it'),
  dataPlan: z
    .enum(DATA_PLANS)
    .nullable()
    .optional()
    .describe(
      "The station's own data plan (wifi_or_wired or cellular); null uses the site's plan or a confirmed SIM. An online station gets the plan's settings at once, an offline one at its next boot.",
    ),
});

const confirmRealStationResponse = z
  .object({
    changed: z
      .boolean()
      .describe('Whether the station was flagged as a simulator before this call'),
  })
  .loose();

const setCredentialsBody = z.object({
  password: stationPassword,
});

const restartNeeded = z
  .boolean()
  .describe(
    'The station uses the new password after its next restart (RebootRequired). The CSMS accepts the old and the new one until it signs in with the new one.',
  );
const passwordRotationResponse = z.object({ success: z.literal(true), restartNeeded }).loose();
const passwordChangeResponse = z
  .object({
    appliedTo: z
      .enum(['station', 'stored'])
      .describe(
        'station: the station accepted the password. stored: saved for an offline station or one not using a password yet; configure it on the station.',
      ),
    restartNeeded,
  })
  .loose();

const stationItem = z
  .object({
    id: z.string().describe('Internal station identifier (nanoid)'),
    stationId: z
      .string()
      .max(255)
      .describe('OCPP station identity used by the charging station to authenticate'),
    siteId: z.string().nullable().describe('Site this station belongs to, if any'),
    siteName: z.string().nullable().describe('Name of the site this station belongs to, if any'),
    siteTimezone: z
      .string()
      .nullable()
      .optional()
      .describe('IANA time zone of the site; the times of this row are shown in it'),
    vendorId: z.string().nullable().describe('Vendor (manufacturer) identifier, if known'),
    model: z.string().max(100).nullable().describe('Manufacturer model name'),
    serialNumber: z.string().max(100).nullable().describe('Manufacturer serial number'),
    firmwareVersion: z.string().max(50).nullable().describe('Currently installed firmware version'),
    iccid: z.string().max(20).nullable().describe('SIM card ICCID for cellular-connected stations'),
    imsi: z.string().max(20).nullable().describe('SIM card IMSI for cellular-connected stations'),
    availability: z
      .enum(['available', 'unavailable', 'faulted'])
      .describe(
        'Station availability computed from the operator or security disable, firmware state, station-reported status, and connector faults',
      ),
    reportedStatus: z
      .enum(['available', 'unavailable', 'faulted'])
      .nullable()
      .describe(
        'Status the station reports for itself (OCPP 1.6 connector 0, 2.x ChargingStation), null until reported',
      ),
    statusReason: z
      .enum([
        'operator_disabled',
        'security_disabled',
        'firmware_failed',
        'station_faulted',
        'connector_faulted',
        'firmware_installing',
        'station_unavailable',
      ])
      .nullable()
      .describe('Why the station is not available, null when it is'),
    onboardingStatus: z
      .enum(['pending', 'accepted', 'blocked'])
      .describe('Provisioning lifecycle state (pending awaiting approval, accepted, blocked)'),
    lastHeartbeat: z.coerce
      .date()
      .nullable()
      .describe('Timestamp of the last OCPP Heartbeat received from the station'),
    isOnline: z.boolean().describe('Whether the station is currently connected via WebSocket'),
    ...stationListShape,
    loadPriority: z
      .number()
      .int()
      .min(1)
      .max(10)
      .describe('Load management priority (1 = lowest, 10 = highest)'),
    securityProfile: z
      .number()
      .int()
      .min(0)
      .max(3)
      .describe('OCPP security profile: 0=plain, 1=Basic Auth, 2=TLS+Basic, 3=mTLS'),
    pendingSecurityProfile: z
      .number()
      .int()
      .nullable()
      .describe(
        'Security profile an upgrade was sent for; the station is moved to it when it connects with that profile',
      ),
    ocppProtocol: z
      .enum(OCPP_PROTOCOLS)
      .nullable()
      .describe('OCPP protocol version negotiated with the station'),
    hasPassword: z
      .boolean()
      .describe('Whether a Basic Auth password is configured for this station'),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Free-form operator metadata stored as a JSON object'),
    createdAt: z.coerce.date().describe('When the station record was created'),
    updatedAt: z.coerce.date().describe('When the station record was last updated'),
    status: z
      .string()
      .max(50)
      .describe(
        'Derived station status across all connectors (charging, ev_connected, reserved, faulted, available, unavailable, unknown)',
      ),
    connectorCount: z
      .number()
      .int()
      .min(0)
      .describe('Total number of connectors across all EVSEs on this station'),
    connectorTypes: z
      .array(z.string().max(50))
      .max(20)
      .nullable()
      .describe('Distinct connector types present on this station'),
    underMaintenance: z
      .boolean()
      .describe('Whether an active maintenance event currently covers this station'),
  })
  .loose();

const stationDetail = z
  .object({
    id: z.string().describe('Internal station identifier (nanoid)'),
    stationId: z
      .string()
      .max(255)
      .describe('OCPP station identity used by the charging station to authenticate'),
    siteId: z.string().nullable().describe('Site this station belongs to, if any'),
    vendorId: z.string().nullable().describe('Vendor (manufacturer) identifier, if known'),
    vendorName: z
      .string()
      .max(255)
      .nullable()
      .describe('Vendor display name (joined from the vendors table)'),
    model: z.string().max(100).nullable().describe('Manufacturer model name'),
    serialNumber: z.string().max(100).nullable().describe('Manufacturer serial number'),
    modelReported: z
      .boolean()
      .describe(
        'A BootNotification reported the model: it is read-only (PATCH answers 409 STATION_REPORTED_FIELD_LOCKED for another value)',
      ),
    serialNumberReported: z
      .boolean()
      .describe(
        'A BootNotification reported a serial number: it is read-only. A station that booted without one keeps it editable',
      ),
    firmwareVersion: z.string().max(50).nullable().describe('Currently installed firmware version'),
    iccid: z.string().max(20).nullable().describe('SIM card ICCID for cellular-connected stations'),
    imsi: z.string().max(20).nullable().describe('SIM card IMSI for cellular-connected stations'),
    availability: z
      .enum(['available', 'unavailable', 'faulted'])
      .describe(
        'Station availability computed from the operator or security disable, firmware state, station-reported status, and connector faults',
      ),
    reportedStatus: z
      .enum(['available', 'unavailable', 'faulted'])
      .nullable()
      .describe(
        'Status the station reports for itself (OCPP 1.6 connector 0, 2.x ChargingStation), null until reported',
      ),
    disabledReason: z
      .enum(['operator', 'security'])
      .nullable()
      .describe(
        'Why the station is switched off: operator (disabled by an operator) or security (disabled after a critical security event), null when enabled',
      ),
    firmwareState: z
      .enum(['installing', 'failed'])
      .nullable()
      .describe('Firmware install state: installing, failed, or null when no install is pending'),
    statusReason: z
      .enum([
        'operator_disabled',
        'security_disabled',
        'firmware_failed',
        'station_faulted',
        'connector_faulted',
        'firmware_installing',
        'station_unavailable',
      ])
      .nullable()
      .describe('Why the station is not available, null when it is'),
    onboardingStatus: z
      .enum(['pending', 'accepted', 'blocked'])
      .describe('Provisioning lifecycle state (pending awaiting approval, accepted, blocked)'),
    lastHeartbeat: z.coerce
      .date()
      .nullable()
      .describe('Timestamp of the last OCPP Heartbeat received from the station'),
    isOnline: z.boolean().describe('Whether the station is currently connected via WebSocket'),
    offlineViaLocalController: z
      .boolean()
      .describe(
        'The station is offline while its Local Controller is offline (always false while Local Controllers are off)',
      ),
    isSimulator: z
      .boolean()
      .describe('Whether this station is backed by the built-in CSS simulator'),
    simulatorConflictAt: z.coerce
      .date()
      .nullable()
      .describe(
        'Last connection to this simulator-flagged station that did not come from the simulator and could not clear the flag on its own (security profile 0, or a simulator that never sent its marker). Confirm a real station with POST /v1/stations/{id}/confirm-real-station. Null when there is none.',
      ),
    kind: z
      .enum(['station', 'local_controller'])
      .describe('station, or local_controller for the own connection of an OCPP Local Controller'),
    localControllerId: z
      .string()
      .nullable()
      .describe('The Local Controller this station connects through; null for a direct station'),
    localControllerStationId: z
      .string()
      .nullable()
      .describe('OCPP identity of that Local Controller'),
    stackLevelUnknown: z
      .boolean()
      .optional()
      .describe(
        'Station detail only: its Local Controller reads no highest charging profile stack level from it, counts it at its full power and gives the other stations less',
      ),
    localControllerReportedAt: z.coerce
      .date()
      .nullable()
      .describe(
        'When this station reported a LocalController component without being registered as one; its BootNotifications are Rejected while set',
      ),
    loadPriority: z
      .number()
      .int()
      .min(1)
      .max(10)
      .describe('Load management priority (1 = lowest, 10 = highest)'),
    loadMinPowerKw: z
      .number()
      .nullable()
      .optional()
      .describe(
        'Station detail only: load management minimum power in kW of a DC charging session at this station, null for none',
      ),
    securityProfile: z
      .number()
      .int()
      .min(0)
      .max(3)
      .describe('OCPP security profile: 0=plain, 1=Basic Auth, 2=TLS+Basic, 3=mTLS'),
    pendingSecurityProfile: z
      .number()
      .int()
      .nullable()
      .describe(
        'Security profile an upgrade was sent for; the station is moved to it when it connects with that profile',
      ),
    ocppProtocol: z
      .enum(OCPP_PROTOCOLS)
      .nullable()
      .describe('OCPP protocol version negotiated with the station'),
    hasPassword: z
      .boolean()
      .describe('Whether a Basic Auth password is configured for this station'),
    certificateSignIn: z
      .enum(['yes', 'no', 'unknown'])
      .describe(
        'Whether the station can sign in with a certificate of its own (security profile 3). unknown: it connects through a Local Controller and the CSMS knows no certificate of it',
      ),
    offeredPassword: z
      .object({
        since: z.coerce.date().describe('Since when two passwords are accepted'),
        restartNeeded: z
          .boolean()
          .describe('The station has stored the new password and uses it after its next restart'),
      })
      .nullable()
      .describe(
        'Set while the station may hold a new password it has not used yet: the CSMS accepts the old and the new one',
      ),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Free-form operator metadata stored as a JSON object'),
    createdAt: z.coerce.date().describe('When the station record was created'),
    updatedAt: z.coerce.date().describe('When the station record was last updated'),
    status: z
      .string()
      .max(50)
      .describe(
        'Derived station status across all connectors (charging, ev_connected, reserved, faulted, available, unavailable, unknown)',
      ),
    siteHoursOfOperation: z
      .string()
      .max(500)
      .nullable()
      .describe("Free-form text describing the site's hours of operation"),
    siteName: z.string().nullable().describe('Name of the site this station belongs to, if any'),
    siteTimezone: z
      .string()
      .nullable()
      .describe('IANA timezone of the site this station belongs to, null without a site'),
    siteFreeVendEnabled: z
      .boolean()
      .describe("Whether the station's site has free vend mode enabled"),
    underMaintenance: z
      .boolean()
      .describe('Whether an active maintenance event currently covers this station'),
    deletable: z
      .boolean()
      .describe(
        'True for a station that never connected and has no session, payment, log or other record: DELETE /v1/stations/{id}/permanent deletes it',
      ),
    unitCount: z.number().int().min(0).describe('Number of units (physical boxes) of the station'),
    aiInsightsSuppressed: z
      .boolean()
      .describe(
        'True while no AI insight is created for the station: an operator suppressed the station (until aiInsightsSuppressedUntil, or until resumed) or its site, or an active maintenance event covers it',
      ),
    aiInsightsSuppressedByMaintenance: z
      .boolean()
      .describe('True while an active maintenance event suppresses the AI insights'),
    aiInsightsSuppressedSources: z
      .array(z.enum(STATION_INSIGHT_SUPPRESSION_SOURCES))
      .describe(
        'What suppresses the AI insights of the station now: station (its own suppression, fields below), site (the suppression of its site), maintenance (an active maintenance event). Empty when in scope',
      ),
    aiInsightsSuppressedAt: z.coerce
      .date()
      .nullable()
      .describe('When an operator suppressed the AI insights, null when in scope'),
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
          .describe(
            'AI insights are produced for it now: AI Insights on and in the AI insights scope',
          ),
        reason: z
          .enum(AI_INSIGHT_SCOPE_REASONS)
          .describe(
            'all_sites or selected: in scope; feature_off: AI Insights (system-initiated AI) are off; no_site: a station without a site while only selected sites are analyzed; site_not_selected; station_turned_off',
          ),
      })
      .describe('Whether AI insights run for it and why (Settings > AI > Automatic Insights)'),
    portalListed: z
      .boolean()
      .describe(
        'Whether the driver portal lists the station in its search, map and location pages; drivers reach an unlisted station by its QR code or a link',
      ),
    usesUnits: z
      .boolean()
      .describe(
        'Whether the operator groups the station EVSEs into physical units (a master box and its extenders). Off: the station has no units and none can be added',
      ),
    dataPlan: z
      .enum(DATA_PLANS)
      .nullable()
      .describe("The operator's data plan choice for this station; null uses the SIM or site rule"),
    effectiveDataPlan: z
      .enum(DATA_PLANS)
      .describe(
        'The data plan the station runs: its own choice, a confirmed SIM, the site, the default',
      ),
    dataPlanSource: z
      .enum(DATA_PLAN_SOURCES)
      .describe('Where the effective data plan comes from: station, sim, site or default'),
    chargingKind: z
      .enum(CHARGING_KINDS)
      .describe('AC or DC, from the connector types; picks the charging reading values'),
  })
  .loose();

const stationCreated = z
  .object({
    id: z.string().describe('Internal station identifier (nanoid)'),
    stationId: z
      .string()
      .max(255)
      .describe('OCPP station identity used by the charging station to authenticate'),
    siteId: z.string().nullable().describe('Site this station belongs to, if any'),
    vendorId: z.string().nullable().describe('Vendor (manufacturer) identifier, if known'),
    model: z.string().max(100).nullable().describe('Manufacturer model name'),
    serialNumber: z.string().max(100).nullable().describe('Manufacturer serial number'),
    firmwareVersion: z.string().max(50).nullable().describe('Currently installed firmware version'),
    availability: z
      .enum(['available', 'unavailable', 'faulted'])
      .describe(
        'Station availability computed from the operator or security disable, firmware state, station-reported status, and connector faults',
      ),
    onboardingStatus: z
      .enum(['pending', 'accepted', 'blocked'])
      .describe('Provisioning lifecycle state (pending awaiting approval, accepted, blocked)'),
    isOnline: z.boolean().describe('Whether the station is currently connected via WebSocket'),
    isSimulator: z
      .boolean()
      .describe('Whether this station is backed by the built-in CSS simulator'),
    loadPriority: z
      .number()
      .int()
      .min(1)
      .max(10)
      .describe('Load management priority (1 = lowest, 10 = highest)'),
    securityProfile: z
      .number()
      .int()
      .min(0)
      .max(3)
      .describe('OCPP security profile: 0=plain, 1=Basic Auth, 2=TLS+Basic, 3=mTLS'),
    pendingSecurityProfile: z
      .number()
      .int()
      .nullable()
      .describe(
        'Security profile an upgrade was sent for; the station is moved to it when it connects with that profile',
      ),
    hasPassword: z
      .boolean()
      .describe('Whether a Basic Auth password is configured for this station'),
    usesUnits: z
      .boolean()
      .optional()
      .describe(
        'Whether the operator groups the station EVSEs into physical units (a master box and its extenders). Off: the station has no units and none can be added',
      ),
    createdAt: z.coerce.date().describe('When the station record was created'),
    updatedAt: z.coerce.date().describe('When the station record was last updated'),
  })
  .loose();

const stationUpdated = stationCreated
  .extend({
    portalListed: z
      .boolean()
      .optional()
      .describe(
        'Whether the driver portal lists the station in its search, map and location pages; drivers reach an unlisted station by its QR code or a link',
      ),
    simAttachment: z
      .enum([
        'attached',
        'attached_elsewhere',
        'unchanged',
        'none',
        'sim_inactive',
        'attach_conflict',
      ])
      .optional()
      .describe(
        'Present only when the body held iccid and a SIM provider or station signal reads are on. attached: the SIM is now attached to the station (confirmed when the person has access to every site and sims:write); attached_elsewhere: the SIM stays attached to another target and the station has no SIM attachment; unchanged: the station already held the SIM; none: no ICCID, the attachment was closed; sim_inactive: the SIM is inactive, nothing was attached and the station has no SIM attachment; attach_conflict: other changes to the SIM attachments ran at the same time, nothing was attached and a Refresh of the station attaches the ICCID later',
      ),
    dataPlan: z
      .enum(DATA_PLANS)
      .nullable()
      .optional()
      .describe("Present when the body held dataPlan: the station's own data plan choice"),
  })
  .loose();

const connectorDetail = z
  .object({
    connectorId: z.number().int().min(1).describe('OCPP connector ID within the EVSE (1-based)'),
    connectorType: z
      .string()
      .max(50)
      .nullable()
      .describe('Physical connector type (CCS1, CCS2, CHAdeMO, Type2, Type1, GBT, Tesla, NACS)'),
    maxPowerKw: z.number().min(0).nullable().describe('Maximum charging power in kilowatts'),
    maxCurrentAmps: z.number().min(0).nullable().describe('Maximum charging current in amps'),
    status: z
      .string()
      .max(50)
      .describe('Current connector operational status (available, charging, faulted, etc.)'),
    autoCreated: z
      .boolean()
      .describe('Whether the connector was created automatically from an OCPP StatusNotification'),
    isIdling: z
      .boolean()
      .describe(
        'Whether an active session on this connector has entered idle (paused) state and is accruing idle time',
      ),
    retiredAt: z.coerce
      .date()
      .nullable()
      .describe(
        'When the connector was retired (out of service, history kept), null when in service',
      ),
  })
  .loose();

const evseDetail = z
  .object({
    id: z.string().describe('EVSE record id (the id a payment terminal is paired with)'),
    evseId: z.number().describe('OCPP EVSE id (1-based)'),
    autoCreated: z
      .boolean()
      .describe('Whether the EVSE was created automatically from an OCPP message'),
    retiredAt: z.coerce
      .date()
      .nullable()
      .describe('When the EVSE was retired (out of service, history kept), null when in service'),
    connectors: z.array(connectorDetail).describe('Connectors on this EVSE'),
    unitId: z.string().nullable().describe('Unit (physical box) of the EVSE, null when none'),
    unitName: z.string().nullable().describe('Name of that unit, null when none'),
  })
  .loose();

const connectorResponse = z
  .object({
    connectorId: z.number().describe('OCPP connector ID within the EVSE (1-based)'),
    connectorType: z
      .string()
      .nullable()
      .describe('Physical connector type (CCS1, CCS2, CHAdeMO, Type2, Type1, GBT, Tesla, NACS)'),
    maxPowerKw: z.number().nullable().describe('Maximum charging power in kilowatts'),
    maxCurrentAmps: z.number().nullable().describe('Maximum charging current in amps'),
    status: z.string().describe('Current connector operational status'),
  })
  .loose();

const evseResponse = z
  .object({
    evseId: z.number().describe('OCPP EVSE id (1-based)'),
    connectors: z.array(connectorResponse).describe('Connectors on this EVSE'),
  })
  .loose();

const stationFaultItem = z
  .object({
    evseId: z.number().int().describe('EVSE number, 0 for the station itself'),
    code: z.string().nullable().describe('Fault code as the station sent it, null without one'),
    detail: z.string().nullable().describe('Measured value and text the station sent'),
    component: z.string().nullable().describe('OCPP component that reported it (2.0.1 and 2.1)'),
    faultedAt: z.string().describe('When it went to Faulted (ISO 8601)'),
  })
  .loose();

const deleteResponse = z
  .object({ status: z.string().describe('Result of the delete operation (e.g., "deleted")') })
  .loose();

const meterValueGroup = z
  .object({
    measurand: z.string().describe('OCPP measurand name this group of samples belongs to'),
    unit: z.string().nullable().describe('Unit of measure for the values in this group'),
    values: z
      .array(
        z
          .object({
            timestamp: z.coerce.date().describe('Timestamp when the sample was taken'),
            value: z.string().describe('Sample value (string to preserve numeric precision)'),
          })
          .loose(),
      )
      .describe('Time-ordered list of meter samples for this measurand'),
  })
  .loose();

const energyHistoryItem = z
  .object({
    date: z.string().describe('Calendar date in YYYY-MM-DD (in the site timezone)'),
    energyWh: z.number().describe('Total energy delivered on that date in watt-hours'),
  })
  .loose();

const revenueHistoryItem = z
  .object({
    date: z.string().describe('Calendar date in YYYY-MM-DD (in the site timezone)'),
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

const stationMetricsResponse = z
  .object({
    uptimePercent: z
      .number()
      .nullable()
      .describe(
        'NEVI-formula uptime percentage averaged across all ports for the period, null when no port has a recorded status',
      ),
    portCount: z.number().describe('Number of ports (EVSEs) on the station'),
    utilizationPercent: z
      .number()
      .describe(
        'Percentage of available port-hours spent actively charging (0 to 100, two decimals)',
      ),
    totalSessions: z.number().describe('Total number of charging sessions in the period'),
    completedSessions: z
      .number()
      .describe('Number of sessions that completed successfully in the period'),
    faultedSessions: z.number().describe('Number of sessions that ended in a faulted state'),
    endedSessions: z
      .number()
      .describe(
        'Number of sessions that ended, the base of the success rate; the others still run',
      ),
    sessionSuccessPercent: z
      .number()
      .describe('Percentage of sessions that completed successfully (0-100)'),
    totalEnergyWh: z.number().describe('Total energy delivered in the period in watt-hours'),
    avgSessionDurationMinutes: z
      .number()
      .describe('Average duration of completed sessions in minutes'),
    disconnectCount: z
      .number()
      .describe('Number of times the station disconnected from the CSMS in the period'),
    avgDowntimeMinutes: z.number().describe('Average downtime per disconnect in minutes'),
    maxDowntimeMinutes: z.number().describe('Longest single downtime period in minutes'),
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
      .describe('Total wholesale electricity cost in the period in cents'),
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
    periodMonths: z.number().describe('Number of months covered by these metrics'),
    currency: z
      .string()
      .length(3)
      .describe(
        'Company currency (ISO 4217) of the revenue, cost, and profit amounts. Those amounts sum only sessions billed in this currency.',
      ),
  })
  .loose();

const sessionItem = z
  .object({
    id: z.string().describe('Internal session identifier (nanoid)'),
    stationId: z.string().describe('Internal station identifier (nanoid) the session belongs to'),
    stationName: z.string().nullable().describe('OCPP station identity for display'),
    siteName: z.string().nullable().describe('Name of the site this station belongs to'),
    siteTimezone: z
      .string()
      .nullable()
      .optional()
      .describe('IANA time zone of the site; the times of this row are shown in it'),
    ...sessionChargingPointShape,
    ...sessionListStateShape,
    ...sessionVehicleShape,
    driverId: z
      .string()
      .nullable()
      .describe('Internal driver identifier, null for guest or free-vend sessions'),
    driverName: z
      .string()
      .nullable()
      .describe('Driver full name (first + last), null for guest or free-vend sessions'),
    transactionId: z.string().nullable().describe('OCPP transaction id reported by the station'),
    status: z.string().describe('Session status (active, completed, failed, faulted)'),
    startedAt: z.coerce.date().describe('When the session started'),
    endedAt: z.coerce.date().nullable().describe('When the session ended, null if still active'),
    energyDeliveredWh: z.coerce
      .number()
      .nullable()
      .describe('Total energy delivered in the session in watt-hours'),
    currentCostCents: z
      .number()
      .nullable()
      .describe('Running cost of the session in the smallest currency unit (cents)'),
    finalCostCents: z
      .number()
      .nullable()
      .describe('Final cost after the session ended in the smallest currency unit (cents)'),
    currency: z.string().length(3).describe('ISO 4217 currency the session is billed in'),
    isGuestSession: z
      .boolean()
      .describe('Whether this session was started by an unauthenticated guest with a card payment'),
  })
  .loose();

const ocppLogItem = z
  .object({
    id: z
      .number()
      .describe(
        'Row identifier: the OCPP log row when processed, the offline command queue row when queued',
      ),
    stationId: z.string().describe('Internal station identifier (nanoid) the message belongs to'),
    processingStatus: z
      .enum(['processed', 'queued'])
      .describe(
        '`processed` for a message exchanged with the station, `queued` for a command held in the offline command queue until the station reconnects',
      ),
    action: z
      .string()
      .nullable()
      .describe('OCPP action name (e.g., BootNotification, Heartbeat, TransactionEvent)'),
    direction: z
      .string()
      .describe('Message direction (inbound = from station to CSMS, outbound = CSMS to station)'),
    messageType: z
      .number()
      .describe('OCPP message type (2 = CALL, 3 = CALLRESULT, 4 = CALLERROR, 6 = SEND)'),
    messageId: z
      .string()
      .nullable()
      .describe(
        'OCPP message id used to correlate request and response (the command id for a queued command)',
      ),
    payload: z.unknown().describe('Raw OCPP payload object').optional(),
    errorCode: z.string().nullable().describe('OCPP error code (CALLERROR only)'),
    errorDescription: z
      .string()
      .nullable()
      .describe('OCPP error description text (CALLERROR only)'),
    createdAt: z.coerce.date().describe('When the message was logged'),
  })
  .loose();

const ocppLogsResponse = z
  .object({
    data: z.array(ocppLogItem).describe('Page of OCPP log entries'),
    total: z.number().describe('Total number of matching log entries across all pages'),
    actions: z
      .array(z.string())
      .describe('Distinct OCPP action names seen on this station, for filter dropdowns'),
  })
  .loose();

const securityLogItem = z
  .object({
    id: z.string().describe('Security log row identifier (prefixed with the source table)'),
    source: z
      .enum(['connection', 'security'])
      .describe(
        '`connection` for CSMS-side auth/credentials/connect events, `security` for OCPP-reported SecurityEventNotification',
      ),
    event: z
      .string()
      .describe(
        'Event identifier. For `connection` source: auth_failed, password_changed, credentials_rotated, connected, disconnected. For `security` source: the OCPP security event type (TamperDetectionActivated, FailedToAuthenticateAtCentralSystem, etc.)',
      ),
    severity: z
      .string()
      .nullable()
      .describe(
        'Severity level for OCPP `security` events (critical, high, medium, low, info); null for `connection` rows',
      ),
    remoteAddress: z
      .string()
      .nullable()
      .describe(
        'Remote IP address of the station when the event occurred (connection source only)',
      ),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Event-specific metadata as a JSON object'),
    createdAt: z.coerce.date().describe('When the event was recorded'),
  })
  .loose();

const certificateItem = z
  .object({
    id: z.string().describe('Station certificate row identifier'),
    stationId: z
      .string()
      .describe('Internal station identifier (nanoid) the certificate belongs to'),
    certificateType: z
      .string()
      .describe(
        'Certificate type (e.g., V2GRootCertificate, ChargingStationCertificate, CSMSRootCertificate)',
      ),
    status: z.string().describe('Certificate lifecycle status (active, expired, revoked)'),
    createdAt: z.coerce.date().describe('When the certificate was first stored'),
    updatedAt: z.coerce.date().describe('When the certificate record was last updated'),
  })
  .loose();

/**
 * The sessions of a station a user may see: those whose own site
 * (`charging_sessions.site_id`) is one of the user's sites, so a station moved
 * from another site does not show that site's earlier sessions, drivers or
 * revenue. Undefined for an all-site user.
 */
async function stationSessionScope(userId: string): Promise<SQL | undefined> {
  const siteIds = await getUserSiteIds(userId);
  return siteIds == null ? undefined : sessionsAtSites(siteIds);
}

/** The same scope for revenue items (`revenueItem.siteId`, the session's site). */
async function stationRevenueScope(userId: string): Promise<SQL[]> {
  const siteIds = await getUserSiteIds(userId);
  return siteIds == null ? [] : [revenueAtSites(siteIds)];
}

const reportedIdentityColumns = {
  model: chargingStations.model,
  serialNumber: chargingStations.serialNumber,
  modelReportedAt: chargingStations.modelReportedAt,
  serialNumberReportedAt: chargingStations.serialNumberReportedAt,
};

export function stationRoutes(app: FastifyInstance): void {
  app.get(
    '/stations',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List all stations',
        operationId: 'listStations',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(stationListQuery),
        response: { 200: paginatedResponse(stationItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof stationListQuery>;
      const { page, limit, search, siteId, isOnline, isSimulator, onboardingStatus, aiInsights } =
        query;
      const statusFilter = query.status;
      const offset = (page - 1) * limit;

      const { userId } = request.user as JwtPayload;
      const accessibleSiteIds = await getUserSiteIds(userId);
      if (accessibleSiteIds != null && accessibleSiteIds.length === 0) {
        return { data: [], total: 0 };
      }

      // Conformance test stations never appear in the station list.
      const conditions: (SQL | undefined)[] = [isOperatorStation()];
      if (accessibleSiteIds != null) {
        // Stations without a site are visible to all-site users only.
        conditions.push(inArray(chargingStations.siteId, accessibleSiteIds));
      }
      if (siteId != null) {
        conditions.push(eq(chargingStations.siteId, siteId));
      }
      if (search) {
        // The text, taken literally, in the id, station ID, model, serial
        // number, or the site and vendor names the list shows.
        const pattern = containsPattern(search);
        conditions.push(
          or(
            ilike(chargingStations.id, pattern),
            stationIdMatches(chargingStations.stationId, search),
            ilike(chargingStations.model, pattern),
            ilike(chargingStations.serialNumber, pattern),
            ilike(sites.name, pattern),
            ilike(vendors.name, pattern),
          ),
        );
      }
      if (isOnline != null) {
        conditions.push(eq(chargingStations.isOnline, isOnline === 'true'));
      }
      if (isSimulator != null) {
        conditions.push(eq(chargingStations.isSimulator, isSimulator === 'true'));
      }
      if (onboardingStatus != null) {
        conditions.push(eq(chargingStations.onboardingStatus, onboardingStatus));
      }
      const aiSuppressed = sql<boolean>`${sql.raw(stationInsightsSuppressedSql('charging_stations'))}`;
      if (aiInsights === 'suppressed') conditions.push(aiSuppressed);
      if (aiInsights === 'in_scope') conditions.push(sql`NOT ${aiSuppressed}`);

      // Subquery-based derived status avoids multiplicative JOIN expansion
      const derivedStatusSubquery = buildDerivedStatusSubquery(chargingStations.id);

      if (statusFilter != null) {
        conditions.push(sql`${derivedStatusSubquery} = ${statusFilter}`);
      }
      const where = and(...conditions);

      // The page is chosen first: LIMIT and OFFSET on the full query would compute the status,
      // connector and unit columns of every station before the page too.
      const pageIds = db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .leftJoin(vendors, eq(vendors.id, chargingStations.vendorId))
        .leftJoin(sites, eq(sites.id, chargingStations.siteId))
        .where(where)
        // Stable sort: the chosen column, then id as tiebreaker (default newest
        // first) so rows with equal values never swap order between pages.
        .orderBy(...stationListSort.orderBy(query))
        .limit(limit)
        .offset(offset);

      const pageQuery = db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          siteId: chargingStations.siteId,
          siteName: sites.name,
          siteTimezone: sites.timezone,
          vendorId: chargingStations.vendorId,
          vendorName: vendors.name,
          model: chargingStations.model,
          serialNumber: chargingStations.serialNumber,
          firmwareVersion: chargingStations.firmwareVersion,
          iccid: chargingStations.iccid,
          imsi: chargingStations.imsi,
          availability: chargingStations.availability,
          reportedStatus: chargingStations.reportedStatus,
          onboardingStatus: chargingStations.onboardingStatus,
          lastHeartbeat: chargingStations.lastHeartbeat,
          isOnline: chargingStations.isOnline,
          ...stationBadgeSelect(await isLocalControllerEnabled()),
          loadPriority: chargingStations.loadPriority,
          securityProfile: chargingStations.securityProfile,
          pendingSecurityProfile: chargingStations.pendingSecurityProfile,
          ocppProtocol: chargingStations.ocppProtocol,
          hasPassword: sql<boolean>`${chargingStations.basicAuthPasswordHash} IS NOT NULL`,
          metadata: chargingStations.metadata,
          createdAt: chargingStations.createdAt,
          updatedAt: chargingStations.updatedAt,
          status: derivedStatusSubquery,
          statusReason: buildStatusReasonSubquery(chargingStations.id),
          connectorCount: sql<number>`(
            SELECT COUNT(c3.id)::int
            FROM ${evses} e3
            JOIN ${connectors} c3 ON c3.evse_id = e3.id
            WHERE e3.station_id = ${chargingStations.id}
          )`,
          connectorTypes: sql<string[]>`(
            SELECT array_agg(DISTINCT c4.connector_type)
            FROM ${evses} e4
            JOIN ${connectors} c4 ON c4.evse_id = e4.id
            WHERE e4.station_id = ${chargingStations.id}
            AND c4.connector_type IS NOT NULL
          )`,
          ...stationUnitSummarySelect,
          underMaintenance: buildUnderMaintenanceSubquery(
            chargingStations.id,
            chargingStations.siteId,
          ),
        })
        .from(chargingStations)
        .leftJoin(vendors, eq(vendors.id, chargingStations.vendorId))
        .leftJoin(sites, eq(sites.id, chargingStations.siteId))
        .where(inArray(chargingStations.id, pageIds))
        .orderBy(...stationListSort.orderBy(query));

      const [data, countResult] = await Promise.all([
        pageQuery,
        // The same one-to-one joins as the page: the search reads the site and
        // vendor names.
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(chargingStations)
          .leftJoin(vendors, eq(vendors.id, chargingStations.vendorId))
          .leftJoin(sites, eq(sites.id, chargingStations.siteId))
          .where(where),
      ]);

      return { data, total: countResult[0]?.count ?? 0 };
    },
  );

  app.get(
    '/stations/:id',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get a station by ID',
        operationId: 'getStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: itemResponse(stationDetail),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const derivedStatus = buildDerivedStatusSubquery(chargingStations.id);
      const [station] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          siteId: chargingStations.siteId,
          vendorId: chargingStations.vendorId,
          vendorName: vendors.name,
          model: chargingStations.model,
          serialNumber: chargingStations.serialNumber,
          modelReported: sql<boolean>`${chargingStations.modelReportedAt} IS NOT NULL`,
          serialNumberReported: sql<boolean>`${chargingStations.serialNumberReportedAt} IS NOT NULL`,
          firmwareVersion: chargingStations.firmwareVersion,
          iccid: chargingStations.iccid,
          imsi: chargingStations.imsi,
          availability: chargingStations.availability,
          reportedStatus: chargingStations.reportedStatus,
          disabledReason: chargingStations.disabledReason,
          firmwareState: chargingStations.firmwareState,
          onboardingStatus: chargingStations.onboardingStatus,
          lastHeartbeat: chargingStations.lastHeartbeat,
          isOnline: chargingStations.isOnline,
          offlineViaLocalController: offlineViaLocalControllerField(
            await isLocalControllerEnabled(),
          ),
          isSimulator: chargingStations.isSimulator,
          simulatorConflictAt: chargingStations.simulatorConflictAt,
          kind: chargingStations.kind,
          localControllerId: chargingStations.localControllerId,
          localControllerStationId: sql<
            string | null
          >`(SELECT lc.station_id FROM charging_stations lc WHERE lc.id = ${chargingStations.localControllerId})`,
          localControllerReportedAt: chargingStations.localControllerReportedAt,
          loadPriority: chargingStations.loadPriority,
          loadMinPowerKw: chargingStations.loadMinPowerKw,
          securityProfile: chargingStations.securityProfile,
          pendingSecurityProfile: chargingStations.pendingSecurityProfile,
          ocppProtocol: chargingStations.ocppProtocol,
          hasPassword: sql<boolean>`${chargingStations.basicAuthPasswordHash} IS NOT NULL`,
          metadata: chargingStations.metadata,
          createdAt: chargingStations.createdAt,
          updatedAt: chargingStations.updatedAt,
          status: derivedStatus,
          statusReason: buildStatusReasonSubquery(chargingStations.id),
          siteHoursOfOperation: sites.hoursOfOperation,
          siteName: sites.name,
          siteTimezone: sites.timezone,
          siteFreeVendEnabled: sql<boolean>`coalesce(${sites.freeVendEnabled}, false)`,
          underMaintenance: buildUnderMaintenanceSubquery(
            chargingStations.id,
            chargingStations.siteId,
          ),
          latitude: chargingStations.latitude,
          longitude: chargingStations.longitude,
          reservationsEnabled: chargingStations.reservationsEnabled,
          portalListed: chargingStations.portalListed,
          usesUnits: chargingStations.usesUnits,
          dataPlan: chargingStations.dataPlan,
          effectiveDataPlan: effectiveDataPlanSql,
          dataPlanSource: dataPlanSourceSql,
          unitCount: stationUnitSummarySelect.unitCount,
          deletable: stationDeletableSql(),
          aiInsightsSuppressed: sql<boolean>`${sql.raw(stationInsightsSuppressedSql('charging_stations'))}`,
          aiInsightsSuppressedByMaintenance: sql<boolean>`${sql.raw(stationUnderActiveMaintenanceSql('charging_stations'))}`,
          aiInsightsSuppressedSources: sql<
            StationInsightSuppressionSource[]
          >`${sql.raw(stationInsightSuppressionSourcesSql('charging_stations'))}`,
          aiInsightsSuppressedAt:
            sql<Date | null>`CASE WHEN ${sql.raw(stationInsightsOperatorSuppressedSql('charging_stations'))} THEN ${chargingStations.aiInsightsSuppressedAt} END`.mapWith(
              chargingStations.aiInsightsSuppressedAt,
            ),
          aiInsightsSuppressedUntil:
            sql<Date | null>`CASE WHEN ${sql.raw(stationInsightsOperatorSuppressedSql('charging_stations'))} THEN ${chargingStations.aiInsightsSuppressedUntil} END`.mapWith(
              chargingStations.aiInsightsSuppressedUntil,
            ),
          aiInsightsSuppressedBy: sql<
            string | null
          >`CASE WHEN ${sql.raw(stationInsightsOperatorSuppressedSql('charging_stations'))} THEN ${chargingStations.aiInsightsSuppressedBy} END`,
          aiInsightsSuppressedByName: sql<
            string | null
          >`CASE WHEN ${sql.raw(stationInsightsOperatorSuppressedSql('charging_stations'))} THEN (SELECT NULLIF(trim(concat_ws(' ', u.first_name, u.last_name)), '') FROM users u WHERE u.id = ${chargingStations.aiInsightsSuppressedBy}) END`,
          aiInsightsSuppressedReason: sql<
            string | null
          >`CASE WHEN ${sql.raw(stationInsightsOperatorSuppressedSql('charging_stations'))} THEN ${chargingStations.aiInsightsSuppressedReason} END`,
        })
        .from(chargingStations)
        .leftJoin(vendors, eq(vendors.id, chargingStations.vendorId))
        .leftJoin(sites, eq(sites.id, chargingStations.siteId))
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, station.siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const planState = (await readStationDataPlans([station.id])).get(station.id);
      return {
        ...station,
        certificateSignIn: await certificateSignIn(client, station.id),
        offeredPassword: await offeredPasswordOf(client, station.id),
        loadMinPowerKw: Number(station.loadMinPowerKw ?? 0) || null,
        stackLevelUnknown: await stationStackLevelUnknown(station),
        chargingKind: planState?.chargingKind ?? 'ac',
        aiInsightsScope: await stationAiInsightsScopeStatus(station.id),
      };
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
        .describe('Open insights of the station dismissed by the suppression'),
      actionsExpired: z
        .number()
        .int()
        .optional()
        .describe('Waiting insight actions of the station expired by the suppression'),
    })
    .loose();

  // Per-station AI insight suppression (station-ai-insights.service.ts).
  app.post(
    '/stations/:id/ai-insights/suppress',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Suppress the AI insights of a station',
        description:
          'Until `until` (or until resumed), the insight scan and the AI workers create no insight or insight action for the station (station offline, faulted, alert and long faulted, stuck sessions, authorization refusals and reservation problems at the station; site incidents leave it out). The station open insights close dismissed with the reason, and its waiting actions expire. The end date passing resumes the insights with no action. Audited in the station history. 400 VALIDATION_ERROR for an end date that is not in the future; 409 AI_INSIGHTS_NOT_IN_SCOPE for a station outside the AI insights scope (its site not selected, or the station turned off), which gets no insight to suppress.',
        operationId: 'suppressStationAiInsights',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(aiSuppressBody),
        response: {
          200: itemResponse(aiSuppressionResponse),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Station outside the AI insights scope', [
            ERROR_CODES.AI_INSIGHTS_NOT_IN_SCOPE,
          ]),
        },
      },
      config: { invalidatesCacheTags: ['stations'] },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const body = parseZodRequest(aiSuppressBody, request.body);
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const until = body.until == null ? null : new Date(body.until);
      if (until != null && until.getTime() <= Date.now()) {
        await reply
          .status(400)
          .send({ error: 'The end date must be in the future', code: 'VALIDATION_ERROR' });
        return;
      }
      // Suppression is offered only where insights run: a station outside the
      // scope gets none to suppress.
      const scope = await stationAiInsightsScopeStatus(id);
      if (scope != null && isOutsideAiInsightScope(scope)) {
        await reply.status(409).send({
          error: ERROR_MESSAGES.AI_INSIGHTS_NOT_IN_SCOPE,
          code: ERROR_CODES.AI_INSIGHTS_NOT_IN_SCOPE,
        });
        return;
      }
      const result = await suppressStationAiInsights(
        id,
        { reason: body.reason, until },
        getAuditActor(request),
        request.log,
      );
      if (result == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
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
    '/stations/:id/ai-insights/resume',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Resume the AI insights of a station',
        description:
          'Ends an operator suppression of the station AI insights; the insight scan and the AI workers watch the station again (an active maintenance event still suppresses them while it lasts). 409 STATION_SITE_SUPPRESSED, changing nothing, while an operator suppression of its site holds: the stations of a suppressed site resume with the site, each back to its own state. Audited in the station history.',
        operationId: 'resumeStationAiInsights',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: itemResponse(aiSuppressionResponse),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('The site of the station is suppressed', [
            ERROR_CODES.STATION_SITE_SUPPRESSED,
          ]),
        },
      },
      config: { invalidatesCacheTags: ['stations'] },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const result = await resumeStationAiInsights(id, getAuditActor(request), request.log);
      if (result == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      if (result === 'site_suppressed') {
        await reply.status(409).send({
          error: 'The AI insights of the station site are suppressed; resume the site',
          code: 'STATION_SITE_SUPPRESSED',
        });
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

  // Refresh station configurations via OCPP
  app.post(
    '/stations/:id/configurations/refresh',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Refresh station configurations from the station via OCPP',
        description:
          'Dispatches GetConfiguration (OCPP 1.6) or GetBaseReport(FullInventory) (OCPP 2.1) to pull the current variable set. The station response is processed asynchronously by the event projection, which upserts rows in station_configurations. Returns 400 if the station is offline, and 502 OCPP_COMMAND_FAILED when the station answers with an OCPP error or the command cannot be delivered.',
        operationId: 'refreshStationConfigurations',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: successResponse,
          400: errorWith('Station offline', [ERROR_CODES.STATION_OFFLINE]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          502: errorWith('Ocpp command failed', [ERROR_CODES.OCPP_COMMAND_FAILED]),
          504: stationTimeoutResponse,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [station] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      let result;
      if (station.ocppProtocol === 'ocpp1.6') {
        result = await sendOcppCommandAndWait(station.stationId, 'GetConfiguration', {}, '1.6');
      } else {
        result = await sendOcppCommandAndWait(
          station.stationId,
          'GetBaseReport',
          {
            requestId: Math.floor(Math.random() * 2147483647),
            reportBase: 'FullInventory',
          },
          '2.1',
        );
      }

      if (result.error != null) {
        await sendCommandFailure(reply, result);
        return;
      }

      return { success: true };
    },
  );

  app.post(
    '/stations',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Create a new station',
        operationId: 'createStation',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createStationBody),
        response: {
          400: errorWith('Invalid station', [ERROR_CODES.VALIDATION_ERROR]),
          201: itemResponse(stationCreated),
          403: errorWith('A station without a site needs access to every site', [
            ERROR_CODES.STATION_SITE_REQUIRED,
          ]),
          404: errorWith('Resource not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.VENDOR_NOT_FOUND,
          ]),
          409: errorWith('Station id exists, station units are off, or security profile 3', [
            ERROR_CODES.STATION_CERTIFICATE_MISSING,
            ERROR_CODES.STATION_ID_EXISTS,
            ERROR_CODES.STATION_UNITS_FEATURE_OFF,
          ]),
        },
      },
    },
    async (request, reply) => {
      const body = {
        ...(request.body as z.infer<typeof createStationBody>),
        ...parseZodRequest(stationPosition, request.body),
      };
      assertWholePosition(body);
      const { userId } = request.user as JwtPayload;
      if (!(await userCanAccessSite(userId, body.siteId))) {
        if (body.siteId == null) {
          await reply.status(403).send(STATION_SITE_REQUIRED);
          return;
        }
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      // Pre-check site and vendor existence (an unknown id would trip the FK
      // with a 500 instead of a clean 404) and stationId uniqueness in
      // parallel: they hit different tables and have no dependency on each other.
      const [siteFound, vendorRows, existingRows] = await Promise.all([
        siteExists(body.siteId),
        body.vendorId != null
          ? db.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, body.vendorId))
          : Promise.resolve([] as Array<{ id: string }>),
        db
          .select({ id: chargingStations.id })
          .from(chargingStations)
          .where(eq(chargingStations.stationId, body.stationId)),
      ]);
      if (!siteFound) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      if (body.vendorId != null && vendorRows[0] == null) {
        await reply.status(404).send({ error: 'Vendor not found', code: 'VENDOR_NOT_FOUND' });
        return;
      }
      if (existingRows[0] != null) {
        await reply.status(409).send({
          error: 'A station with this ID already exists',
          code: 'STATION_ID_EXISTS',
        });
        return;
      }

      const { password, ...insertFields } = body;
      if (body.securityProfile === 3) {
        await reply.status(409).send(NEW_STATION_CERTIFICATE_MISSING);
        return;
      }
      // The schema allows 16-40 characters; an OCPP 1.6 AuthorizationKey is at most 20.
      if (password != null && validateStationPassword(password, body.ocppProtocol) != null) {
        await reply.status(400).send({
          error: 'Password must be 16-20 characters for an OCPP 1.6 station',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      const basicAuthPasswordHash =
        password != null ? await hash(password, { ...STATION_PASSWORD_HASH_OPTIONS }) : undefined;

      // The chargingStations INSERT and the css_stations pairing must commit
      // atomically. Without the transaction, a failure inside enableCssPair
      // leaves an orphan charging_stations row, which then trips the unique
      // constraint on retry and the operator gets a confusing duplicate error.
      // The pre-check above is racy: two concurrent POSTs can both pass it,
      // then one wins the INSERT and the other hits the unique constraint.
      // Catch SQLSTATE 23505 here and return 409 instead of leaking a 500.
      let station;
      try {
        station = await db.transaction(async (tx) => {
          // Read fresh under the setting lock, so a setting turned off at the
          // same moment never leaves a station using units.
          if (insertFields.usesUnits === true && !(await stationUnitsFeatureOnInTx(tx))) {
            throw stationUnitsFeatureOffError();
          }
          const [created] = await tx
            .insert(chargingStations)
            .values({
              ...insertFields,
              ...(basicAuthPasswordHash != null ? { basicAuthPasswordHash } : {}),
            })
            .returning({
              id: chargingStations.id,
              stationId: chargingStations.stationId,
              siteId: chargingStations.siteId,
              vendorId: chargingStations.vendorId,
              model: chargingStations.model,
              serialNumber: chargingStations.serialNumber,
              firmwareVersion: chargingStations.firmwareVersion,
              availability: chargingStations.availability,
              onboardingStatus: chargingStations.onboardingStatus,
              isOnline: chargingStations.isOnline,
              isSimulator: chargingStations.isSimulator,
              loadPriority: chargingStations.loadPriority,
              securityProfile: chargingStations.securityProfile,
              pendingSecurityProfile: chargingStations.pendingSecurityProfile,
              ocppProtocol: chargingStations.ocppProtocol,
              usesUnits: chargingStations.usesUnits,
              createdAt: chargingStations.createdAt,
              updatedAt: chargingStations.updatedAt,
            });

          if (created != null && created.isSimulator) {
            await enableCssPair(
              {
                stationId: created.stationId,
                ocppProtocol: isOcpp2x(created.ocppProtocol) ? created.ocppProtocol : 'ocpp1.6',
                securityProfile: created.securityProfile,
                serverUrl: config.OCPP_SERVER_URL,
                tlsServerUrl: config.OCPP_TLS_SERVER_URL,
                password: password ?? null,
              },
              tx,
            );
          }

          // The empty config template bound to this station.
          if (created != null) await createStationConfigTemplate(tx, created);

          return created;
        });
      } catch (err) {
        if (err instanceof AppError && err.code === 'STATION_UNITS_FEATURE_OFF') {
          await reply.status(409).send({ error: err.message, code: err.code });
          return;
        }
        if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
          await reply.status(409).send({
            error: 'A station with this ID already exists',
            code: 'STATION_ID_EXISTS',
          });
          return;
        }
        throw err;
      }

      if (station != null) {
        const actor = getAuditActor(request);
        await writeAudit(
          { table: stationAuditLog, idColumn: 'station_id' },
          {
            entityId: station.id,
            entityIdSnapshot: station.id,
            action: 'created',
            ...actor,
            after: station,
          },
          db,
          request.log,
        );
      }

      await reply.status(201).send({ ...station, hasPassword: basicAuthPasswordHash != null });
    },
  );

  app.patch(
    '/stations/:id',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Update a station',
        operationId: 'updateStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(updateStationBody),
        response: {
          200: itemResponse(stationUpdated),
          403: errorWith(
            'A security profile change needs settings.stationConfig:write; a station without a site needs access to every site; an iccid that ends the confirmed SIM of the station, or comes with a password or security profile, needs sims:write',
            [ERROR_CODES.INSUFFICIENT_PERMISSIONS, ERROR_CODES.STATION_SITE_REQUIRED],
          ),
          400: errorWith('Invalid security change', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.PASSWORD_REQUIRED,
            ERROR_CODES.SECURITY_PROFILE_DOWNGRADE,
            ERROR_CODES.STATION_TLS_URL_NOT_CONFIGURED,
            ERROR_CODES.STATION_ENDPOINT_URL_UNKNOWN,
          ]),
          404: errorWith('Resource not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith(
            'The station has units, station units are off, the field is reported, a certificate is being installed, or the station may still switch to one (confirmMayStillSwitch)',
            [
              ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
              ERROR_CODES.CHARGER_MAY_STILL_SWITCH,
              ERROR_CODES.STATION_CERTIFICATE_MISSING,
              ERROR_CODES.STATION_CERTIFICATE_UNKNOWN,
              ERROR_CODES.STATION_CHANGE_IN_PROGRESS,
              ERROR_CODES.STATION_UNITS_IN_USE,
              ERROR_CODES.STATION_UNITS_FEATURE_OFF,
              ERROR_CODES.STATION_REPORTED_FIELD_LOCKED,
              ERROR_CODES.LOCAL_CONTROLLER_SITE_FIXED,
            ],
          ),
          502: errorWith('The station did not accept the change', [
            ERROR_CODES.STATION_SECURITY_CHANGE_REJECTED,
            ERROR_CODES.OCPP_COMMAND_FAILED,
          ]),
          504: stationChangeTimeoutResponse,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      // A security profile change is station configuration.
      const requested = request.body as {
        securityProfile?: number | null;
        password?: string | null;
        iccid?: string | null;
      };
      if (await refuseSecurityProfileChange(request, reply, requested.securityProfile)) return;
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null) {
        const [current] = await db
          .select({ siteId: chargingStations.siteId })
          .from(chargingStations)
          .where(eq(chargingStations.id, id));
        if (current == null) {
          await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
          return;
        }
        if (!siteInScope(siteIds, current.siteId)) {
          await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
          return;
        }
      }
      // With the feature off the ICCID is only stored and no attachment ends.
      if (requested.iccid !== undefined && isSimFeatureOn(await readSimSettings())) {
        // The station takes a new password or profile before the ICCID is stored. A SIM confirmed
        // meanwhile would refuse the ICCID and leave the change half done, so the two together
        // need the right to SIMs from the start.
        if (
          (requested.password != null || requested.securityProfile != null) &&
          !(await requestHasPermission(request, SIM_CHANGE_PERMISSION))
        ) {
          await reply.status(403).send({
            error:
              'An iccid together with a password or security profile needs sims:write; send them in two requests',
            code: 'INSUFFICIENT_PERMISSIONS',
            details: { permission: SIM_CHANGE_PERMISSION },
          });
          return;
        }
        if (await refuseConfirmedSimChange(request, reply, { stationId: id }, requested.iccid))
          return;
      }
      const {
        password,
        securityProfile,
        ocppInterface,
        confirmMayStillSwitch,
        confirmCertificateUnknown,
        availability,
        dataPlan,
        usesUnits,
        ...rest
      } = request.body as z.infer<typeof updateStationBody>;
      const body = { ...rest, ...parseZodRequest(stationPosition, request.body) };
      // Before the security changes below are sent to the station.
      if (body.latitude !== undefined || body.longitude !== undefined) {
        const [stored] = await db
          .select({
            latitude: chargingStations.latitude,
            longitude: chargingStations.longitude,
          })
          .from(chargingStations)
          .where(eq(chargingStations.id, id));
        assertWholePosition(body, stored);
      }
      // Check access to the new site when the station moves. A site-restricted
      // user cannot remove a station from its site (siteId null): only
      // all-site users manage stations without a site.
      if (
        body.siteId !== undefined &&
        (!(await userCanAccessSite(userId, body.siteId)) || !(await siteExists(body.siteId)))
      ) {
        if (body.siteId == null) {
          await reply.status(403).send(STATION_SITE_REQUIRED);
          return;
        }
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      // The model and serial number a station reported at its boot are its own:
      // a change answers 409 before anything else is written, and the update's
      // transaction checks again on the locked row (a boot can report one meanwhile).
      const sendReportedFieldLocked = async (field: ReportedStationField): Promise<void> => {
        await reply.status(409).send({
          error: `The station reports its ${field === 'model' ? 'model' : 'serial number'} when it boots, so it cannot be changed here`,
          code: 'STATION_REPORTED_FIELD_LOCKED',
          field,
        });
      };
      const writesReportedField = body.model !== undefined || body.serialNumber !== undefined;
      if (writesReportedField) {
        const [identity] = await db
          .select(reportedIdentityColumns)
          .from(chargingStations)
          .where(eq(chargingStations.id, id));
        const lockedField = identity == null ? null : reportedFieldChange(identity, body);
        if (lockedField != null) {
          await sendReportedFieldLocked(lockedField);
          return;
        }
      }

      // Password and security profile changes go through the station security
      // service: version-correct OCPP commands, applied only once accepted.
      if (securityProfile != null || password != null) {
        const securityCtx = { actor: getAuditActor(request), log: request.log };
        if (securityProfile != null) {
          await changeSecurityProfile(id, securityProfile, password, securityCtx, {
            ocppInterface,
            confirmMayStillSwitch,
            confirmCertificateUnknown,
          });
        } else if (password != null) {
          await changeStationPassword(id, password, securityCtx);
        }
      }

      const updates: Record<string, unknown> = { ...body, updatedAt: new Date() };
      // A station that moves to another site leaves its circuit (a circuit
      // belongs to one site's panel).
      if (body.siteId !== undefined) updates.circuitId = circuitIdAfterSiteChange(body.siteId);
      // Setting the simulator flag either way settles a recorded conflict.
      if (body.isSimulator !== undefined) updates.simulatorConflictAt = null;

      // When enabling simulator, ensure ocpp_protocol is set so the simulator can negotiate
      // a WebSocket subprotocol. Stations created without an explicit protocol default to 1.6.
      if (body.isSimulator === true) {
        const [current] = await db
          .select({ ocppProtocol: chargingStations.ocppProtocol })
          .from(chargingStations)
          .where(eq(chargingStations.id, id));
        if (current?.ocppProtocol == null) {
          updates.ocppProtocol = 'ocpp1.6';
        }
      }

      const [beforeStation] = await db
        .select()
        .from(chargingStations)
        .where(eq(chargingStations.id, id));

      // A local controller and its members keep their site (plan 8.2): the
      // membership and the controller's site would no longer match.
      if (
        body.siteId !== undefined &&
        beforeStation != null &&
        beforeStation.siteId !== body.siteId &&
        (beforeStation.kind === 'local_controller' || beforeStation.localControllerId != null)
      ) {
        await reply.status(409).send({
          error:
            'This station belongs to a local controller; remove it from its controller before moving it to another site',
          code: 'LOCAL_CONTROLLER_SITE_FIXED',
        });
        return;
      }

      // Enable/disable goes through the station status entry point, which
      // stores the operator's choice and recomputes availability, before the
      // station is told (so the state is right even if the command is lost).
      let availabilityChanged = false;
      let disableStateChanged = false;
      if (availability != null && beforeStation != null) {
        const change = await setStationDisabled(
          client,
          id,
          availability === 'unavailable' ? 'operator' : null,
        );
        availabilityChanged = change.availabilityChanged;
        const [afterInputs] = await db
          .select({
            disabledReason: chargingStations.disabledReason,
            firmwareState: chargingStations.firmwareState,
          })
          .from(chargingStations)
          .where(eq(chargingStations.id, id));
        // The audit follows the operator's choice (and the firmware state an
        // enable clears), not the computed availability, which can stay the
        // same when a connector fault or a station-reported state wins.
        disableStateChanged =
          afterInputs != null &&
          (afterInputs.disabledReason !== beforeStation.disabledReason ||
            afterInputs.firmwareState !== beforeStation.firmwareState);
        // Read after the choice is stored: a running window that covers the station
        // gives it back at its end, now that it is not disabled any more.
        const heldByWindow =
          availability === 'available' && (await loadCoveredStations([id])).has(id);
        if (!heldByWindow) {
          void sendAvailabilityCommand(
            beforeStation.stationId,
            availability === 'unavailable' ? 'Inoperative' : 'Operative',
            request.log,
          );
        }
      }

      // An entered ICCID attaches its SIM, only while the SIM feature is on.
      const canChangeSims =
        body.iccid !== undefined && (await requestHasPermission(request, SIM_CHANGE_PERMISSION));
      const iccidEntry =
        body.iccid !== undefined
          ? {
              // Confirming a SIM needs the right to SIMs, else the entry stays unconfirmed.
              withAllSites: canChangeSims && (await isAllSiteUser(userId)),
              canChangeSims,
              featureOn: isSimFeatureOn(await readSimSettings()),
            }
          : null;
      // The station keeps who entered the ICCID, so a later Refresh
      // attaches it as entered by that person, never as station-reported.
      if (iccidEntry != null) {
        const entered = body.iccid != null && body.iccid.trim() !== '';
        updates.iccidSource = entered ? 'entered' : 'reported';
        updates.iccidEnteredBy = entered ? userId : null;
        updates.iccidEnteredWithAllSites = entered && iccidEntry.withAllSites;
      }

      // A plan choice, an entered ICCID (a confirmed SIM) or a site move can
      // change the station's effective data plan: compare after the commit.
      const planBefore =
        dataPlan !== undefined || iccidEntry != null || body.siteId !== undefined
          ? await snapshotStationDataPlans(
              iccidEntry?.featureOn === true
                ? await stationsAffectedByIccidEntry(id, body.iccid)
                : [id],
              { log: request.log },
            )
          : null;

      // Run the chargingStations UPDATE, any css_stations sync and the entered
      // ICCID atomically so a failure rolls the whole update back instead of
      // leaving the tables out of sync.
      const runUpdate = () =>
        db.transaction(async (tx) => {
          if (writesReportedField) {
            const [locked] = await tx
              .select(reportedIdentityColumns)
              .from(chargingStations)
              .where(eq(chargingStations.id, id))
              .for('update');
            const lockedField = locked == null ? null : reportedFieldChange(locked, body);
            if (lockedField != null) throw new ReportedFieldLockedError(lockedField);
          }
          // The unit writer turns the switch under the station lock its unit
          // writes take, so off never leaves a unit behind; a refusal rolls the
          // whole update back.
          if (usesUnits !== undefined) {
            const switched = await setStationUsesUnits(id, usesUnits, tx);
            if (!switched.ok && switched.reason === 'feature_off')
              throw stationUnitsFeatureOffError();
            if (!switched.ok && switched.reason === 'units_in_use') {
              throw new AppError(
                'Delete the units of this station before turning off Uses Station Units',
                409,
                'STATION_UNITS_IN_USE',
              );
            }
          }
          // The site before the move, read under the row lock, decides the SIM
          // hand-off below.
          const [siteBefore] =
            body.siteId !== undefined
              ? await tx
                  .select({ siteId: chargingStations.siteId })
                  .from(chargingStations)
                  .where(eq(chargingStations.id, id))
                  .for('update')
              : [];
          const [updated] = await tx
            .update(chargingStations)
            .set(updates)
            .where(eq(chargingStations.id, id))
            .returning({
              id: chargingStations.id,
              stationId: chargingStations.stationId,
              siteId: chargingStations.siteId,
              vendorId: chargingStations.vendorId,
              model: chargingStations.model,
              serialNumber: chargingStations.serialNumber,
              firmwareVersion: chargingStations.firmwareVersion,
              availability: chargingStations.availability,
              disabledReason: chargingStations.disabledReason,
              firmwareState: chargingStations.firmwareState,
              onboardingStatus: chargingStations.onboardingStatus,
              isOnline: chargingStations.isOnline,
              isSimulator: chargingStations.isSimulator,
              loadPriority: chargingStations.loadPriority,
              securityProfile: chargingStations.securityProfile,
              pendingSecurityProfile: chargingStations.pendingSecurityProfile,
              ocppProtocol: chargingStations.ocppProtocol,
              hasPassword: sql<boolean>`${chargingStations.basicAuthPasswordHash} IS NOT NULL`,
              portalListed: chargingStations.portalListed,
              usesUnits: chargingStations.usesUnits,
              createdAt: chargingStations.createdAt,
              updatedAt: chargingStations.updatedAt,
            });

          if (updated == null) return null;

          if (beforeStation != null && beforeStation.siteId !== updated.siteId) {
            await markStationMoved(tx, updated.id);
          }
          // The SIM history so far stays with the old site.
          if (siteBefore != null && siteBefore.siteId !== updated.siteId) {
            await handOffStationSimOnSiteMove(
              updated.id,
              siteBefore.siteId,
              { actor: { audit: getAuditActor(request), userId }, log: request.log },
              tx,
            );
          }

          if (body.isSimulator !== undefined) {
            if (body.isSimulator) {
              await enableCssPair(
                {
                  stationId: updated.stationId,
                  ocppProtocol: isOcpp2x(updated.ocppProtocol) ? updated.ocppProtocol : 'ocpp1.6',
                  securityProfile: updated.securityProfile,
                  serverUrl: config.OCPP_SERVER_URL,
                  tlsServerUrl: config.OCPP_TLS_SERVER_URL,
                  password: password ?? null,
                  // SP3 cert population is out of scope for this task
                },
                tx,
              );
            } else {
              await disableCssPair(updated.stationId, tx);
            }
          }

          // An entered ICCID is the operator's word for the SIM: it attaches the
          // SIM, confirmed only when the person has access to every site and the right to
          // SIMs. It never fails the update for a SIM conflict.
          const simAttachment =
            iccidEntry == null
              ? 'off'
              : await enterStationIccid(
                  updated.id,
                  body.iccid ?? null,
                  {
                    actor: { audit: getAuditActor(request), userId },
                    log: request.log,
                    ...iccidEntry,
                  },
                  tx,
                );

          // The audit row's after, with every column its before has.
          const [afterStation] = await tx
            .select()
            .from(chargingStations)
            .where(eq(chargingStations.id, updated.id));
          return { updated, afterStation, simAttachment };
        });
      let result: Awaited<ReturnType<typeof runUpdate>>;
      try {
        result = await runUpdate();
      } catch (err) {
        if (err instanceof ReportedFieldLockedError) {
          await sendReportedFieldLocked(err.field);
          return;
        }
        throw err;
      }

      if (result == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { updated: station, afterStation, simAttachment } = result;
      // First of all: the next start follows the Free Vend and Autocharge of the new site.
      if (body.siteId !== undefined) await invalidateStationSiteCaches(request.log);

      const actor = getAuditActor(request);
      // Determine the most specific action verb
      let action: string = 'updated';
      if (disableStateChanged) {
        action = 'availability_changed';
      } else if (
        beforeStation != null &&
        body.isSimulator != null &&
        body.isSimulator !== beforeStation.isSimulator
      ) {
        action = 'simulator_toggled';
      }
      // A body with only a data plan choice is audited by the data plan
      // service alone (one row per change, none for a no-op).
      const onlyDataPlan =
        dataPlan !== undefined &&
        Object.keys(body).length === 0 &&
        availability == null &&
        password == null &&
        securityProfile == null;
      if (!onlyDataPlan) {
        await writeAudit(
          { table: stationAuditLog, idColumn: 'station_id' },
          {
            entityId: station.id,
            entityIdSnapshot: station.id,
            action,
            ...actor,
            before: beforeStation,
            after: afterStation,
          },
          db,
          request.log,
        );
      }

      if (availabilityChanged || disableStateChanged) {
        await publishStationStatusChanged({ id, siteId: station.siteId }, request.log);
      }
      if (beforeStation != null && beforeStation.siteId !== station.siteId) {
        await publishOcpiStationSiteMove(id, beforeStation.siteId, station.siteId, request.log);
        // The old site's active maintenance window releases the station and the
        // new site's applies at once. Fail-open: the move is stored, and a
        // reconnect re-asserts the new window.
        try {
          await applyStationSiteMove(id, beforeStation.siteId, station.siteId, {
            type: 'operator',
            userId,
          });
        } catch (err) {
          request.log.warn(
            { err, stationId: id },
            'Maintenance hand-off of a moved station failed',
          );
        }
      }

      // The site sets the station's display language and can change its tariff.
      if (beforeStation != null && beforeStation.siteId !== station.siteId) {
        await requestStationMessageRepush(request.log, { stationId: station.id });
        // Fleet cards scoped to chosen sites are listed per site (fail-open).
        await markStationLocalAuthListsChanged([station.id]);
        // Both depot plans lose or gain the station's power.
        for (const siteId of [beforeStation.siteId, station.siteId]) {
          if (siteId != null) {
            await markSitePlanStale(siteId, 'station_moved', request.log, {
              departureAwareOnly: true,
            });
          }
        }
      }

      // The station data plan service writes the choice and its audit row;
      // one push follows for every change of the effective plan.
      if (dataPlan !== undefined) {
        await changeStationDataPlan(id, dataPlan, actor, { log: request.log, push: false });
      }
      if (planBefore != null) await pushStationDataPlanChanges(planBefore, { log: request.log });

      const reply200 = dataPlan !== undefined ? { ...station, dataPlan } : station;
      return simAttachment === 'off' ? reply200 : { ...reply200, simAttachment };
    },
  );

  // The station a request names, when the user may see it (else 404).
  async function stationInScope(
    request: FastifyRequest,
  ): Promise<typeof chargingStations.$inferSelect> {
    const { id } = request.params as z.infer<typeof stationParams>;
    const { userId } = request.user as JwtPayload;
    const siteIds = await getUserSiteIds(userId);
    const [station] = await db.select().from(chargingStations).where(eq(chargingStations.id, id));
    if (station == null || !siteInScope(siteIds, station.siteId)) {
      throw new AppError('Station not found', 404, 'STATION_NOT_FOUND');
    }
    return station;
  }

  async function blockRoute(request: FastifyRequest): Promise<Record<string, unknown>> {
    const station = await blockStation(await stationInScope(request), {
      actor: getAuditActor(request),
      log: request.log,
    });
    // The response schema passes extra fields through, so the password hash
    // is dropped here and only reported as hasPassword. Who entered the
    // ICCID is in no station reply: it would name an all-site user to a
    // site-restricted one, and the reply stays as it was before SIMs.
    const { basicAuthPasswordHash, ...rest } = station;
    const publicStation = Object.fromEntries(
      Object.entries(rest).filter(([key]) => !ICCID_ORIGIN_KEYS.has(key)),
    );
    return { ...publicStation, hasPassword: basicAuthPasswordHash != null };
  }

  app.delete(
    '/stations/:id',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Block a station (the same as POST /v1/stations/{id}/block)',
        description:
          'Blocks the station (onboarding status blocked) instead of deleting it, keeps its history, disables a paired simulator and closes the station connection. To delete a station that never connected, use DELETE /v1/stations/{id}/permanent. Returns 409 STATION_HAS_ACTIVE_SESSION while a charging session is active at the station: stop it first. Returns 409 LOCAL_CONTROLLER_IN_USE for a local controller that still has members or a delegated panel.',
        operationId: 'deleteStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: zodSchema(stationCreated),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith(
            'The station has an active charging session, or it is a local controller with members or a delegated panel',
            [ERROR_CODES.STATION_HAS_ACTIVE_SESSION, ERROR_CODES.LOCAL_CONTROLLER_IN_USE],
          ),
        },
      },
    },
    (request) => blockRoute(request),
  );

  app.post(
    '/stations/:id/block',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Block a station',
        description:
          'The CSMS refuses the connections of a blocked station. Its history stays, a paired simulator stops and the open connection is closed. POST /v1/stations/{id}/unblock puts it back in pending approval. Returns 409 STATION_HAS_ACTIVE_SESSION while a charging session is active at the station: stop it first. Returns 409 LOCAL_CONTROLLER_IN_USE for a local controller that still has members or a delegated panel.',
        operationId: 'blockStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: zodSchema(stationCreated),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith(
            'The station has an active charging session, or it is a local controller with members or a delegated panel',
            [ERROR_CODES.STATION_HAS_ACTIVE_SESSION, ERROR_CODES.LOCAL_CONTROLLER_IN_USE],
          ),
        },
      },
    },
    (request) => blockRoute(request),
  );

  app.delete(
    '/stations/:id/permanent',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Delete a station that never connected',
        description:
          'Deletes a station that was entered by mistake, with its EVSEs, settings and simulator pairing. Only a station that never connected and that no session, payment, log or other record refers to can be deleted (`deletable` in GET /v1/stations/{id}); any other station returns 409 STATION_HAS_RECORDS and is blocked instead. A member of a Local Controller returns 409 STATION_IN_LOCAL_CONTROLLER: remove it there first.',
        operationId: 'deleteUnusedStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: zodSchema(deleteResponse),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('The station has records or belongs to a Local Controller', [
            ERROR_CODES.STATION_HAS_RECORDS,
            ERROR_CODES.STATION_IN_LOCAL_CONTROLLER,
          ]),
        },
      },
    },
    async (request) => {
      await deleteUnusedStation(await stationInScope(request), {
        actor: getAuditActor(request),
        log: request.log,
      });
      return { status: 'deleted' };
    },
  );

  app.get(
    '/stations/:id/connectors',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List EVSEs and connectors for a station',
        operationId: 'listStationConnectors',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: arrayResponse(evseDetail),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const rows = await db
        .select({
          evseDbId: evses.id,
          evseId: evses.evseId,
          evseAutoCreated: evses.autoCreated,
          evseRetiredAt: evses.retiredAt,
          unitId: evses.unitId,
          unitName: stationUnits.name,
          connectorId: connectors.connectorId,
          connectorType: connectors.connectorType,
          maxPowerKw: connectors.maxPowerKw,
          maxCurrentAmps: connectors.maxCurrentAmps,
          connectorStatus: connectors.status,
          connectorAutoCreated: connectors.autoCreated,
          connectorRetiredAt: connectors.retiredAt,
          isIdling: sql<boolean>`EXISTS (
            SELECT 1 FROM charging_sessions cs
            WHERE cs.connector_id = ${connectors.id}
              AND cs.status = 'active'
              AND cs.idle_started_at IS NOT NULL
          )`,
        })
        .from(evses)
        .leftJoin(connectors, eq(connectors.evseId, evses.id))
        .leftJoin(stationUnits, eq(stationUnits.id, evses.unitId))
        .where(eq(evses.stationId, id))
        .orderBy(evses.evseId, connectors.connectorId);

      const grouped = new Map<
        number,
        {
          id: string;
          evseId: number;
          autoCreated: boolean;
          retiredAt: Date | null;
          unitId: string | null;
          unitName: string | null;
          connectors: {
            connectorId: number;
            connectorType: string | null;
            maxPowerKw: string | null;
            maxCurrentAmps: number | null;
            status: string;
            autoCreated: boolean;
            isIdling: boolean;
            retiredAt: Date | null;
          }[];
        }
      >();

      for (const row of rows) {
        if (!grouped.has(row.evseId)) {
          grouped.set(row.evseId, {
            id: row.evseDbId,
            evseId: row.evseId,
            autoCreated: row.evseAutoCreated,
            retiredAt: row.evseRetiredAt,
            unitId: row.unitId,
            unitName: row.unitName,
            connectors: [],
          });
        }
        const evse = grouped.get(row.evseId);
        if (row.connectorId != null && evse != null) {
          evse.connectors.push({
            connectorId: row.connectorId,
            connectorType: row.connectorType,
            maxPowerKw: row.maxPowerKw,
            maxCurrentAmps: row.maxCurrentAmps,
            status: row.connectorStatus ?? 'unavailable',
            autoCreated: row.connectorAutoCreated ?? false,
            isIdling: row.isIdling,
            retiredAt: row.connectorRetiredAt,
          });
        }
      }

      return [...grouped.values()];
    },
  );

  const evseParams = z.object({
    id: ID_PARAMS.stationId.describe('Station ID'),
    evseId: z.coerce.number().int().min(1).describe('OCPP EVSE ID (integer)'),
  });

  const connectorParams = z.object({
    id: ID_PARAMS.stationId.describe('Station ID'),
    evseId: z.coerce.number().int().min(1).describe('OCPP EVSE ID (integer)'),
    connectorId: z.coerce.number().int().min(1).describe('OCPP connector ID (integer)'),
  });

  const connectorTypes = OPERATOR_CONNECTOR_TYPES;

  // An EVSE or connector write can change the station's charging kind (AC or
  // DC): the kind is read before the write and, after a successful reply, the
  // station gets the charging reading values of its new kind.
  const chargingKindBefore = new WeakMap<
    FastifyRequest,
    Awaited<ReturnType<typeof snapshotStationDataPlans>>
  >();
  const snapshotChargingKind = async (request: FastifyRequest): Promise<void> => {
    const { id } = request.params as { id: string };
    chargingKindBefore.set(request, await snapshotStationDataPlans([id], { log: request.log }));
  };
  // onSend: the write committed and the reply status is known; the push runs
  // before the reply goes out (fail-open, it never changes the reply).
  const pushChargingKindChange = async (
    request: FastifyRequest,
    reply: FastifyReply,
    payload: unknown,
  ): Promise<unknown> => {
    const before = chargingKindBefore.get(request);
    chargingKindBefore.delete(request);
    if (before != null && reply.statusCode < 300) {
      await pushStationDataPlanChanges(before, { log: request.log });
    }
    return payload;
  };

  const createEvseBody = z.object({
    evseId: z.number().int().min(1).describe('OCPP EVSE ID (integer)'),
    connectors: z
      .array(
        z.object({
          connectorId: z.number().int().min(1).describe('OCPP connector ID (integer)'),
          connectorType: z.enum(connectorTypes).describe('Connector plug type'),
          maxPowerKw: connectorPowerKwSchema().describe(
            'Maximum power output in kW, at least 0.1, at most 2 decimals (7.4)',
          ),
          maxCurrentAmps: connectorCurrentAmpsSchema()
            .optional()
            .describe('Maximum current output in amps, at least 0.1, at most 1 decimal (31.5)'),
        }),
      )
      .min(1)
      .refine((arr) => new Set(arr.map((c) => c.connectorId)).size === arr.length, {
        error: 'Connector IDs within an EVSE must be unique',
      }),
  });

  // POST /stations/:id/evses - Add an EVSE with connectors
  app.post(
    '/stations/:id/evses',
    {
      onRequest: [authorize('stations:write')],
      preHandler: snapshotChargingKind,
      onSend: pushChargingKindChange,
      schema: {
        tags: ['Stations'],
        summary: 'Add an EVSE with connectors to a station',
        description:
          'Inserts a new EVSE row plus its connector rows in a single request. The EVSE starts with status=unavailable until the station reports a StatusNotification. Returns 409 if the OCPP evseId already exists on the station.',
        operationId: 'addStationEvse',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(createEvseBody),
        response: {
          201: itemResponse(evseResponse),
          400: errorWith('Invalid connector numbering or rating', [
            ERROR_CODES.CONNECTOR_ID_MISMATCH,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Duplicate evse id', [ERROR_CODES.DUPLICATE_EVSE_ID]),
          500: errorWith('Internal error', [ERROR_CODES.INTERNAL_ERROR]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const body = parseZodRequest(createEvseBody, request.body);

      // Verify station exists
      const [station] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // OCPP 1.6 has no EVSEs: connector N is stored as EVSE N / connector N,
      // which is how the station's StatusNotification for connector N lands.
      if (
        station.ocppProtocol === 'ocpp1.6' &&
        (body.connectors.length !== 1 || body.connectors[0]?.connectorId !== body.evseId)
      ) {
        await reply.status(400).send({
          error: 'An OCPP 1.6 EVSE has exactly one connector with the same number as the EVSE',
          code: 'CONNECTOR_ID_MISMATCH',
        });
        return;
      }

      // Check for duplicate evseId
      const [existing] = await db
        .select({ id: evses.id })
        .from(evses)
        .where(and(eq(evses.stationId, id), eq(evses.evseId, body.evseId)));
      if (existing != null) {
        await reply.status(409).send({
          error: `EVSE ID ${String(body.evseId)} already exists on this station`,
          code: 'DUPLICATE_EVSE_ID',
          details: { evseId: body.evseId },
        });
        return;
      }

      // The pre-check above is racy: two concurrent POSTs with the same
      // (stationId, evseId) can both pass it, then one wins the INSERT and
      // the other hits the unique constraint. Catch SQLSTATE 23505 here and
      // return 409 instead of leaking a 500. The EVSE, its connectors and the
      // simulator mirror commit together, so a failure never leaves an EVSE
      // without connectors.
      let created;
      try {
        created = await db.transaction(async (tx) => {
          const [evseRow] = await tx
            .insert(evses)
            .values({ stationId: id, evseId: body.evseId })
            .returning();
          if (evseRow == null) return null;
          const connectorRows = await tx
            .insert(connectors)
            .values(
              body.connectors.map((c) => ({
                evseId: evseRow.id,
                connectorId: c.connectorId,
                connectorType: c.connectorType,
                maxPowerKw: String(c.maxPowerKw),
                maxCurrentAmps: c.maxCurrentAmps,
                status: 'unavailable' as const,
              })),
            )
            .returning();
          await mirrorCssConnectors(
            tx,
            station.stationId,
            body.connectors.map((c) => ({ evseId: body.evseId, ...c })),
          );
          return { evse: evseRow, connectorRows };
        });
      } catch (err) {
        if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
          await reply.status(409).send({
            error: `EVSE ID ${String(body.evseId)} already exists on this station`,
            code: 'DUPLICATE_EVSE_ID',
            details: { evseId: body.evseId },
          });
          return;
        }
        throw err;
      }
      if (created == null) {
        await reply.status(500).send({ error: 'Failed to create EVSE', code: 'INTERNAL_ERROR' });
        return;
      }
      const { evse, connectorRows } = created;

      await auditStationChange(request, id, 'evse_changed', {
        after: {
          evseId: evse.evseId,
          connectors: connectorRows.map((c) => ({
            connectorId: c.connectorId,
            connectorType: c.connectorType,
            maxPowerKw: c.maxPowerKw,
            maxCurrentAmps: c.maxCurrentAmps,
          })),
        },
        notes: `EVSE ${String(evse.evseId)} added`,
      });

      await reply.status(201).send({
        evseId: evse.evseId,
        connectors: connectorRows.map((c) => ({
          connectorId: c.connectorId,
          connectorType: c.connectorType,
          maxPowerKw: c.maxPowerKw,
          maxCurrentAmps: c.maxCurrentAmps,
          status: c.status,
        })),
      });
    },
  );

  const updateEvseBody = z.object({
    connectors: z.array(
      z.object({
        connectorId: z.number().int().min(1).describe('OCPP connector ID (integer)'),
        connectorType: z.enum(connectorTypes).optional().describe('Connector plug type'),
        maxPowerKw: connectorPowerKwSchema()
          .optional()
          .describe('Maximum power output in kW, at least 0.1, at most 2 decimals (7.4)'),
        maxCurrentAmps: connectorCurrentAmpsSchema()
          .nullable()
          .optional()
          .describe(
            'Maximum current output in amps, at least 0.1, at most 1 decimal (31.5); null removes it (refused while the unit of the EVSE has a load budget that needs it)',
          ),
      }),
    ),
  });

  // PATCH /stations/:id/evses/:evseId - Update connectors on an EVSE
  app.patch(
    '/stations/:id/evses/:evseId',
    {
      onRequest: [authorize('stations:write')],
      preHandler: snapshotChargingKind,
      onSend: pushChargingKindChange,
      schema: {
        tags: ['Stations'],
        summary: 'Update connectors on an EVSE',
        description:
          'Left out fields and connectors keep their values. A change that leaves a connector with neither maxPowerKw nor maxCurrentAmps answers 400 CONNECTOR_RATING_REQUIRED, whatever its type; a connector the request does not change is not checked. NACS, GB/T and Tesla connectors always need maxPowerKw.',
        operationId: 'updateStationEvse',
        security: [{ bearerAuth: [] }],
        params: zodSchema(evseParams),
        body: zodSchema(updateEvseBody),
        response: {
          200: itemResponse(evseResponse),
          400: errorWith('Invalid connector rating', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.CONNECTOR_RATING_REQUIRED,
            ERROR_CODES.UNIT_BUDGET_NEEDS_CONNECTOR_RATING,
          ]),
          404: errorWith('Resource not found', [
            ERROR_CODES.CONNECTOR_NOT_FOUND,
            ERROR_CODES.EVSE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, evseId: ocppEvseId } = request.params as z.infer<typeof evseParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const body = parseZodRequest(updateEvseBody, request.body);

      // Look up EVSE by station UUID + OCPP evseId
      const [evse] = await db
        .select({
          id: evses.id,
          evseId: evses.evseId,
          stationOcppId: chargingStations.stationId,
        })
        .from(evses)
        .innerJoin(chargingStations, eq(chargingStations.id, evses.stationId))
        .where(and(eq(evses.stationId, id), eq(evses.evseId, ocppEvseId)));
      if (evse == null) {
        await reply.status(404).send({ error: 'EVSE not found', code: 'EVSE_NOT_FOUND' });
        return;
      }

      // Pre-validate that every connectorId in the body exists on this EVSE
      // before issuing any UPDATE. Without this pre-check the loop below
      // would commit the first N successful UPDATEs and then 404 on the
      // first missing connector, leaving the EVSE in a partial state where
      // some connectors had the new values and others did not.
      const requestedConnectorIds = body.connectors.map((c) => c.connectorId);
      const existingConnectors = await db
        .select({
          connectorId: connectors.connectorId,
          connectorType: connectors.connectorType,
          maxPowerKw: connectors.maxPowerKw,
          maxCurrentAmps: connectors.maxCurrentAmps,
        })
        .from(connectors)
        .where(
          and(
            eq(connectors.evseId, evse.id),
            inArray(connectors.connectorId, requestedConnectorIds),
          ),
        );
      if (existingConnectors.length !== requestedConnectorIds.length) {
        const found = new Set(existingConnectors.map((c) => c.connectorId));
        const missing = requestedConnectorIds.find((cid) => !found.has(cid));
        await reply.status(404).send({
          error: `Connector ${String(missing)} not found on this EVSE`,
          code: 'CONNECTOR_NOT_FOUND',
        });
        return;
      }

      // A NACS, GB/T or Tesla connector needs its maximum power: it decides
      // AC or DC, and so the tariffs that price it.
      for (const c of body.connectors) {
        const stored = existingConnectors.find((e) => e.connectorId === c.connectorId);
        const type = c.connectorType ?? stored?.connectorType ?? null;
        const power = c.maxPowerKw ?? stored?.maxPowerKw ?? null;
        if (connectorNeedsMaxPower(type) && power == null) {
          await reply.status(400).send({
            error: CONNECTOR_MAX_POWER_REQUIRED_MESSAGE,
            code: 'VALIDATION_ERROR',
            details: { field: 'maxPowerKw', connectorId: c.connectorId },
          });
          return;
        }
      }

      // Single transaction so a mid-loop failure rolls back everything.
      const refusal = await db.transaction(async (tx) => {
        const refused = await findRatingRefusal(tx, evse.id, body.connectors);
        if (refused != null) return refused;
        for (const c of body.connectors) {
          const updates: Record<string, unknown> = { updatedAt: new Date() };
          if (c.connectorType != null) updates['connectorType'] = c.connectorType;
          if (c.maxPowerKw != null) updates['maxPowerKw'] = String(c.maxPowerKw);
          if (c.maxCurrentAmps !== undefined) updates['maxCurrentAmps'] = c.maxCurrentAmps;

          await tx
            .update(connectors)
            .set(updates)
            .where(and(eq(connectors.evseId, evse.id), eq(connectors.connectorId, c.connectorId)));
        }
        await mirrorCssConnectors(
          tx,
          evse.stationOcppId,
          body.connectors.map((c) => ({ evseId: evse.evseId, ...c })),
        );
        return null;
      });
      if (refusal != null) {
        const { code, details } = refusal;
        await reply.status(400).send({ error: ERROR_MESSAGES[code], code, details });
        return;
      }

      // Return updated EVSE with connectors
      const updatedConnectors = await db
        .select({
          connectorId: connectors.connectorId,
          connectorType: connectors.connectorType,
          maxPowerKw: connectors.maxPowerKw,
          maxCurrentAmps: connectors.maxCurrentAmps,
          status: connectors.status,
        })
        .from(connectors)
        .where(eq(connectors.evseId, evse.id))
        .orderBy(connectors.connectorId);

      // Audit the changed connector fields only (before from the pre-check read).
      const auditBefore: Record<string, unknown>[] = [];
      const auditAfter: Record<string, unknown>[] = [];
      for (const c of body.connectors) {
        const prev = existingConnectors.find((e) => e.connectorId === c.connectorId);
        const next = updatedConnectors.find((u) => u.connectorId === c.connectorId);
        if (prev == null || next == null) continue;
        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        for (const key of ['connectorType', 'maxPowerKw', 'maxCurrentAmps'] as const) {
          if (String(prev[key]) !== String(next[key])) {
            before[key] = prev[key];
            after[key] = next[key];
          }
        }
        if (Object.keys(after).length > 0) {
          auditBefore.push({ connectorId: c.connectorId, ...before });
          auditAfter.push({ connectorId: c.connectorId, ...after });
        }
      }
      if (auditAfter.length > 0) {
        await auditStationChange(request, id, 'evse_changed', {
          before: { evseId: evse.evseId, connectors: auditBefore },
          after: { evseId: evse.evseId, connectors: auditAfter },
          notes: `EVSE ${String(evse.evseId)} connectors updated`,
        });
      }

      return {
        evseId: evse.evseId,
        connectors: updatedConnectors,
      };
    },
  );

  // POST /stations/:id/evses/:evseId/refresh-status -- TriggerMessage(StatusNotification)
  // and wait for the station to report back. Works for both OCPP 1.6 and 2.1; the helper
  // builds the version-specific payload internally.
  app.post(
    '/stations/:id/evses/:evseId/refresh-status',
    {
      onRequest: [authorizeStationWrite('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: "Force the station to re-report this EVSE's connector status",
        description:
          'Dispatches TriggerMessage(StatusNotification) for the first connector on the EVSE and waits for the station to report back. Returns the fresh status; returns null status when the station is offline or fails to respond within the trigger window.',
        operationId: 'refreshEvseConnectorStatus',
        security: [{ bearerAuth: [] }],
        params: zodSchema(evseParams),
        response: {
          200: itemResponse(
            z
              .object({
                status: z.string().describe('Fresh connector status reported by the station'),
              })
              .loose(),
          ),
          400: errorWith('Station is offline', [ERROR_CODES.STATION_OFFLINE]),
          404: errorWith('Resource not found', [
            ERROR_CODES.CONNECTOR_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          502: errorWith('Station rejected the status check', [ERROR_CODES.STATUS_CHECK_REJECTED]),
          504: errorWith('Station did not report a fresh status in time', [
            ERROR_CODES.STATION_TIMEOUT,
            ERROR_CODES.STATUS_CHECK_TIMEOUT,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, evseId: ocppEvseId } = request.params as z.infer<typeof evseParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [station] = await db
        .select({
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      if (!station.isOnline) {
        await sendStatusCheckError(reply, 'STATION_OFFLINE');
        return;
      }

      // First connector on the EVSE -- TriggerMessage takes a single connector_id.
      // For multi-connector EVSEs we cycle through; for the typical 1-connector case
      // this just fetches that one.
      const connectorRows = await db.execute<{ connector_id: number }>(
        sql`SELECT c.connector_id FROM connectors c
            JOIN evses e ON c.evse_id = e.id
            WHERE e.station_id = ${id} AND e.evse_id = ${ocppEvseId}
            ORDER BY c.connector_id ASC LIMIT 1`,
      );
      const connectorRow = connectorRows[0];
      if (connectorRow == null) {
        await reply.status(404).send({ error: 'Connector not found', code: 'CONNECTOR_NOT_FOUND' });
        return;
      }

      const result = await triggerAndWaitForStatus(
        station.stationId,
        ocppEvseId,
        connectorRow.connector_id,
        id,
        station.ocppProtocol ?? undefined,
      );
      if (result.errorCode != null) {
        await sendStatusCheckError(reply, result.errorCode);
        return;
      }
      return { status: result.status };
    },
  );

  // POST /stations/:id/evses/:evseId/stop-active-session -- forcibly stop whatever
  // session is currently active on this EVSE. Used to recover from stuck sessions
  // (e.g. simulator never sends StopTransaction, station firmware glitches).
  app.post(
    '/stations/:id/evses/:evseId/stop-active-session',
    {
      onRequest: [authorize(...ocppCommandRoutePermissions('RequestStopTransaction'))],
      schema: {
        tags: ['Stations'],
        summary: 'Force-stop the active charging session on this EVSE',
        description:
          'Sends RequestStopTransaction (OCPP 2.1) or RemoteStopTransaction (OCPP 1.6) and waits up to 35s for the station response. If the station rejects with reasonCode=TxNotFound (a "ghost session" where the CSMS thinks a transaction is active but the station has no record), the API asks the OCPP server to end the session the normal way (completed at its last metered energy, final cost, settlement, receipt) and returns ghostRecovered=true. Returns 404 if no active session exists on the EVSE, 409 SESSION_STOP_REJECTED if the station refuses the stop (the session keeps charging), 409 SESSION_STOP_QUEUED when the station is not connected (the OCPP server queues the stop and sends it when the station reconnects; the session stays active until then, and POST /v1/sessions/{id}/end ends it without the station), 504 if the station does not respond within the timeout window.',
        operationId: 'stopActiveEvseSession',
        security: [{ bearerAuth: [] }],
        params: zodSchema(evseParams),
        response: {
          200: itemResponse(
            z
              .object({
                sessionId: z
                  .string()
                  .describe('Internal identifier of the session that was stopped or recovered'),
                transactionId: z
                  .string()
                  .describe('OCPP transaction id of the session that was stopped or recovered'),
                ghostRecovered: z
                  .boolean()
                  .describe(
                    'True when the station rejected with TxNotFound and the session end was requested',
                  ),
              })
              .loose(),
          ),
          404: errorWith('Resource not found', [
            ERROR_CODES.EVSE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith('Station refused the stop, or is offline and gets it when it reconnects', [
            ERROR_CODES.SESSION_STOP_REJECTED,
            ERROR_CODES.SESSION_STOP_QUEUED,
          ]),
          504: errorWith('Station timeout', [ERROR_CODES.STATION_TIMEOUT]),
        },
      },
      // The stop (and a ghost session end) changes the session lists and detail.
      config: { invalidatesCacheTags: ['sessions'] },
    },
    async (request, reply) => {
      const { id, evseId: ocppEvseId } = request.params as z.infer<typeof evseParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [station] = await db
        .select({
          stationId: chargingStations.stationId,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [evse] = await db
        .select({ id: evses.id })
        .from(evses)
        .where(and(eq(evses.stationId, id), eq(evses.evseId, ocppEvseId)));
      if (evse == null) {
        await reply.status(404).send({ error: 'EVSE not found', code: 'EVSE_NOT_FOUND' });
        return;
      }

      const [activeSession] = await db
        .select({ id: chargingSessions.id, transactionId: chargingSessions.transactionId })
        .from(chargingSessions)
        .where(and(eq(chargingSessions.evseId, evse.id), eq(chargingSessions.status, 'active')))
        .limit(1);
      if (activeSession == null) {
        await reply
          .status(404)
          .send({ error: 'No active session on this EVSE', code: 'NO_ACTIVE_SESSION' });
        return;
      }

      const cmdResult = await sendOcppCommandAndWait(station.stationId, 'RequestStopTransaction', {
        transactionId: activeSession.transactionId,
      });

      const status = cmdResult.response?.['status'] as string | undefined;
      const statusInfo = cmdResult.response?.['statusInfo'] as { reasonCode?: string } | undefined;
      const isGhost =
        cmdResult.error == null && status === 'Rejected' && statusInfo?.reasonCode === 'TxNotFound';

      // Like the generic command routes, the dispatch is audited with its
      // outcome whether the station accepted, refused or never answered.
      const stopOutcome =
        cmdResult.queued === true
          ? 'queued'
          : cmdResult.error != null
            ? cmdResult.timedOut === true
              ? 'timeout'
              : `error: ${cmdResult.error}`
            : (status ?? 'unknown');
      await auditStationChange(request, id, 'command_dispatched', {
        after: {
          action: 'RequestStopTransaction',
          payload: { transactionId: activeSession.transactionId },
          sessionId: activeSession.id,
          evseId: ocppEvseId,
          outcome: stopOutcome,
          ghostRecovered: isGhost,
        },
        notes: `RequestStopTransaction (${stopOutcome})${isGhost ? ', ghost session end requested' : ''}`,
      });
      // The session's own history records the operator's stop with its outcome
      // (the station's Ended, or the OCPP server's ghost end, then closes it).
      await writeAudit(
        { table: sessionAuditLog, idColumn: 'session_id' },
        {
          entityId: activeSession.id,
          entityIdSnapshot: activeSession.id,
          action: 'stopped_by_csms',
          ...getAuditActor(request),
          // The session stays active until its end is processed (its own row).
          facts: {
            action: 'RequestStopTransaction',
            transactionId: activeSession.transactionId,
            evseId: ocppEvseId,
            outcome: stopOutcome,
            ghostRecovered: isGhost,
          },
          notes: isGhost
            ? 'Operator stop: the station has no such transaction, session end requested'
            : `Operator stop (${stopOutcome})`,
        },
        db,
        request.log,
      );

      if (cmdResult.queued === true) {
        // The OCPP server holds the stop in the offline command queue and
        // sends it when the station reconnects: the session keeps running
        // until then.
        await reply.status(409).send({
          error: 'Station is offline; the stop is sent when it reconnects',
          code: 'SESSION_STOP_QUEUED',
        });
        return;
      }

      if (cmdResult.error != null) {
        await reply.status(504).send({ error: 'Station did not respond', code: 'STATION_TIMEOUT' });
        return;
      }

      if (isGhost) {
        // Ghost session: ended completed and billed by the OCPP server.
        await requestSessionEnd(activeSession.id, 'GhostRecovered', request.log);
        request.log.info(
          { sessionId: activeSession.id, transactionId: activeSession.transactionId },
          'Ghost session recovered: station returned TxNotFound, session end requested',
        );
        return {
          sessionId: activeSession.id,
          transactionId: activeSession.transactionId,
          ghostRecovered: true,
        };
      }

      if (status !== 'Accepted') {
        // Refused: the car keeps charging, so nobody is told that it stops.
        await reply.status(409).send({
          error: `Station rejected the stop request: ${status ?? 'Unknown'}`,
          code: 'SESSION_STOP_REJECTED',
        });
        return;
      }

      // Station accepted the stop. The natural TransactionEvent.Ended will close
      // the session in the projection.
      return {
        sessionId: activeSession.id,
        transactionId: activeSession.transactionId,
        ghostRecovered: false,
      };
    },
  );

  const addConnectorBody = z.object({
    connectorId: z.number().int().min(1).describe('OCPP connector ID (integer)'),
    connectorType: z.enum(connectorTypes).describe('Connector plug type'),
    maxPowerKw: connectorPowerKwSchema().describe(
      'Maximum power output in kW, at least 0.1, at most 2 decimals (7.4)',
    ),
    maxCurrentAmps: connectorCurrentAmpsSchema()
      .optional()
      .describe('Maximum current output in amps, at least 0.1, at most 1 decimal (31.5)'),
  });

  // POST /stations/:id/evses/:evseId/connectors - Add a connector to an EVSE
  app.post(
    '/stations/:id/evses/:evseId/connectors',
    {
      onRequest: [authorize('stations:write')],
      preHandler: snapshotChargingKind,
      onSend: pushChargingKindChange,
      schema: {
        tags: ['Stations'],
        summary: 'Add a connector to an EVSE',
        operationId: 'addStationConnector',
        security: [{ bearerAuth: [] }],
        params: zodSchema(evseParams),
        body: zodSchema(addConnectorBody),
        response: {
          201: itemResponse(connectorResponse),
          400: errorWith('Invalid connector numbering or rating', [
            ERROR_CODES.CONNECTOR_ID_MISMATCH,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('Resource not found', [
            ERROR_CODES.EVSE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith('Duplicate connector id', [ERROR_CODES.DUPLICATE_CONNECTOR_ID]),
          500: errorWith('Internal server error', [ERROR_CODES.INTERNAL_ERROR]),
        },
      },
    },
    async (request, reply) => {
      const { id, evseId: ocppEvseId } = request.params as z.infer<typeof evseParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const body = parseZodRequest(addConnectorBody, request.body);

      // Look up EVSE
      const [evse] = await db
        .select({
          id: evses.id,
          stationOcppId: chargingStations.stationId,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(evses)
        .innerJoin(chargingStations, eq(chargingStations.id, evses.stationId))
        .where(and(eq(evses.stationId, id), eq(evses.evseId, ocppEvseId)));
      if (evse == null) {
        await reply.status(404).send({ error: 'EVSE not found', code: 'EVSE_NOT_FOUND' });
        return;
      }

      // A 1.6 EVSE holds only connector N (its own number).
      if (evse.ocppProtocol === 'ocpp1.6' && body.connectorId !== ocppEvseId) {
        await reply.status(400).send({
          error: 'An OCPP 1.6 EVSE has exactly one connector with the same number as the EVSE',
          code: 'CONNECTOR_ID_MISMATCH',
        });
        return;
      }

      // Check for duplicate connectorId
      const [existing] = await db
        .select({ id: connectors.id })
        .from(connectors)
        .where(and(eq(connectors.evseId, evse.id), eq(connectors.connectorId, body.connectorId)));
      if (existing != null) {
        await reply.status(409).send({
          error: `Connector ID ${String(body.connectorId)} already exists on this EVSE`,
          code: 'DUPLICATE_CONNECTOR_ID',
          details: { connectorId: body.connectorId },
        });
        return;
      }

      // Pre-check is racy across concurrent requests; catch the unique
      // violation and return a clean 409 instead of leaking a 500. The
      // connector and its simulator mirror commit together.
      let connector;
      try {
        connector = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(connectors)
            .values({
              evseId: evse.id,
              connectorId: body.connectorId,
              connectorType: body.connectorType,
              maxPowerKw: String(body.maxPowerKw),
              maxCurrentAmps: body.maxCurrentAmps,
              status: 'unavailable',
            })
            .returning();
          await mirrorCssConnectors(tx, evse.stationOcppId, [{ evseId: ocppEvseId, ...body }]);
          return row;
        });
      } catch (err) {
        if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
          await reply.status(409).send({
            error: `Connector ID ${String(body.connectorId)} already exists on this EVSE`,
            code: 'DUPLICATE_CONNECTOR_ID',
            details: { connectorId: body.connectorId },
          });
          return;
        }
        throw err;
      }
      if (connector == null) {
        await reply
          .status(500)
          .send({ error: 'Failed to create connector', code: 'INTERNAL_ERROR' });
        return;
      }

      await auditStationChange(request, id, 'evse_changed', {
        after: {
          evseId: ocppEvseId,
          connectors: [
            {
              connectorId: connector.connectorId,
              connectorType: connector.connectorType,
              maxPowerKw: connector.maxPowerKw,
              maxCurrentAmps: connector.maxCurrentAmps,
            },
          ],
        },
        notes: `Connector ${String(connector.connectorId)} added to EVSE ${String(ocppEvseId)}`,
      });

      await reply.status(201).send({
        connectorId: connector.connectorId,
        connectorType: connector.connectorType,
        maxPowerKw: connector.maxPowerKw,
        maxCurrentAmps: connector.maxCurrentAmps,
        status: connector.status,
      });
    },
  );

  // DELETE /stations/:id/evses/:evseId - Remove an EVSE and all its connectors
  app.delete(
    '/stations/:id/evses/:evseId',
    {
      onRequest: [authorize('stations:write')],
      preHandler: snapshotChargingKind,
      onSend: pushChargingKindChange,
      schema: {
        tags: ['Stations'],
        summary: 'Delete an EVSE and all its connectors',
        description:
          'Removes the EVSE row and cascade-deletes its connectors, and removes them from a paired simulator. Returns 409 CONNECTOR_OCCUPIED if any connector on the EVSE is currently occupied (active session, charging, or any in-use status), and 409 EVSE_HAS_HISTORY when sessions, reservations or meter values refer to the EVSE or its connectors.',
        operationId: 'deleteStationEvse',
        security: [{ bearerAuth: [] }],
        params: zodSchema(evseParams),
        response: {
          200: zodSchema(deleteResponse),
          404: errorWith('Resource not found', [
            ERROR_CODES.EVSE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith('Connector occupied or EVSE with history', [
            ERROR_CODES.CONNECTOR_OCCUPIED,
            ERROR_CODES.EVSE_HAS_HISTORY,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, evseId: ocppEvseId } = request.params as z.infer<typeof evseParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // Look up EVSE
      const [evse] = await db
        .select({ id: evses.id })
        .from(evses)
        .where(and(eq(evses.stationId, id), eq(evses.evseId, ocppEvseId)));
      if (evse == null) {
        await reply.status(404).send({ error: 'EVSE not found', code: 'EVSE_NOT_FOUND' });
        return;
      }

      // Reject if any connector is in use. Source list:
      // REMOVAL_BLOCKING_STATUSES.
      const [inUse] = await db
        .select({ id: connectors.id })
        .from(connectors)
        .where(
          and(
            eq(connectors.evseId, evse.id),
            sql`${connectors.status} IN (${sql.join(
              REMOVAL_BLOCKING_STATUSES.map((s) => sql`${s}`),
              sql`, `,
            )})`,
          ),
        );
      if (inUse != null) {
        await reply.status(409).send({
          error: 'Cannot delete EVSE with occupied connectors',
          code: 'CONNECTOR_OCCUPIED',
        });
        return;
      }

      // OCPI 8.1: an EVSE is never deleted for roaming partners. Its site
      // keeps serving it as REMOVED (ocpi_removed_evses), recorded with the
      // delete, and the location is pushed.
      const [owner] = await db
        .select({ siteId: chargingStations.siteId, stationOcppId: chargingStations.stationId })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      const siteId = owner?.siteId ?? null;
      try {
        await db.transaction(async (tx) => {
          if (siteId != null) await recordRemovedOcpiEvses(siteId, [evse.id], tx);
          await tx.delete(evses).where(eq(evses.id, evse.id));
          // The paired simulator stops reporting it, so the CSMS does not
          // create it again from its next StatusNotification.
          if (owner != null) await removeCssConnectors(tx, owner.stationOcppId, ocppEvseId);
        });
      } catch (err) {
        // Sessions, reservations and meter values keep their EVSE and
        // connector: an EVSE with history stays.
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
          await reply.status(409).send(EVSE_HAS_HISTORY);
          return;
        }
        throw err;
      }
      await auditStationChange(request, id, 'evse_changed', {
        before: { evseId: ocppEvseId },
        notes: `EVSE ${String(ocppEvseId)} deleted`,
      });
      if (siteId != null) await publishOcpiLocationPush(siteId, null, request.log);
      return { status: 'deleted' };
    },
  );

  // DELETE /stations/:id/evses/:evseId/connectors/:connectorId - Remove a connector
  app.delete(
    '/stations/:id/evses/:evseId/connectors/:connectorId',
    {
      onRequest: [authorize('stations:write')],
      preHandler: snapshotChargingKind,
      onSend: pushChargingKindChange,
      schema: {
        tags: ['Stations'],
        summary: 'Delete a connector from an EVSE',
        description:
          'Removes the connector, also from a paired simulator. Returns 409 CONNECTOR_OCCUPIED when the connector is in use, and 409 EVSE_HAS_HISTORY when sessions or reservations refer to it.',
        operationId: 'deleteStationConnector',
        security: [{ bearerAuth: [] }],
        params: zodSchema(connectorParams),
        response: {
          200: zodSchema(deleteResponse),
          404: errorWith('Resource not found', [
            ERROR_CODES.CONNECTOR_NOT_FOUND,
            ERROR_CODES.EVSE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith('Connector occupied or with history', [
            ERROR_CODES.CONNECTOR_OCCUPIED,
            ERROR_CODES.EVSE_HAS_HISTORY,
          ]),
        },
      },
    },
    async (request, reply) => {
      const {
        id,
        evseId: ocppEvseId,
        connectorId: ocppConnectorId,
      } = request.params as z.infer<typeof connectorParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // Look up EVSE
      const [evse] = await db
        .select({
          id: evses.id,
          stationOcppId: chargingStations.stationId,
          siteId: chargingStations.siteId,
        })
        .from(evses)
        .innerJoin(chargingStations, eq(chargingStations.id, evses.stationId))
        .where(and(eq(evses.stationId, id), eq(evses.evseId, ocppEvseId)));
      if (evse == null) {
        await reply.status(404).send({ error: 'EVSE not found', code: 'EVSE_NOT_FOUND' });
        return;
      }

      // Find the connector
      const [connector] = await db
        .select({
          id: connectors.id,
          status: connectors.status,
          connectorType: connectors.connectorType,
          maxPowerKw: connectors.maxPowerKw,
        })
        .from(connectors)
        .where(and(eq(connectors.evseId, evse.id), eq(connectors.connectorId, ocppConnectorId)));
      if (connector == null) {
        await reply.status(404).send({ error: 'Connector not found', code: 'CONNECTOR_NOT_FOUND' });
        return;
      }

      // Reject if in use. Source: REMOVAL_BLOCKING_STATUSES.
      if (isStatusIn(REMOVAL_BLOCKING_STATUSES, connector.status)) {
        await reply.status(409).send({
          error: 'Cannot delete occupied connector',
          code: 'CONNECTOR_OCCUPIED',
        });
        return;
      }

      try {
        await db.transaction(async (tx) => {
          await tx.delete(connectors).where(eq(connectors.id, connector.id));
          await removeCssConnectors(tx, evse.stationOcppId, ocppEvseId, ocppConnectorId);
        });
      } catch (err) {
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
          await reply.status(409).send(EVSE_HAS_HISTORY);
          return;
        }
        throw err;
      }
      await auditStationChange(request, id, 'evse_changed', {
        before: {
          evseId: ocppEvseId,
          connectors: [
            {
              connectorId: ocppConnectorId,
              connectorType: connector.connectorType,
              maxPowerKw: connector.maxPowerKw,
            },
          ],
        },
        notes: `Connector ${String(ocppConnectorId)} deleted from EVSE ${String(ocppEvseId)}`,
      });
      // Roaming partners get the location without the connector.
      if (evse.siteId != null) await publishOcpiLocationPush(evse.siteId, null, request.log);
      return { status: 'deleted' };
    },
  );

  // --- Retire and restore EVSEs and connectors (station-evse-retire.service.ts) ---

  const retireResponse = z
    .object({
      retiredAt: z.coerce
        .date()
        .nullable()
        .describe('When the EVSE or connector was retired, null when it is in service'),
      changed: z.boolean().describe('False when it already was in the requested state'),
    })
    .loose();

  const retireDescription =
    'Takes the EVSE out of service and keeps its history: drivers, roaming partners (OCPI REMOVED), new sessions and reservations, the derived station status and uptime leave it out, and the station is told it is Inoperative. Returns 409 CONNECTOR_OCCUPIED while it is in use and 409 EVSE_RESERVED while it has an active or upcoming reservation. Idempotent: changed is false when it already was retired.';

  const retireRouteErrors = {
    404: errorWith('Resource not found', [
      ERROR_CODES.CONNECTOR_NOT_FOUND,
      ERROR_CODES.EVSE_NOT_FOUND,
      ERROR_CODES.STATION_NOT_FOUND,
    ]),
  };

  async function retireAccess(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    const { id } = request.params as { id: string };
    const { userId } = request.user as JwtPayload;
    if (!(await checkStationSiteAccess(id, userId))) {
      await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      return false;
    }
    return true;
  }

  function retireContext(request: FastifyRequest): {
    actor: AuditActorInfo;
    log: FastifyBaseLogger;
  } {
    return { actor: getAuditActor(request), log: request.log };
  }

  app.post(
    '/stations/:id/evses/:evseId/retire',
    {
      onRequest: [authorize('stations:write')],
      preHandler: snapshotChargingKind,
      onSend: pushChargingKindChange,
      schema: {
        tags: ['Stations'],
        summary: 'Retire an EVSE',
        description: retireDescription,
        operationId: 'retireStationEvse',
        security: [{ bearerAuth: [] }],
        params: zodSchema(evseParams),
        response: {
          200: itemResponse(retireResponse),
          ...retireRouteErrors,
          409: errorWith('In use or reserved', [
            ERROR_CODES.CONNECTOR_OCCUPIED,
            ERROR_CODES.EVSE_RESERVED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await retireAccess(request, reply))) return;
      const { id, evseId } = request.params as z.infer<typeof evseParams>;
      return retireEvse(id, evseId, retireContext(request));
    },
  );

  app.post(
    '/stations/:id/evses/:evseId/restore',
    {
      onRequest: [authorize('stations:write')],
      preHandler: snapshotChargingKind,
      onSend: pushChargingKindChange,
      schema: {
        tags: ['Stations'],
        summary: 'Restore a retired EVSE',
        description:
          'Puts a retired EVSE back in service and tells the station it is Operative (not a disabled station). Idempotent: changed is false when it was in service.',
        operationId: 'restoreStationEvse',
        security: [{ bearerAuth: [] }],
        params: zodSchema(evseParams),
        response: { 200: itemResponse(retireResponse), ...retireRouteErrors },
      },
    },
    async (request, reply) => {
      if (!(await retireAccess(request, reply))) return;
      const { id, evseId } = request.params as z.infer<typeof evseParams>;
      return restoreEvse(id, evseId, retireContext(request));
    },
  );

  app.post(
    '/stations/:id/evses/:evseId/connectors/:connectorId/retire',
    {
      onRequest: [authorize('stations:write')],
      preHandler: snapshotChargingKind,
      onSend: pushChargingKindChange,
      schema: {
        tags: ['Stations'],
        summary: 'Retire a connector',
        description: retireDescription.replace('the EVSE out', 'the connector out'),
        operationId: 'retireStationConnector',
        security: [{ bearerAuth: [] }],
        params: zodSchema(connectorParams),
        response: {
          200: itemResponse(retireResponse),
          ...retireRouteErrors,
          409: errorWith('In use or reserved', [
            ERROR_CODES.CONNECTOR_OCCUPIED,
            ERROR_CODES.EVSE_RESERVED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await retireAccess(request, reply))) return;
      const { id, evseId, connectorId } = request.params as z.infer<typeof connectorParams>;
      return retireConnector(id, evseId, connectorId, retireContext(request));
    },
  );

  app.post(
    '/stations/:id/evses/:evseId/connectors/:connectorId/restore',
    {
      onRequest: [authorize('stations:write')],
      preHandler: snapshotChargingKind,
      onSend: pushChargingKindChange,
      schema: {
        tags: ['Stations'],
        summary: 'Restore a retired connector',
        description:
          'Puts a retired connector back in service and tells the station it is Operative (not a disabled station). Idempotent: changed is false when it was in service.',
        operationId: 'restoreStationConnector',
        security: [{ bearerAuth: [] }],
        params: zodSchema(connectorParams),
        response: { 200: itemResponse(retireResponse), ...retireRouteErrors },
      },
    },
    async (request, reply) => {
      if (!(await retireAccess(request, reply))) return;
      const { id, evseId, connectorId } = request.params as z.infer<typeof connectorParams>;
      return restoreConnector(id, evseId, connectorId, retireContext(request));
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
        'Limit to one measurand, one value per minute: the readings of an EVSE in the minute averaged, then added over the EVSEs',
      ),
  });

  app.get(
    '/stations/:id/meter-values',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get meter value time series for a station',
        operationId: 'getStationMeterValues',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(meterValuesQuery),
        response: {
          200: arrayResponse(meterValueGroup),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { hours, measurand } = request.query as z.infer<typeof meterValuesQuery>;
      const window = await stationLogSince(id, userId);
      if (window === 'closed') return [];
      const since = new Date(Date.now() - hours * 3600 * 1000);
      if (measurand != null) {
        const where = inStationLogWindow(sql`mv.created_at`, window);
        return [await meterMinuteSeries(measurand, { stationId: id, where }, since)];
      }

      const rows = await db
        .select({
          measurand: meterValues.measurand,
          unit: meterValues.unit,
          timestamp: meterValues.timestamp,
          value: meterValues.value,
        })
        .from(meterValues)
        .where(
          and(
            eq(meterValues.stationId, id),
            gte(meterValues.timestamp, since),
            inStationLogWindow(meterValues.createdAt, window),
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

  app.get(
    '/stations/:id/energy-history',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get daily energy delivery history for a station',
        operationId: 'getStationEnergyHistory',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(dateRangeQuery),
        response: {
          200: arrayResponse(energyHistoryItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const [stationRow] = await db
        .select({ siteTimezone: sites.timezone })
        .from(chargingStations)
        .leftJoin(sites, eq(chargingStations.siteId, sites.id))
        .where(eq(chargingStations.id, id));
      const tz = stationRow?.siteTimezone ?? 'America/New_York';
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
            eq(chargingSessions.stationId, id),
            await stationSessionScope(userId),
            gte(chargingSessions.startedAt, since),
            lt(chargingSessions.startedAt, until),
          ),
        )
        .groupBy(sql`1`)
        .orderBy(sql`1`);

      return fillDates(dates, rows, (date) => ({ date, energyWh: 0 }));
    },
  );

  app.get(
    '/stations/:id/revenue-history',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get daily revenue history for a station',
        operationId: 'getStationRevenueHistory',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(dateRangeQuery),
        response: {
          200: arrayResponse(revenueHistoryItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const [stationRow] = await db
        .select({ siteTimezone: sites.timezone })
        .from(chargingStations)
        .leftJoin(sites, eq(chargingStations.siteId, sites.id))
        .where(eq(chargingStations.id, id));
      const tz = stationRow?.siteTimezone ?? 'America/New_York';
      const { since, until, dates } = resolveCalendarRange(
        request.query as { days?: string; from?: string; to?: string },
        tz,
      );

      // Revenue per day (session-revenue.ts): ended sessions and reservation
      // fees billed in the company currency, minus refunds, tax included.
      const where = [
        sql`${revenueItem.stationId} = ${id}`,
        sql`${revenueItem.occurredAt} >= ${since.toISOString()}::timestamptz`,
        sql`${revenueItem.occurredAt} < ${until.toISOString()}::timestamptz`,
      ];
      where.push(...(await stationRevenueScope(userId)));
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

  const uptimeHistoryQuery = z.object({
    days: z.coerce
      .number()
      .int()
      .min(1)
      .max(90)
      .default(30)
      .describe('Number of days to look back'),
  });

  const uptimeHistoryItem = z
    .object({
      date: z.string().describe('Calendar date in YYYY-MM-DD (in the site timezone)'),
      uptimePercent: z
        .number()
        .describe('Average uptime percentage across all ports for that day (0-100)'),
    })
    .loose();

  app.get(
    '/stations/:id/uptime-history',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get daily uptime percentage history for a station',
        operationId: 'getStationUptimeHistory',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(uptimeHistoryQuery),
        response: {
          200: arrayResponse(uptimeHistoryItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { days } = request.query as z.infer<typeof uptimeHistoryQuery>;
      const window = await stationLogSince(id, userId);
      if (window === 'closed') return [];
      const since = new Date();
      since.setDate(since.getDate() - days);

      const [stationRow] = await db
        .select({ siteTimezone: sites.timezone })
        .from(chargingStations)
        .leftJoin(sites, eq(chargingStations.siteId, sites.id))
        .where(eq(chargingStations.id, id));
      const tz = stationRow?.siteTimezone ?? 'America/New_York';
      const sinceIso = laterBound(since, window).toISOString();

      const rows = await db.execute(sql`
        WITH date_series AS (
          SELECT generate_series(
            date_trunc('day', ${sinceIso}::timestamptz AT TIME ZONE ${tz}),
            date_trunc('day', now() AT TIME ZONE ${tz}),
            '1 day'::interval
          )::date AS day
        ),
        ports AS (
          SELECT id, station_id, evse_id FROM evses WHERE station_id = ${id} AND retired_at IS NULL
        ),
        ${portOutageCtes({ from: sql`${sinceIso}::timestamptz`, to: sql`now()` })},
        port_days AS (
          -- What counts of each day: from the port's counted start until now.
          SELECT ds.day, ps.evse_id,
            GREATEST(ds.day::timestamp AT TIME ZONE ${tz}, ps.counted_from) AS day_from,
            LEAST((ds.day + 1)::timestamp AT TIME ZONE ${tz}, now()) AS day_to
          FROM date_series ds
          CROSS JOIN port_since ps
          WHERE ps.counted_from IS NOT NULL
        ),
        -- A day before the outages are known has no figure and is left out.
        daily_uptime AS (
          SELECT pd.day,
            AVG((1 - COALESCE(o.down_seconds, 0) / EXTRACT(EPOCH FROM (pd.day_to - pd.day_from)))
              * 100) AS uptime_percent
          FROM port_days pd
          LEFT JOIN LATERAL (
            SELECT SUM(EXTRACT(EPOCH FROM (
              LEAST(po.ended_at, pd.day_to) - GREATEST(po.started_at, pd.day_from)
            ))) AS down_seconds
            FROM port_outages po
            WHERE po.evse_id = pd.evse_id AND po.started_at < pd.day_to
              AND po.ended_at > pd.day_from
          ) o ON true
          WHERE pd.day_from < pd.day_to
          GROUP BY pd.day
        )
        SELECT day::text AS date, uptime_percent
        FROM daily_uptime
        ORDER BY day
      `);

      return (rows as unknown as { date: string; uptime_percent: number | string }[]).map((r) => ({
        date: r.date,
        uptimePercent: Math.round(Number(r.uptime_percent) * 100) / 100,
      }));
    },
  );

  const popularTimesQuery = z.object({
    weeks: z.coerce
      .number()
      .int()
      .min(1)
      .max(52)
      .default(4)
      .describe('Number of weeks to average over'),
  });

  const popularTimesItem = z
    .object({
      dow: z.number().describe('Day of week as integer (0 = Sunday, 6 = Saturday)'),
      hour: z.number().describe('Hour of day in 24-hour format (0-23, in the site timezone)'),
      avgSessions: z
        .number()
        .describe('Average number of sessions started in that day-of-week / hour bucket'),
    })
    .loose();

  app.get(
    '/stations/:id/popular-times',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get average session count by day-of-week and hour for a station',
        operationId: 'getStationPopularTimes',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(popularTimesQuery),
        response: {
          200: arrayResponse(popularTimesItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { weeks } = request.query as z.infer<typeof popularTimesQuery>;
      const since = new Date();
      since.setDate(since.getDate() - weeks * 7);

      const [stationRow] = await db
        .select({ siteTimezone: sites.timezone })
        .from(chargingStations)
        .leftJoin(sites, eq(chargingStations.siteId, sites.id))
        .where(eq(chargingStations.id, id));
      const tz = stationRow?.siteTimezone ?? 'America/New_York';

      const rows = await db
        .select({
          dow: sql<number>`extract(dow from ${chargingSessions.startedAt} at time zone ${tz})::int`,
          hour: sql<number>`extract(hour from ${chargingSessions.startedAt} at time zone ${tz})::int`,
          totalSessions: count(),
        })
        .from(chargingSessions)
        .where(
          and(
            eq(chargingSessions.stationId, id),
            await stationSessionScope(userId),
            gte(chargingSessions.startedAt, since),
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

  const metricsQuery = z.object({
    months: z.coerce
      .number()
      .int()
      .min(1)
      .max(24)
      .default(12)
      .describe('Number of months to look back for metrics'),
  });

  app.get(
    '/stations/:id/metrics',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get performance metrics for a station',
        operationId: 'getStationMetrics',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(metricsQuery),
        response: {
          200: zodSchema(stationMetricsResponse),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { months } = request.query as z.infer<typeof metricsQuery>;
      const since = new Date();
      since.setMonth(since.getMonth() - months);

      const periodMinutes = Math.floor((Date.now() - since.getTime()) / 60000);
      const sinceIso = since.toISOString();

      const uptimeRows = await db.execute(sql`
        WITH ports AS (
          SELECT id, station_id, evse_id FROM evses WHERE station_id = ${id} AND retired_at IS NULL
        ),
        ${portOutageCtes({ from: sql`${sinceIso}::timestamptz`, to: sql`now()` })}
        SELECT
          (SELECT AVG(uptime_pct) FROM port_uptime) AS uptime_percent,
          (SELECT COUNT(*) FROM ports) AS port_count
      `);

      const currency = await getCompanyCurrency();
      const sessionScope = await stationSessionScope(userId);
      // Two independent aggregations against the same WHERE — run in parallel.
      const [[sessionStats], [utilizationStats]] = await Promise.all([
        db
          .select({
            totalSessions: count(),
            completedSessions: sql<number>`count(*) filter (where ${chargingSessions.status} = 'completed')`,
            faultedSessions: sql<number>`count(*) filter (where ${chargingSessions.status} = 'faulted')`,
            endedSessions: endedSessionCountSql,
            totalEnergyWh: sql<number>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric), 0)`,
            avgDurationMinutes: sql<number>`coalesce(avg(extract(epoch from (${chargingSessions.endedAt} - ${chargingSessions.startedAt})) / 60) filter (where ${chargingSessions.endedAt} is not null), 0)`,
          })
          .from(chargingSessions)
          .where(
            and(
              eq(chargingSessions.stationId, id),
              sessionScope,
              gte(chargingSessions.startedAt, since),
            ),
          ),
        db
          .select({
            sessionHours: sql<number>`coalesce(sum(extract(epoch from (coalesce(${chargingSessions.endedAt}, now()) - ${chargingSessions.startedAt})) / 3600), 0)`,
            portCount: sql<number>`(select count(*) from evses where station_id = ${id} and retired_at is null)`,
          })
          .from(chargingSessions)
          .where(
            and(
              eq(chargingSessions.stationId, id),
              sessionScope,
              gte(chargingSessions.startedAt, since),
            ),
          ),
      ]);

      // Revenue (session-revenue.ts): ended sessions and reservation fees,
      // minus refunds.
      const revenue = await queryRevenueTotal({
        companyCurrency: currency,
        where: [
          sql`${revenueItem.stationId} = ${id}`,
          sql`${revenueItem.occurredAt} >= ${since.toISOString()}::timestamptz`,
          ...(await stationRevenueScope(userId)),
        ],
      });

      const totalPortHours = (utilizationStats?.portCount ?? 1) * (periodMinutes / 60);
      const utilization = roundedUtilization(utilizationStats?.sessionHours ?? 0, totalPortHours);

      const total = sessionStats?.totalSessions ?? 0;
      const completed = sessionStats?.completedSessions ?? 0;

      const uptimeRow = uptimeRows[0] as
        | { uptime_percent: string | null; port_count: string }
        | undefined;

      const disconnectRows = await db.execute(sql`
        WITH ordered_events AS (
          SELECT
            event,
            created_at,
            LEAD(created_at) OVER (ORDER BY created_at) AS next_at,
            LEAD(event) OVER (ORDER BY created_at) AS next_event
          FROM connection_logs
          WHERE station_id = ${id} AND created_at >= ${sinceIso}::timestamptz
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

  const sessionsQuery = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
    status: z
      .enum(['active', 'completed', 'faulted', 'idling'])
      .optional()
      .describe('Filter by session status'),
    ...sessionListSort.query,
  });

  app.get(
    '/stations/:id/sessions',
    {
      onRequest: [authorize('stations:read', 'sessions:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List charging sessions for a station',
        operationId: 'listStationSessions',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(sessionsQuery),
        response: {
          200: paginatedResponse(sessionItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { page, limit, status } = request.query as z.infer<typeof sessionsQuery>;
      const offset = (page - 1) * limit;
      const conditions = [eq(chargingSessions.stationId, id)];
      const sessionScope = await stationSessionScope(userId);
      if (sessionScope != null) conditions.push(sessionScope);
      if (status != null) {
        if (status === 'idling') {
          conditions.push(eq(chargingSessions.status, 'active'));
          conditions.push(isNotNull(chargingSessions.idleStartedAt));
        } else {
          conditions.push(eq(chargingSessions.status, status));
        }
      }
      const where = and(...conditions);

      const [rows, countRows] = await Promise.all([
        db
          .select({
            id: chargingSessions.id,
            stationId: chargingSessions.stationId,
            stationName: chargingStations.stationId,
            siteName: sites.name,
            siteTimezone: sites.timezone,
            ...sessionChargingPointColumns,
            ...sessionListStateColumns,
            ...sessionVehicleColumns,
            driverId: chargingSessions.driverId,
            driverName: sql<
              string | null
            >`CASE WHEN ${drivers.firstName} IS NOT NULL THEN ${drivers.firstName} || ' ' || ${drivers.lastName} ELSE NULL END`,
            transactionId: chargingSessions.transactionId,
            status: chargingSessions.status,
            startedAt: chargingSessions.startedAt,
            endedAt: chargingSessions.endedAt,
            energyDeliveredWh: chargingSessions.energyDeliveredWh,
            currentCostCents: chargingSessions.currentCostCents,
            finalCostCents: chargingSessions.finalCostCents,
            currency: sessionCurrencySql(),
            freeVend: chargingSessions.freeVend,
            guestSessionToken: guestSessions.sessionToken,
          })
          .from(chargingSessions)
          .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
          .leftJoin(sites, eq(chargingStations.siteId, sites.id))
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

      const data = rows.map(({ guestSessionToken, ...rest }) => ({
        ...withVehicleCapture(rest),
        isGuestSession: guestSessionToken != null,
      }));

      return { data, total: countRows[0]?.count ?? 0 };
    },
  );

  const ocppLogsQuery = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    action: z.string().optional().describe('Filter by OCPP action name'),
    direction: z.enum(['inbound', 'outbound']).optional().describe('Filter by message direction'),
  });

  app.get(
    '/stations/:id/ocpp-logs',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get OCPP message logs for a station',
        description:
          'The processed OCPP messages and the queued commands of a station, newest first, with credentials and URL passwords masked. SecurityEventNotification messages (station security events) and their replies are left out of the rows, the total and the action list unless the caller holds securityEvents:read. RFID card and contract identifiers (idToken, idTag, the local list entries) read [redacted] without tokens:read, session costs, prices, tariffs and price text without sessions:read, DataTransfer data and vendor customData while either is missing.',
        operationId: 'getStationOcppLogs',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(ocppLogsQuery),
        response: {
          200: zodSchema(ocppLogsResponse),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof ocppLogsQuery>;
      const since = await stationLogSince(id, userId);
      if (since === 'closed') return { data: [], total: 0, actions: [] };
      return listStationMessageLog(id, {
        ...query,
        since,
        hiddenActions: await hiddenOcppLogActions(request),
        redaction: await ocppPayloadRedaction(request),
      });
    },
  );

  // Set or update station password
  app.post(
    '/stations/:id/credentials',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Set or update station Basic Auth password',
        description:
          'Validates the password for the station protocol (16-20 characters for OCPP 1.6, 16-40 for OCPP 2.1, OCPP passwordString characters). When the station is online and uses security profile 1 or 2, sends it to the station (SetVariables BasicAuthPassword; ChangeConfiguration AuthorizationKey for OCPP 1.6), again after a lost connection, for at most 50 s. Refused or never sent, the old password stays. Without a clear answer (504 STATION_CHANGE_UNCONFIRMED) and with restartNeeded both are accepted until the station signs in with the new one; without an answer the new one ends 24 hours after a restart with the old one, or with DELETE /v1/stations/{id}/unconfirmed-passwords. Three unconfirmed ones refuse a fourth (409 STATION_PASSWORDS_UNCONFIRMED). Returns 409 CERTIFICATE_INSTALL_RUNNING while a certificate is being installed. Otherwise stores it for provisioning. Logs a password_changed entry to the connection log.',
        operationId: 'setStationCredentials',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(setCredentialsBody),
        response: {
          200: itemResponse(passwordChangeResponse),
          400: errorWith('Invalid password', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Another change of this station runs', [
            ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
            ERROR_CODES.STATION_CHANGE_IN_PROGRESS,
            ERROR_CODES.STATION_PASSWORDS_UNCONFIRMED,
          ]),
          502: errorWith('The station did not accept the password', [
            ERROR_CODES.STATION_SECURITY_CHANGE_REJECTED,
            ERROR_CODES.OCPP_COMMAND_FAILED,
          ]),
          504: stationChangeTimeoutResponse,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { password } = request.body as z.infer<typeof setCredentialsBody>;
      return changeStationPassword(id, password, {
        actor: getAuditActor(request),
        log: request.log,
      });
    },
  );

  // Rotate station credentials via OCPP SetVariables
  app.post(
    '/stations/:id/rotate-credentials',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Rotate station Basic Auth password via OCPP',
        description:
          'Generates a fresh 20-character Basic Auth password, sends it to the station (SetVariables BasicAuthPassword; ChangeConfiguration AuthorizationKey for OCPP 1.6), again after a lost connection, for at most 50 s. Refused or never sent, the old password stays (502 or 504 STATION_TIMEOUT). Without a clear answer (504 STATION_CHANGE_UNCONFIRMED) and with restartNeeded both are accepted until the station signs in with the new one; without an answer the new one ends 24 hours after a restart with the old one, or with DELETE /v1/stations/{id}/unconfirmed-passwords. Three unconfirmed ones refuse a fourth (409 STATION_PASSWORDS_UNCONFIRMED). Returns 409 if the station is offline or a certificate is being installed.',
        operationId: 'rotateStationCredentials',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: itemResponse(passwordRotationResponse),
          400: errorWith('Rotation not applicable for this security profile', [
            ERROR_CODES.ROTATION_NOT_APPLICABLE,
          ]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Station offline, or another change of it runs', [
            ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
            ERROR_CODES.STATION_CHANGE_IN_PROGRESS,
            ERROR_CODES.STATION_OFFLINE,
            ERROR_CODES.STATION_PASSWORDS_UNCONFIRMED,
          ]),
          502: errorWith('The station did not accept the password', [
            ERROR_CODES.STATION_SECURITY_CHANGE_REJECTED,
            ERROR_CODES.OCPP_COMMAND_FAILED,
          ]),
          504: stationChangeTimeoutResponse,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { restartNeeded } = await rotateStationPassword(id, {
        actor: getAuditActor(request),
        log: request.log,
      });
      return { success: true as const, restartNeeded };
    },
  );

  app.delete(
    '/stations/:id/unconfirmed-passwords',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Accept only the old station password',
        description:
          'Ends every new password the station did not confirm (offeredPassword in GET /v1/stations/{id}); only the password the station last signed in with is accepted from then on. A station that already uses one of the new ones, or uses it after its next restart, cannot connect any more until the password is set at the station. Without an unconfirmed password it changes nothing.',
        operationId: 'dropUnconfirmedStationPasswords',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: successResponse,
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Another change of this station runs', [
            ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
            ERROR_CODES.STATION_CHANGE_IN_PROGRESS,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      await acceptOnlyOldPassword(id, { actor: getAuditActor(request), log: request.log });
      return { success: true as const };
    },
  );

  app.post(
    '/stations/:id/confirm-real-station',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Confirm that a real station uses a simulator-flagged station identity',
        description:
          'Clears the simulator flag and any recorded simulator conflict (simulatorConflictAt) and disables the paired simulator, so it stops connecting as this station. Use it when a real charging station connects with the identity of a simulator-flagged station on security profile 0, where the CSMS cannot tell it from the simulator. Idempotent: changed is false when the station was not flagged.',
        operationId: 'confirmRealStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: zodSchema(confirmRealStationResponse),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      return confirmRealStation(id, { actor: getAuditActor(request), log: request.log });
    },
  );

  // Security event logs — unified feed of CSMS-side auth/credential events
  // (from `connection_logs`) plus OCPP-reported security events (from
  // `security_events`). Operators see one chronological list per station so
  // they don't have to cross-reference two tabs during an incident.
  const CONNECTION_LOG_EVENTS = [
    'auth_failed',
    'password_changed',
    'credentials_rotated',
    'security_profile_change_sent',
    'security_profile_upgraded',
    'simulator_self_healed',
    'simulator_conflict',
    'certificate_request_refused',
    'alternating_certificates',
    'connected',
    'disconnected',
  ] as const;

  const securityLogsQuery = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    event: z
      .string()
      .optional()
      .describe('Filter by exact event identifier (e.g., auth_failed, TamperDetectionActivated)'),
    source: z
      .enum(['connection', 'security'])
      .optional()
      .describe('Restrict to a single source table'),
    severity: z
      .enum(SECURITY_SEVERITIES)
      .optional()
      .describe(
        'Filter by severity level. Only security source rows carry a severity, so this returns security rows only',
      ),
    from: z.coerce.date().optional().describe('Lower bound (inclusive) for event timestamp'),
    to: z.coerce.date().optional().describe('Upper bound (inclusive) for event timestamp'),
  });

  app.get(
    '/stations/:id/security-logs',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get security event logs for a station',
        description:
          'Connection log rows (stations:read) and OCPP security event rows of the station. The security event rows (source security) are included only for a caller with securityEvents:read; without it the feed holds the connection rows only.',
        operationId: 'getStationSecurityLogs',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(securityLogsQuery),
        response: {
          200: paginatedResponse(securityLogItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      // OCPP security event rows need securityEvents:read; without it the feed
      // holds the connection rows only.
      const canReadSecurityEvents = await requestHasPermission(request, 'securityEvents:read');
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = parseZodRequest(securityLogsQuery, request.query);
      const offset = (query.page - 1) * query.limit;
      // A site user reads a moved station's rows from its time at the site only.
      const since = await stationLogSince(id, userId);
      if (since === 'closed') return { data: [], total: 0 };
      const sinceTs = since?.toISOString() ?? null;

      // UNION ALL over both source tables. Both are filtered by stationId
      // (the FK is on `chargingStations.id` in both schemas), then by
      // optional event/source/date filters. We use raw SQL because Drizzle's
      // builder doesn't compose a discriminated UNION cleanly when the two
      // sides project different column sets (severity/techInfo only exist
      // on `security_events`).
      const fromTs = query.from ?? null;
      const toTs = query.to ?? null;
      const eventFilter = query.event ?? null;
      const severityFilter = query.severity ?? null;
      // Connection rows have no severity, so a severity filter leaves them out.
      const wantConnection =
        severityFilter == null && (query.source == null || query.source === 'connection');
      const wantSecurity =
        canReadSecurityEvents && (query.source == null || query.source === 'security');

      const eventList = sql.join(
        CONNECTION_LOG_EVENTS.map((e) => sql`${e}`),
        sql`, `,
      );

      const parts: Array<ReturnType<typeof sql>> = [];
      if (wantConnection) {
        parts.push(sql`
          SELECT
            'connection:' || id::text AS id,
            'connection'::text AS source,
            event,
            NULL::text AS severity,
            remote_address,
            metadata,
            created_at
          FROM connection_logs
          WHERE station_id = ${id}
            AND event IN (${eventList})
            AND (${eventFilter}::text IS NULL OR event = ${eventFilter})
            AND (${fromTs}::timestamptz IS NULL OR created_at >= ${fromTs}::timestamptz)
            AND (${toTs}::timestamptz IS NULL OR created_at <= ${toTs}::timestamptz)
            AND (${sinceTs}::timestamptz IS NULL OR created_at >= ${sinceTs}::timestamptz)
        `);
      }
      if (wantSecurity) {
        parts.push(sql`
          SELECT
            'security:' || id::text AS id,
            'security'::text AS source,
            type AS event,
            severity,
            NULL::text AS remote_address,
            CASE WHEN tech_info IS NULL THEN NULL ELSE jsonb_build_object('techInfo', tech_info) END AS metadata,
            timestamp AS created_at
          FROM security_events
          WHERE station_id = ${id}
            AND (${eventFilter}::text IS NULL OR type = ${eventFilter})
            AND (${severityFilter}::text IS NULL OR severity = ${severityFilter})
            AND (${fromTs}::timestamptz IS NULL OR timestamp >= ${fromTs}::timestamptz)
            AND (${toTs}::timestamptz IS NULL OR timestamp <= ${toTs}::timestamptz)
            -- The window reads the server receipt time: the station reports its own timestamp.
            AND (${sinceTs}::timestamptz IS NULL OR created_at >= ${sinceTs}::timestamptz)
        `);
      }
      if (parts.length === 0) {
        return { data: [], total: 0 };
      }

      const unionSql = sql.join(parts, sql` UNION ALL `);

      const dataSql = sql`${unionSql} ORDER BY created_at DESC LIMIT ${query.limit} OFFSET ${offset}`;
      const countSql = sql`SELECT COUNT(*)::int AS count FROM (${unionSql}) sub`;

      const [rows, countRows] = await Promise.all([
        db.execute<{
          id: string;
          source: 'connection' | 'security';
          event: string;
          severity: string | null;
          remote_address: string | null;
          metadata: Record<string, unknown> | null;
          created_at: Date | string;
        }>(dataSql),
        db.execute<{ count: number }>(countSql),
      ]);

      const data = rows.map((r) => ({
        id: r.id,
        source: r.source,
        event: r.event,
        severity: r.severity,
        remoteAddress: r.remote_address,
        metadata: r.metadata,
        createdAt: toDate(r.created_at),
      }));

      return { data, total: countRows[0]?.count ?? 0 };
    },
  );

  // --- Station Certificates ---

  const stationCertQuery = paginationQuery.extend({
    status: z
      .enum(['active', 'expired', 'revoked'])
      .optional()
      .describe('Filter by certificate status'),
  });

  const installCertBody = z.object({
    certificateType: z.string().min(1),
    certificate: z
      .string()
      .min(1)
      .describe('PEM-encoded certificate; a text that also holds a private key is refused'),
  });

  const deleteCertBody = z.object({
    certificateHashData: z.object({
      hashAlgorithm: z.string(),
      issuerNameHash: z.string(),
      issuerKeyHash: z.string(),
      serialNumber: z.string(),
    }),
  });

  const getInstalledCertsBody = z.object({
    certificateType: z
      .array(
        z.enum([
          'V2GRootCertificate',
          'MORootCertificate',
          'CSMSRootCertificate',
          'V2GCertificateChain',
          'ManufacturerRootCertificate',
          'OEMRootCertificate',
        ]),
      )
      .max(20)
      .optional()
      .describe('OCPP 2.1 GetCertificateIdUseEnumType filter'),
  });

  app.get(
    '/stations/:id/certificates',
    {
      onRequest: [authorize('stations:read', 'certificates:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List certificates for a station',
        operationId: 'listStationCertificates',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(stationCertQuery),
        response: {
          200: paginatedResponse(certificateItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof stationCertQuery>;
      const offset = (query.page - 1) * query.limit;

      const conditions = [eq(stationCertificates.stationId, id)];
      if (query.status != null) {
        conditions.push(eq(stationCertificates.status, query.status));
      }

      const where = and(...conditions);

      const [rows, [countResult]] = await Promise.all([
        db
          .select()
          .from(stationCertificates)
          .where(where)
          .orderBy(desc(stationCertificates.createdAt), desc(stationCertificates.id))
          .limit(query.limit)
          .offset(offset),
        db.select({ count: count() }).from(stationCertificates).where(where),
      ]);

      return { data: rows, total: countResult?.count ?? 0 } satisfies PaginatedResponse<
        (typeof rows)[number]
      >;
    },
  );

  app.post(
    '/stations/:id/certificates/install',
    {
      onRequest: [authorize(...ocppCommandRoutePermissions('InstallCertificate'))],
      schema: {
        tags: ['Stations'],
        summary: 'Install a certificate on a station',
        description:
          'Dispatches OCPP InstallCertificate to the station and returns immediately. The station response is processed asynchronously by the certificate event projection, which records the install result. Used for both V2G (PnC) and ChargingStationCertificate (SP3/mTLS) certificates.',
        operationId: 'installStationCertificate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(installCertBody),
        response: {
          200: successResponse,
          400: errorWith('Invalid certificate', [
            ERROR_CODES.CERTIFICATE_UNREADABLE,
            ERROR_CODES.CERTIFICATE_ONLY,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const body = request.body as z.infer<typeof installCertBody>;
      const certificate = certificatesOnly(body.certificate);

      // Validate operator-supplied PEM before sending to station. Skipping
      // this guard lets a typo'd paste land in the OCPP command queue and
      // the station either silently rejects it or faults out.
      try {
        const firstPemBlock = certificate.split('-----END CERTIFICATE-----')[0];
        if (firstPemBlock == null || !firstPemBlock.includes('-----BEGIN CERTIFICATE-----')) {
          throw new Error('No PEM certificate block found');
        }
        new X509Certificate(firstPemBlock + '-----END CERTIFICATE-----');
      } catch (err) {
        request.log.debug({ err }, 'Certificate to install did not parse, refusing it');
        await reply.status(400).send({
          error: 'certificate is not a valid PEM-encoded certificate',
          code: 'CERTIFICATE_UNREADABLE',
        });
        return;
      }

      const stationRows = await db.execute(
        sql`SELECT station_id FROM charging_stations WHERE id = ${id}`,
      );
      const stationRow = stationRows[0];
      if (stationRow == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      await publishOcppCommand(getPubSub(), {
        stationId: stationRow.station_id as string,
        action: 'InstallCertificate',
        payload: {
          certificateType: body.certificateType,
          certificate,
        },
      });

      const actor = getAuditActor(request);
      await writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'certificate_installed',
          ...actor,
          notes: `Install certificate type ${body.certificateType}`,
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  app.post(
    '/stations/:id/certificates/delete',
    {
      onRequest: [authorize(...ocppCommandRoutePermissions('DeleteCertificate'))],
      schema: {
        tags: ['Stations'],
        summary: 'Delete a certificate from a station',
        description:
          'Dispatches OCPP DeleteCertificate to the station with the supplied hash data and returns immediately. The result is processed asynchronously and reflected in the station_certificates mirror.',
        operationId: 'deleteStationCertificate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(deleteCertBody),
        response: {
          200: successResponse,
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const body = request.body as z.infer<typeof deleteCertBody>;

      const stationRows = await db.execute(
        sql`SELECT station_id FROM charging_stations WHERE id = ${id}`,
      );
      const stationRow = stationRows[0];
      if (stationRow == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // The type of the station certificate the hash data names picks the 1.6
      // message: ISO 15118 certificates go in the Plug and Charge DataTransfer
      // (OCA application note, 2.3). It is a hint, never sent to the station.
      const typeRows = await db.execute(
        sql`SELECT certificate_type FROM station_certificates
            WHERE station_id = ${id}
              AND ltrim(upper(regexp_replace(serial_number, '[^0-9A-Fa-f]', '', 'g')), '0')
                = ltrim(upper(${body.certificateHashData.serialNumber}), '0')
            LIMIT 1`,
      );
      const certificateType = typeRows[0]?.certificate_type as string | undefined;
      await publishOcppCommand(getPubSub(), {
        stationId: stationRow.station_id as string,
        action: 'DeleteCertificate',
        payload: {
          certificateHashData: body.certificateHashData,
          ...(certificateType != null ? { certificateType } : {}),
        },
      });

      const actor = getAuditActor(request);
      await writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'command_dispatched',
          ...actor,
          notes: 'DeleteCertificate dispatched',
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  app.post(
    '/stations/:id/certificates/query',
    {
      onRequest: [authorize(...ocppCommandRoutePermissions('GetInstalledCertificateIds'))],
      schema: {
        tags: ['Stations'],
        summary: 'Query installed certificate IDs from a station',
        description:
          'Dispatches OCPP GetInstalledCertificateIds to the station to enumerate certificates of the requested types. The answer is handled asynchronously: the certificate list of the station then holds the certificates it named (one the CSMS never had by its hash data only), and a certificate it no longer names is removed. Certificates the CSMS signed for the station, revoked ones and ones the station did not answer for yet stay.',
        operationId: 'queryStationCertificates',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(getInstalledCertsBody),
        response: {
          200: successResponse,
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const body = request.body as z.infer<typeof getInstalledCertsBody>;

      const stationRows = await db.execute(
        sql`SELECT station_id, ocpp_protocol FROM charging_stations WHERE id = ${id}`,
      );
      const stationRow = stationRows[0];
      if (stationRow == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // An OCPP 1.6 station is asked about one certificate type per request, and only
      // knows the Central System and Manufacturer roots.
      const certificateTypeBatches =
        stationRow.ocpp_protocol === 'ocpp1.6'
          ? (body.certificateType ?? ['CSMSRootCertificate', 'ManufacturerRootCertificate'])
              .filter((t) => t === 'CSMSRootCertificate' || t === 'ManufacturerRootCertificate')
              .map((t) => [t])
          : [body.certificateType];

      for (const certificateType of certificateTypeBatches) {
        await publishOcppCommand(getPubSub(), {
          stationId: stationRow.station_id as string,
          action: 'GetInstalledCertificateIds',
          payload: { certificateType },
        });
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'command_dispatched',
          ...actor,
          notes: 'GetInstalledCertificateIds dispatched',
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  // --- Pricing Groups ---

  app.get(
    '/stations/:id/pricing-groups',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get the pricing group for a station',
        operationId: 'getStationPricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: itemResponse(stationPricingGroupItem.nullable()),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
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
        .from(pricingGroupStations)
        .innerJoin(pricingGroups, eq(pricingGroupStations.pricingGroupId, pricingGroups.id))
        .where(eq(pricingGroupStations.stationId, id))
        .limit(1);
      return rows[0] ?? null;
    },
  );

  app.post(
    '/stations/:id/pricing-groups',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Assign a pricing group to a station',
        operationId: 'addStationPricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(addStationPricingGroupBody),
        response: {
          201: itemResponse(stationPricingGroupRecordItem),
          404: errorWith('Station or pricing group not found', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.PRICING_GROUP_NOT_FOUND,
          ]),
          409: errorWith('The pricing group has Selected Sites tariffs', [
            ERROR_CODES.PRICING_GROUP_HAS_SITE_LIMITED_TARIFFS,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const body = request.body as z.infer<typeof addStationPricingGroupBody>;
      if (!(await pricingGroupExists(body.pricingGroupId))) {
        await reply
          .status(404)
          .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
        return;
      }
      const [previous] = await db
        .select()
        .from(pricingGroupStations)
        .where(eq(pricingGroupStations.stationId, id));
      let record;
      try {
        // Under the group's scope lock: a group with Selected Sites tariffs
        // prices drivers and fleets only (D-B).
        [record] = await assignToStationOrSite(body.pricingGroupId, (tx) =>
          tx
            .insert(pricingGroupStations)
            .values({ stationId: id, pricingGroupId: body.pricingGroupId })
            .onConflictDoUpdate({
              target: [pricingGroupStations.stationId],
              set: { pricingGroupId: body.pricingGroupId, createdAt: new Date() },
            })
            .returning(),
        );
      } catch (err) {
        if (err instanceof SiteLimitedGroupError) {
          await reply.status(409).send(SITE_LIMITED_GROUP_REPLY);
          return;
        }
        // The pre-check is non-transactional, so the pricing group can be
        // deleted between the lookup and this INSERT. Map the FK violation
        // back to 404 instead of leaking a 500.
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
              : { scope: 'station', stationId: id, pricingGroupId: previous.pricingGroupId },
          after: { scope: 'station', stationId: id, pricingGroupId: body.pricingGroupId },
        },
        db,
        request.log,
      );
      await writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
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
        stationId: id,
      });
      await reply.status(201).send(record);
    },
  );

  app.delete(
    '/stations/:id/pricing-groups/:pricingGroupId',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Remove a pricing group from a station',
        operationId: 'removeStationPricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationPricingGroupParams),
        response: {
          200: itemResponse(stationPricingGroupRecordItem),
          404: errorWith('Station or pricing assignment not found', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.PRICING_ASSIGNMENT_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, pricingGroupId } = request.params as z.infer<typeof stationPricingGroupParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const [record] = await db
        .delete(pricingGroupStations)
        .where(
          and(
            eq(pricingGroupStations.stationId, id),
            eq(pricingGroupStations.pricingGroupId, pricingGroupId),
          ),
        )
        .returning();
      if (record == null) {
        await reply.status(404).send({
          error: 'Pricing group not found for station',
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
          before: { scope: 'station', stationId: id, pricingGroupId },
        },
        db,
        request.log,
      );
      await writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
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
      await publishPricingChanged({
        pricingGroupId,
        action: 'assignment.changed',
        stationId: id,
      });
      return record;
    },
  );

  // --- Station approval / rejection ---

  // Approve, reject and unblock go through the station onboarding service
  // (compare-and-set on the expected status, audit, status events).
  async function onboardingRoute(
    request: FastifyRequest,
    reply: FastifyReply,
    transition: OnboardingTransition,
  ): Promise<OnboardedStation | null> {
    const { id } = request.params as z.infer<typeof stationParams>;
    const { userId } = request.user as JwtPayload;
    if (!(await checkStationSiteAccess(id, userId))) {
      await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      return null;
    }
    return changeStationOnboarding(id, transition, {
      actor: getAuditActor(request),
      log: request.log,
    });
  }

  app.post(
    '/stations/:id/approve',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Approve a pending station',
        description:
          'Moves a pending station to accepted, so its next BootNotification is accepted and drivers can charge there. A connected station is asked to boot again now (TriggerMessage BootNotification; a paired simulator reboots). Returns 409 NOT_PENDING when the station is not pending.',
        operationId: 'approveStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: successResponse,
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Station is not pending approval', [ERROR_CODES.NOT_PENDING]),
        },
      },
    },
    async (request, reply) => {
      const station = await onboardingRoute(request, reply, 'approve');
      if (station == null) return;

      // Nudge a simulator out of a stale Pending boot state. Real stations
      // re-attempt BootNotification on their own retry interval, so this
      // only matters for simulators where the SimulatorManager listens on
      // css_commands and translates the action into a fresh BootNotification.
      if (station.isSimulator) {
        try {
          await getPubSub().publish(
            'css_commands',
            JSON.stringify({
              commandId: randomUUID(),
              stationId: station.stationId,
              action: 'rebootStation',
              params: {},
            }),
          );
        } catch (err) {
          // Pub/sub failure is non-fatal: the simulator's own retry timer
          // will eventually re-boot. Log and continue.
          request.log.warn({ err, stationId: station.stationId }, 'Simulator reboot nudge failed');
        }
      } else if (station.isOnline) {
        // A connected station waiting in Pending boots again now instead of
        // after its retry interval (OCPP 2.1 B02.FR.04, 1.6 TriggerMessage).
        // Fail-open: the station still retries on its own.
        try {
          await publishOcppCommand(getPubSub(), {
            stationId: station.stationId,
            action: 'TriggerMessage',
            payload: { requestedMessage: 'BootNotification' },
          });
        } catch (err) {
          request.log.warn(
            { err, stationId: station.stationId },
            'Boot trigger after approve failed',
          );
        }
      }

      return { success: true };
    },
  );

  app.post(
    '/stations/:id/unblock',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Unblock a station (sets status to pending)',
        description:
          'Moves a blocked station back to pending, where it waits for approval. Returns 409 NOT_BLOCKED when the station is not blocked.',
        operationId: 'unblockStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: successResponse,
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Not blocked', [ERROR_CODES.NOT_BLOCKED]),
        },
      },
    },
    async (request, reply) => {
      const station = await onboardingRoute(request, reply, 'unblock');
      if (station == null) return;
      return { success: true };
    },
  );

  app.post(
    '/stations/:id/reject',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Reject a pending station',
        description:
          'Moves a pending station to blocked: the CSMS refuses its connections until it is unblocked. Returns 409 NOT_PENDING when the station is not pending.',
        operationId: 'rejectStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: successResponse,
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Station is not pending approval', [ERROR_CODES.NOT_PENDING]),
        },
      },
    },
    async (request, reply) => {
      const station = await onboardingRoute(request, reply, 'reject');
      if (station == null) return;
      return { success: true };
    },
  );

  // --- Security events ---

  const securityEventItem = z
    .object({
      id: z.number().describe('Security event row ID'),
      stationId: z
        .string()
        .describe('Internal station identifier (nanoid) the event was raised on'),
      type: z
        .string()
        .describe(
          'OCPP security event type (e.g., FirmwareUpdated, InvalidTLSVersion, TamperDetectionActivated)',
        ),
      severity: z.string().describe('Severity level (critical, high, medium, low, info)'),
      timestamp: z.coerce.date().describe('Timestamp when the event occurred on the station'),
      techInfo: z
        .string()
        .nullable()
        .describe('Optional vendor-specific technical information about the event'),
      createdAt: z.coerce.date().describe('When the event row was inserted into the CSMS'),
    })
    .loose();

  const securityEventsQuery = paginationQuery.extend(
    z.object({
      severity: z.enum(SECURITY_SEVERITIES).optional().describe('Filter by severity level'),
    }).shape,
  );

  app.get(
    '/stations/:id/security-events',
    {
      onRequest: [authorize('stations:read', 'securityEvents:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List security events for a station',
        operationId: 'listStationSecurityEvents',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(securityEventsQuery),
        response: {
          200: paginatedResponse(securityEventItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof securityEventsQuery>;
      // A site user reads a moved station's events from its time at the site
      // only, by receipt time (security case 284).
      const since = await stationLogSince(id, userId);
      if (since === 'closed') return { data: [], total: 0 };

      const conditions = [eq(securityEvents.stationId, id)];
      if (since != null) conditions.push(gte(securityEvents.createdAt, since));
      if (query.severity != null) {
        conditions.push(eq(securityEvents.severity, query.severity));
      }
      if (query.search != null && query.search.length > 0) {
        conditions.push(ilike(securityEvents.type, `%${escapeLikePattern(query.search)}%`));
      }

      const where = and(...conditions);
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const [data, countResult] = await Promise.all([
        db
          .select()
          .from(securityEvents)
          .where(where)
          .orderBy(desc(securityEvents.timestamp))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(securityEvents).where(where),
      ]);

      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        typeof data extends (infer U)[] ? U : never
      >;
    },
  );

  // --- Station events ---

  const stationEventItem = z
    .object({
      id: z.number().describe('Event row ID'),
      stationId: z.string().describe('Station ID'),
      generatedAt: z.string().describe('Timestamp when the event was generated on the station'),
      seqNo: z.number().describe('Per-station sequence number'),
      tbc: z.boolean().describe('To-be-continued flag for multi-part reports'),
      eventData: z.record(z.string(), z.unknown()).describe('Raw OCPP event payload'),
      createdAt: z.string().describe('When the row was inserted'),
    })
    .loose();

  app.get(
    '/stations/:id/faults',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get the last fault of a station and of each of its EVSEs',
        description:
          'The last time the station (evseId 0) and each EVSE went to Faulted in the last 30 days, newest first, with the cause the station gave: the error code of an OCPP 1.6 StatusNotification, or the alert of an OCPP 2.0.1 or 2.1 NotifyEvent that arrived with the fault. `code` is null when the station named no cause.',
        operationId: 'listStationFaults',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: arrayResponse(stationFaultItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request) => {
      const station = await stationInScope(request);
      const { userId } = request.user as JwtPayload;
      const since = await stationLogSince(station.id, userId);
      return since === 'closed' ? [] : readStationFaults(station.id, since);
    },
  );

  app.get(
    '/stations/:id/events',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List OCPP events for a station',
        operationId: 'listStationEvents',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(paginationQuery),
        response: {
          200: paginatedResponse(stationEventItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof paginationQuery>;

      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const where = and(
        eq(stationEvents.stationId, id),
        inStationLogWindow(stationEvents.createdAt, await stationLogSince(id, userId)),
      );
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const [data, countResult] = await Promise.all([
        db
          .select()
          .from(stationEvents)
          .where(where)
          .orderBy(desc(stationEvents.generatedAt))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(stationEvents).where(where),
      ]);

      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        typeof data extends (infer U)[] ? U : never
      >;
    },
  );

  // --- Station variables ---

  const stationVariableItem = z
    .object({
      id: z.number().describe('Configuration row ID'),
      stationId: z.string().describe('Station ID'),
      component: z.string().describe('OCPP component name'),
      instance: z.string().nullable().describe('Component instance label'),
      evseId: z.number().nullable().describe('EVSE ID this variable belongs to'),
      connectorId: z.number().nullable().describe('Connector ID this variable belongs to'),
      variable: z.string().describe('OCPP variable name'),
      variableInstance: z.string().nullable().describe('Variable instance label'),
      value: z.string().nullable().describe('Reported variable value'),
      attributeType: z
        .enum(['Actual', 'Target', 'MinSet', 'MaxSet'])
        .describe('OCPP 2.1 AttributeEnumType'),
      source: z.string().describe('Where the row originated (e.g., NotifyReport, GetVariables)'),
      createdAt: z.string().describe('When the row was first observed'),
      updatedAt: z.string().describe('When the row was last updated'),
    })
    .loose();

  app.get(
    '/stations/:id/variables',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List reported variables for a station',
        operationId: 'listStationVariables',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(stationVariablesQuery),
        response: {
          200: paginatedResponse(stationVariableItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof stationVariablesQuery>;

      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const conditions = [eq(stationConfigurations.stationId, id)];
      if (query.search != null && query.search.length > 0) {
        const searchCondition = or(
          ilike(stationConfigurations.component, containsPattern(query.search)),
          ilike(stationConfigurations.variable, containsPattern(query.search)),
          ilike(stationConfigurations.value, containsPattern(query.search)),
        );
        if (searchCondition != null) conditions.push(searchCondition);
      }

      const where = and(...conditions);
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const [data, countResult] = await Promise.all([
        db
          // The columns the reply had before the unit and monitoring support were added.
          .select({
            id: stationConfigurations.id,
            stationId: stationConfigurations.stationId,
            component: stationConfigurations.component,
            instance: stationConfigurations.instance,
            evseId: stationConfigurations.evseId,
            connectorId: stationConfigurations.connectorId,
            variable: stationConfigurations.variable,
            variableInstance: stationConfigurations.variableInstance,
            value: stationConfigurations.value,
            attributeType: stationConfigurations.attributeType,
            source: stationConfigurations.source,
            createdAt: stationConfigurations.createdAt,
            updatedAt: stationConfigurations.updatedAt,
          })
          .from(stationConfigurations)
          .where(where)
          .orderBy(...stationVariableListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(stationConfigurations).where(where),
      ]);

      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        typeof data extends (infer U)[] ? U : never
      >;
    },
  );

  // --- Firmware history ---

  const firmwareHistoryItem = z
    .object({
      id: z.number().describe('Firmware update row ID'),
      stationId: z.string().describe('Station ID'),
      requestId: z.number().nullable().describe('OCPP request ID'),
      firmwareUrl: z.string().describe('URL the station downloads firmware from'),
      retrieveDateTime: z
        .string()
        .nullable()
        .describe('When the station should retrieve the firmware'),
      status: z.string().nullable().describe('Latest firmware update status reported by station'),
      statusInfo: z
        .record(z.string(), z.unknown())
        .nullable()
        .describe('Additional OCPP status info'),
      campaignId: z.string().nullable().describe('Linked firmware campaign ID, if any'),
      initiatedAt: z.string().describe('When the firmware update was initiated'),
      lastStatusAt: z.string().nullable().describe('When the most recent status was received'),
      createdAt: z.string().describe('Row creation timestamp'),
      updatedAt: z.string().describe('Row update timestamp'),
      version: z
        .string()
        .nullable()
        .describe('Target firmware version from the linked campaign, if any'),
    })
    .loose();

  app.get(
    '/stations/:id/firmware-history',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List firmware update history for a station',
        operationId: 'listStationFirmwareHistory',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(stationFirmwareHistoryQuery),
        response: {
          200: paginatedResponse(firmwareHistoryItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof stationFirmwareHistoryQuery>;

      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const where = and(
        eq(firmwareUpdates.stationId, id),
        inStationLogWindow(firmwareUpdates.createdAt, await stationLogSince(id, userId)),
      );
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const [data, countResult] = await Promise.all([
        db
          .select({
            id: firmwareUpdates.id,
            stationId: firmwareUpdates.stationId,
            requestId: firmwareUpdates.requestId,
            firmwareUrl: firmwareUpdates.firmwareUrl,
            retrieveDateTime: firmwareUpdates.retrieveDateTime,
            status: firmwareUpdates.status,
            statusInfo: firmwareUpdates.statusInfo,
            campaignId: firmwareUpdates.campaignId,
            initiatedAt: firmwareUpdates.initiatedAt,
            lastStatusAt: firmwareUpdates.lastStatusAt,
            createdAt: firmwareUpdates.createdAt,
            updatedAt: firmwareUpdates.updatedAt,
            version: firmwareCampaigns.version,
          })
          .from(firmwareUpdates)
          .leftJoin(firmwareCampaigns, eq(firmwareCampaigns.id, firmwareUpdates.campaignId))
          .where(where)
          .orderBy(...stationFirmwareListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(firmwareUpdates).where(where),
      ]);

      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        typeof data extends (infer U)[] ? U : never
      >;
    },
  );

  // --- Charging profiles ---

  const chargingProfileItem = z
    .object({
      id: z.number().describe('Charging profile row ID'),
      stationId: z.string().describe('Station ID'),
      source: z.string().describe('Where the profile originated (csms_set or station_reported)'),
      evseId: z.number().nullable().describe('EVSE ID the profile applies to (0 = whole station)'),
      requestId: z.number().nullable().describe('OCPP request ID'),
      chargingLimitSource: z.string().nullable().describe('OCPP charging limit source'),
      tbc: z.boolean().describe('To-be-continued flag for multi-part reports'),
      profileData: z
        .unknown()
        .describe('Raw OCPP charging profile payload (object or array)')
        .optional(),
      sentAt: z.string().nullable().describe('When the CSMS sent the profile to the station'),
      reportedAt: z.string().nullable().describe('When the station reported the profile'),
      createdAt: z.string().describe('Row creation timestamp'),
      templateId: z
        .string()
        .nullable()
        .describe('Linked charging profile template ID, if any (csms_set rows only)'),
      templateName: z
        .string()
        .nullable()
        .describe('Linked charging profile template name, if any (csms_set rows only)'),
    })
    .loose();

  app.get(
    '/stations/:id/charging-profiles',
    {
      onRequest: [authorize('smartCharging:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List charging profiles for a station',
        description:
          'The page of profiles and loadManaged: true while load management sets the limit of the station, which then takes no session profile.',
        operationId: 'listStationChargingProfiles',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(stationChargingProfilesQuery),
        response: {
          200: paginatedResponse(chargingProfileItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof stationChargingProfilesQuery>;

      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const where = eq(chargingProfiles.stationId, id);
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      // Soft-link CSMS-pushed profiles back to their template by matching the
      // OCPP profile.id stored in profile_data against chargingProfileTemplates.profileId.
      // Station-reported profiles can carry a non-numeric `id` (or omit it entirely),
      // so guard the ::int cast with a regex predicate to avoid a 500 on malformed
      // rows. Only attempt the join for csms_set rows where the projection writes
      // a numeric id; null out template fields for everything else in JS.
      const profileIdExpr = sql<number>`CASE WHEN ${chargingProfiles.profileData} ->> 'id' ~ '^-?[0-9]+$' THEN (${chargingProfiles.profileData} ->> 'id')::int ELSE NULL END`;
      const templateSiteIds = await getUserSiteIds(userId);

      const [rows, countResult, managed] = await Promise.all([
        db
          .select({
            profile: chargingProfiles,
            templateId: chargingProfileTemplates.id,
            templateName: chargingProfileTemplates.name,
          })
          .from(chargingProfiles)
          // A template that targets another site is hidden from a site-restricted
          // user (a station that moved keeps profiles pushed from its old site).
          .leftJoin(
            chargingProfileTemplates,
            and(
              eq(chargingProfileTemplates.profileId, profileIdExpr),
              templateSiteIds != null
                ? chargingProfileTemplateInScopeSql(templateSiteIds)
                : undefined,
            ),
          )
          .where(where)
          .orderBy(...stationChargingProfileListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(chargingProfiles).where(where),
        loadManagedStationIds([id]),
      ]);

      const data = rows.map((row) => ({
        ...row.profile,
        templateId: row.profile.source === 'csms_set' ? row.templateId : null,
        templateName: row.profile.source === 'csms_set' ? row.templateName : null,
      }));

      return {
        data,
        total: countResult[0]?.total ?? 0,
        loadManaged: managed.has(id),
      } satisfies PaginatedResponse<(typeof data)[number]> & { loadManaged: boolean };
    },
  );

  // POST /stations/:id/charging-profiles/refresh
  app.post(
    '/stations/:id/charging-profiles/refresh',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Refresh charging profiles from the station via OCPP GetChargingProfiles',
        description:
          'Dispatches GetChargingProfiles to pull the current set of profiles from the station. The station response is processed asynchronously by the ReportChargingProfiles event projection, which mirrors profiles into the charging_profiles table. OCPP 1.6 is not supported (returns 400). Returns 502 OCPP_COMMAND_FAILED when the station answers with an OCPP error, the command cannot be delivered, or no answer comes in time.',
        operationId: 'refreshStationChargingProfiles',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: successResponse,
          400: errorWith('Station offline', [ERROR_CODES.STATION_OFFLINE]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          502: errorWith('Ocpp command failed', [ERROR_CODES.OCPP_COMMAND_FAILED]),
          504: stationTimeoutResponse,
        },
      },
      // Each refresh fires an OCPP GetChargingProfiles message at the
      // station; without a per-user cap a stuck UI or a debugging script
      // can spam the station and the OCPP message bus.
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
          keyGenerator: (request) => {
            const userId = (request.user as unknown as Record<string, unknown> | undefined)?.[
              'userId'
            ];
            return typeof userId === 'string' ? userId : request.ip;
          },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [station] = await db
        .select({
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      if (station.ocppProtocol === 'ocpp1.6') {
        await reply
          .status(400)
          .send({ error: 'Not supported for OCPP 1.6', code: 'NOT_SUPPORTED' });
        return;
      }

      const payload = {
        requestId: Math.floor(Math.random() * 2147483647),
        chargingProfile: {},
      };
      const result = await sendOcppCommandAndWait(
        station.stationId,
        'GetChargingProfiles',
        payload,
        '2.1',
      );

      if (result.error != null) {
        await sendCommandFailure(reply, result);
        return;
      }

      return { success: true };
    },
  );

  // POST /stations/:id/charging-profiles/composite
  const compositeBody = z.object({
    evseId: z.number().int().min(0).optional().describe('EVSE ID (defaults to 0)'),
    duration: z
      .number()
      .int()
      .min(1)
      // OCPP 2.1 GetCompositeSchedule duration is bounded in practice;
      // cap at one year so a typo (e.g. milliseconds-instead-of-seconds)
      // doesn't ask the station to compute a multi-decade schedule.
      .max(31536000)
      .optional()
      .describe('Duration in seconds (1-31536000, defaults to 86400)'),
    chargingRateUnit: z.enum(['W', 'A']).optional().describe('Charging rate unit (W or A)'),
  });

  // OCPP GetCompositeScheduleResponse passes through unchanged.
  const compositeScheduleResponse = z
    .object({
      status: z.string().optional().describe('OCPP composite schedule status (Accepted/Rejected)'),
      statusInfo: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Additional OCPP status info'),
      schedule: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Composite charging schedule payload'),
    })
    .loose();

  app.post(
    '/stations/:id/charging-profiles/composite',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Get composite charging schedule from the station',
        operationId: 'getStationCompositeSchedule',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(compositeBody),
        response: {
          200: itemResponse(compositeScheduleResponse),
          400: errorWith('Station offline', [ERROR_CODES.STATION_OFFLINE]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          502: errorWith('Ocpp command failed', [ERROR_CODES.OCPP_COMMAND_FAILED]),
          504: stationTimeoutResponse,
        },
      },
      // Same spam vector as the sibling /refresh endpoint: a stuck UI or
      // debugging script can fire GetCompositeSchedule repeatedly, and the
      // station has to compute and serialise the schedule each time. Match
      // the refresh cap so both station-poking endpoints share the budget.
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
          keyGenerator: (request) => {
            const userId = (request.user as unknown as Record<string, unknown> | undefined)?.[
              'userId'
            ];
            return typeof userId === 'string' ? userId : request.ip;
          },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const body = request.body as z.infer<typeof compositeBody>;

      const [station] = await db
        .select({
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      const payload = {
        evseId: body.evseId ?? 0,
        duration: body.duration ?? 86400,
        chargingRateUnit: body.chargingRateUnit,
      };

      const result = await sendOcppCommandAndWait(
        station.stationId,
        'GetCompositeSchedule',
        payload,
      );

      if (result.error != null) {
        await sendCommandFailure(reply, result);
        return;
      }

      return result.response ?? {};
    },
  );

  // POST /stations/:id/charging-profiles/clear
  const clearProfileBody = z.object({
    chargingProfileId: z
      .number()
      .int()
      .optional()
      .describe('Specific charging profile ID to clear'),
    chargingProfilePurpose: z
      .enum(CLEARABLE_PROFILE_PURPOSES)
      .optional()
      .describe(
        'Clear the profiles with this OCPP 2.1 purpose. External constraints and local generation profiles cannot be cleared (OCPP 2.1 K10.FR.06). OCPP 1.6 stations get ChargePointMaxProfile for ChargingStationMaxProfile.',
      ),
    stackLevel: z.number().int().min(0).optional().describe('Stack level to clear'),
    evseId: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('EVSE ID to clear profiles for (0 for station-wide profiles)'),
  });

  // OCPP ClearChargingProfileResponse passes through. When the station never
  // returned a payload, the handler falls back to `{ success: true }`.
  const clearChargingProfileResponse = z
    .object({
      status: z.string().optional().describe('OCPP clear status (Accepted/Unknown)'),
      statusInfo: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Additional OCPP status info'),
      success: z.boolean().optional().describe('Set when no station response was available'),
    })
    .loose();

  app.post(
    '/stations/:id/charging-profiles/clear',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Clear charging profiles from the station',
        description:
          'Dispatches ClearChargingProfile with the supplied criteria (purpose, stackLevel, evseId) or a specific chargingProfileId. An empty body clears every profile the CSMS may clear: one ClearChargingProfile per purpose on OCPP 2.1 stations (a 2.1 clear must name an id or a criterion), one empty clear on OCPP 1.6. On Accepted, deletes the matching rows of this station from the charging_profiles mirror (external constraints and local generation profiles stay, the station keeps them) and triggers a best-effort GetChargingProfiles refresh on OCPP 2.1 stations. Returns 502 OCPP_COMMAND_FAILED when every command failed: the station answered with an OCPP error, the command could not be delivered, or no answer came in time.',
        operationId: 'clearStationChargingProfiles',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(clearProfileBody),
        response: {
          200: itemResponse(clearChargingProfileResponse),
          400: errorWith(
            'Station offline, a purpose OCPP 2.0.1 does not define, or a clear of the TxProfile of a session the depot plan charges',
            [
              ERROR_CODES.STATION_OFFLINE,
              ERROR_CODES.OCPP_VERSION_MISMATCH,
              ERROR_CODES.CHARGING_PROFILE_LOAD_MANAGED,
            ],
          ),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          502: errorWith('Ocpp command failed', [ERROR_CODES.OCPP_COMMAND_FAILED]),
          504: stationTimeoutResponse,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const body = request.body as z.infer<typeof clearProfileBody>;

      const [station] = await db
        .select({
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      // Reshape API body into OCPP 2.1 ClearChargingProfileRequest. Criteria
      // (purpose/stackLevel/evseId) live under `chargingProfileCriteria`;
      // `chargingProfileId` stays at the top level.
      const criteria: Record<string, unknown> = {};
      if (body.chargingProfilePurpose != null)
        criteria.chargingProfilePurpose = body.chargingProfilePurpose;
      if (body.stackLevel != null) criteria.stackLevel = body.stackLevel;
      if (body.evseId != null) criteria.evseId = body.evseId;
      const ocppPayload: Record<string, unknown> = {};
      if (body.chargingProfileId != null) ocppPayload.chargingProfileId = body.chargingProfileId;
      if (Object.keys(criteria).length > 0) ocppPayload.chargingProfileCriteria = criteria;

      // A 2.1 clear must name a profile id or at least one criterion
      // (K10.FR.02), so "clear all" goes as one clear per purpose the CSMS may
      // clear. A 1.6 clear without fields clears every profile.
      const is2x = isOcpp2x(station.ocppProtocol);
      // The OCPP server's ClearChargingProfile projection removes the stored
      // copies of the profiles each Accepted clear removed. A 2.0.1 station has
      // no PriorityCharging purpose, so "clear all" leaves it out.
      const payloads: Record<string, unknown>[] =
        Object.keys(ocppPayload).length === 0 && is2x
          ? CLEARABLE_PROFILE_PURPOSES.filter(
              (purpose) =>
                isOcpp21(station.ocppProtocol) || !OCPP21_ONLY_PROFILE_PURPOSES.includes(purpose),
            ).map((purpose) => ({
              chargingProfileCriteria: { chargingProfilePurpose: purpose },
            }))
          : [ocppPayload];

      // A clear that could remove the plan TxProfile of a planned session.
      for (const payload of payloads) {
        const conflict = await loadManagementProfileConflict(
          station.stationId,
          'ClearChargingProfile',
          payload,
        );
        if (conflict != null) {
          await reply.status(400).send({ error: conflict, code: 'CHARGING_PROFILE_LOAD_MANAGED' });
          return;
        }
      }

      let accepted = false;
      let lastResponse: Record<string, unknown> | undefined;
      let firstFailure: { error: string; timedOut?: boolean | undefined } | undefined;
      let refusal: string | null = null;
      for (const payload of payloads) {
        const result = await sendOcppCommandAndWait(
          station.stationId,
          'ClearChargingProfile',
          payload,
        );
        if (result.error != null) {
          firstFailure ??= { error: result.error, timedOut: result.timedOut };
          refusal ??= ocppVersionMismatchReason(result);
          continue;
        }
        const response = result.response;
        if (response?.['status'] === 'Accepted') {
          accepted = true;
          lastResponse = response;
        } else if (!accepted) {
          lastResponse = response;
        }
      }

      // Like the generic command routes, the dispatch is audited with its
      // outcome whether the station accepted, refused or never answered.
      const clearOutcome = accepted
        ? 'Accepted'
        : ((lastResponse?.['status'] as string | undefined) ??
          (firstFailure == null
            ? 'unknown'
            : firstFailure.timedOut === true
              ? 'timeout'
              : `error: ${firstFailure.error}`));
      await auditStationChange(request, id, 'command_dispatched', {
        after: { action: 'ClearChargingProfile', payload: payloads, outcome: clearOutcome },
        notes: `ClearChargingProfile (${clearOutcome})`,
      });

      if (lastResponse == null && refusal != null) {
        await reply.status(400).send({ error: refusal, code: 'OCPP_VERSION_MISMATCH' });
        return;
      }
      if (lastResponse == null && firstFailure != null) {
        await sendCommandFailure(reply, firstFailure);
        return;
      }

      // Auto-refresh station_reported rows on OCPP 2.1 stations. Fire-and-forget
      // GetChargingProfiles so the projection re-mirrors the station's actual
      // current state. 1.6 has no equivalent command (and no ReportChargingProfiles
      // payload), so the explicit DELETE above is the only mechanism for 1.6.
      if (accepted && is2x) {
        void sendOcppCommandAndWait(
          station.stationId,
          'GetChargingProfiles',
          { requestId: Math.floor(Math.random() * 2147483647), chargingProfile: {} },
          '2.1',
        ).catch(() => {
          // Best-effort refresh; don't fail the clear response on transport issues.
        });
      }

      return lastResponse ?? { success: true };
    },
  );

  // POST /stations/:id/charging-profiles/push
  const pushChargingProfileBody = z.object({
    templateId: z.string().min(1).describe('Charging profile template ID'),
  });

  app.post(
    '/stations/:id/charging-profiles/push',
    {
      onRequest: [authorize('smartCharging:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Push a charging profile template to this station',
        description:
          'Dispatches a best-effort ClearChargingProfile for the same purpose/stackLevel/evseId, then SetChargingProfile with the template payload. On Accepted, fires a background GetChargingProfiles to refresh the CSMS mirror (OCPP 2.1 only). Returns success=false with the station status when rejected.',
        operationId: 'pushStationChargingProfile',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(pushChargingProfileBody),
        response: {
          200: itemResponse(
            z
              .object({
                success: z
                  .boolean()
                  .describe('Whether the station accepted the charging profile push'),
                status: z
                  .string()
                  .describe('OCPP SetChargingProfile response status (Accepted, Rejected, etc.)'),
                errorInfo: z
                  .string()
                  .optional()
                  .describe('Error description when the push failed or was rejected'),
              })
              .loose(),
          ),
          400: errorWith(
            'Station offline, the template breaks a rule, profile id reserved, the profile would override load management, or OCPP 2.0.1 cannot take the template',
            [
              ERROR_CODES.STATION_OFFLINE,
              ERROR_CODES.VALIDATION_ERROR,
              ERROR_CODES.CHARGING_PROFILE_ID_RESERVED,
              ERROR_CODES.CHARGING_PROFILE_LOAD_MANAGED,
              ERROR_CODES.OCPP_VERSION_MISMATCH,
            ],
          ),
          404: errorWith('Resource not found', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.TEMPLATE_NOT_FOUND,
          ]),
          502: errorWith('Station rejected the command', [ERROR_CODES.STATION_REJECTED]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const body = request.body as z.infer<typeof pushChargingProfileBody>;

      const [station] = await db
        .select({
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      // A template that targets another site or station is not found for a
      // site-restricted user, and a company-wide one needs access to every
      // site to push.
      const profileSiteIds = await getUserSiteIds(userId);
      const template = await findScopedChargingProfileTemplate(body.templateId, profileSiteIds);
      if (template == null || isRestrictedCompanyWideWrite(profileSiteIds, template.targetFilter)) {
        await reply.status(404).send(TEMPLATE_NOT_FOUND);
        return;
      }

      const version = station.ocppProtocol === 'ocpp1.6' ? '1.6' : '2.1';

      // Checked before anything is sent: the push clears the old profile of the station first,
      // which then would have no limit.
      assertTemplateProfileIdAllowed(template.profileId);
      const problem = templateStateProblem({ ...template, ocppVersion: version });
      if (problem != null) {
        await reply.status(400).send(templateProblemReply(problem));
        return;
      }

      const templateRefusal =
        station.ocppProtocol === 'ocpp2.0.1' ? chargingProfileOcpp201Refusal(template) : null;
      if (templateRefusal != null) {
        await reply.status(400).send({
          error: `The template cannot be sent to an OCPP 2.0.1 station: ${templateRefusal}`,
          code: 'OCPP_VERSION_MISMATCH',
        });
        return;
      }

      // K01.FR.81: an OCPP 2.1 station rejects an id at or below its
      // MaxExternalConstraintsId. OCPP 2.0.1 has no such variable.
      const maxExternalId = isOcpp21(station.ocppProtocol)
        ? (await maxExternalConstraintsIds([id])).get(id)
        : undefined;
      assertNotLimitCheckProfileId(template.profileId);
      if (isOcpp21(station.ocppProtocol)) {
        assertProfileIdAllowed(template.profileId, maxExternalId);
      }
      // A profile that would lift or replace a load management limit of the station.
      const conflict = await loadManagementProfileConflict(
        station.stationId,
        'SetChargingProfile',
        templateProfilePayload(template),
        { maxExternalId: maxExternalId ?? null },
      );
      if (conflict != null) {
        await reply.status(400).send({ error: conflict, code: 'CHARGING_PROFILE_LOAD_MANAGED' });
        return;
      }

      // Best-effort clear existing profile with same purpose/stackLevel/evseId.
      // OCPP 2.1 wants the criteria nested under `chargingProfileCriteria`.
      let cleared: SlotClear = 'unknown';
      try {
        cleared = await clearProfileSlotBeforePush(station.stationId, template);
      } catch (err) {
        request.log.warn(
          { err, stationId: station.stationId },
          'ClearChargingProfile before the push failed, sending SetChargingProfile anyway',
        );
      }

      // Build SetChargingProfile payload
      const payload = {
        evseId: template.evseId,
        chargingProfile: {
          id: template.profileId,
          stackLevel: template.stackLevel,
          chargingProfilePurpose: template.profilePurpose,
          chargingProfileKind: template.profileKind,
          recurrencyKind: template.recurrencyKind || undefined,
          validFrom: template.validFrom?.toISOString() || undefined,
          validTo: template.validTo?.toISOString() || undefined,
          chargingSchedule: [
            {
              id: 1,
              chargingRateUnit: template.chargingRateUnit,
              startSchedule: template.startSchedule?.toISOString() || undefined,
              duration: template.duration || undefined,
              chargingSchedulePeriod: template.schedulePeriods,
            },
          ],
        },
      };

      const result = await sendOcppCommandAndWait(station.stationId, 'SetChargingProfile', payload);

      const pushRefusal = ocppVersionMismatchReason(result);
      if (pushRefusal != null) {
        await reply.status(400).send({ error: pushRefusal, code: 'OCPP_VERSION_MISMATCH' });
        return;
      }
      if (result.error != null) {
        return {
          success: false,
          status: 'Failed',
          errorInfo: pushFailureInfo(result.error, template, cleared, stationAnswered(result)),
        };
      }

      const response = result.response as { status?: string } | undefined;
      const status = response?.status ?? 'Unknown';

      // Auto-refresh station_reported rows on OCPP 2.1 stations so the CSMS
      // mirror reflects the new on-station profile set without a manual
      // Refresh click. Fire-and-forget; do not block the push response.
      if (status === 'Accepted' && version === '2.1') {
        void sendOcppCommandAndWait(
          station.stationId,
          'GetChargingProfiles',
          { requestId: Math.floor(Math.random() * 2147483647), chargingProfile: {} },
          '2.1',
        ).catch(() => {});
      }

      if (status === 'Accepted') {
        const actor = getAuditActor(request);
        await writeAudit(
          { table: stationAuditLog, idColumn: 'station_id' },
          {
            entityId: id,
            entityIdSnapshot: id,
            action: 'configuration_pushed',
            ...actor,
            notes: `Charging profile template "${template.name}" pushed`,
          },
          db,
          request.log,
        );
      }

      return {
        success: status === 'Accepted',
        status,
        errorInfo:
          status !== 'Accepted' ? pushFailureInfo(status, template, cleared, true) : undefined,
      };
    },
  );

  // POST /stations/:id/configurations/push
  const pushConfigBody = z.object({
    templateId: z.string().min(1).describe('Configuration template ID'),
  });

  app.post(
    '/stations/:id/configurations/push',
    {
      onRequest: [authorize(...ocppCommandRoutePermissions('SetVariables'))],
      schema: {
        tags: ['Stations'],
        summary: 'Push a configuration template to this station',
        description:
          'Iterates the template variables and dispatches SetVariables (OCPP 2.1, batched) or one ChangeConfiguration per variable (OCPP 1.6). Per-variable results are returned with the per-variable status. After a successful push, a refresh (GetBaseReport on 2.1, GetConfiguration on 1.6) updates the CSMS mirror. Returns success=true when the station took every variable: Accepted, or RebootRequired for a value that holds after the next restart. The push never restarts the station. A template for an OCPP version other than the one the station uses is refused with 400 OCPP_VERSION_MISMATCH. A template that names a station credential (BasicAuthPassword, AuthorizationKey) is refused with 400 STATION_CREDENTIALS_ROUTE_REQUIRED: change station passwords with POST /v1/stations/{id}/credentials. A template that names a boot-owned variable (the heartbeat interval or a meter value setting, which the station data plan sets at every boot) is refused with 400 DATA_PLAN_SETTING_IN_TEMPLATE, details.variables naming them. A 2.x variable with a variable instance is sent with that instance.',
        operationId: 'pushStationConfiguration',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(pushConfigBody),
        response: {
          200: itemResponse(
            z
              .object({
                success: z
                  .boolean()
                  .describe(
                    'Whether the station took every variable in the template (Accepted, or RebootRequired: the value holds after the next restart)',
                  ),
                results: z
                  .array(
                    z
                      .object({
                        component: z
                          .string()
                          .describe('OCPP component name the variable belongs to'),
                        variable: z.string().describe('OCPP variable name'),
                        variableInstance: z
                          .string()
                          .nullable()
                          .optional()
                          .describe('OCPP 2.x variable instance, absent when none'),
                        status: z
                          .string()
                          .describe(
                            'Per-variable result (Accepted, Rejected, NotSupported, error message, etc.)',
                          ),
                      })
                      .loose(),
                  )
                  .describe('Per-variable push result, in the order the variables were sent'),
              })
              .loose(),
          ),
          400: errorWith(
            'Station offline, another OCPP version, a station credential, security or boot-owned variable',
            [
              ERROR_CODES.STATION_OFFLINE,
              ERROR_CODES.OCPP_VERSION_MISMATCH,
              ERROR_CODES.STATION_CREDENTIALS_ROUTE_REQUIRED,
              ERROR_CODES.STATION_SECURITY_ROUTE_REQUIRED,
              ERROR_CODES.DATA_PLAN_SETTING_IN_TEMPLATE,
            ],
            templateRefusalDetails,
          ),
          404: errorWith('Resource not found', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.TEMPLATE_NOT_FOUND,
          ]),
          502: errorWith('Station rejected the command', [ERROR_CODES.STATION_REJECTED]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const body = request.body as z.infer<typeof pushConfigBody>;

      const [station] = await db
        .select({
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      // A template bound to another site's station or site is not found for a
      // site-restricted user. A company-wide template needs access to every
      // site to push, and a template bound to a
      // station is pushed to that station only.
      const configSiteIds = await getUserSiteIds(userId);
      const template = await findScopedConfigTemplate(body.templateId, configSiteIds);
      if (
        template == null ||
        isRestrictedCompanyWideWrite(configSiteIds, template.targetFilter, template.stationId) ||
        (template.stationId != null && template.stationId !== id)
      ) {
        await reply.status(404).send(TEMPLATE_NOT_FOUND);
        return;
      }

      const variables = template.variables as ConfigPushVariable[];

      if (variables.length === 0) {
        return { success: true, results: [] };
      }
      const ocppVersion = station.ocppProtocol === 'ocpp1.6' ? '1.6' : '2.1';
      // A template holds the variable names of one OCPP version: a 1.6 key
      // sent to a 2.1 station (or the reverse) is never a valid variable.
      if (template.ocppVersion !== ocppVersion) {
        await reply.status(400).send({
          error: `The template is for OCPP ${template.ocppVersion}, the station uses OCPP ${ocppVersion}`,
          code: 'OCPP_VERSION_MISMATCH',
        });
        return;
      }
      // A template saved before v0.1.45 can still name a credential, and one
      // saved before v0.1.48 a boot-owned variable.
      assertNoCredentialVariables(variables);
      assertNoBootOwnedVariables(template.ocppVersion, variables);

      const results: Array<{
        component: string;
        variable: string;
        variableInstance?: string | null;
        status: string;
      }> = [];
      let hasFailure = false;

      if (ocppVersion === '1.6') {
        // OCPP 1.6: one SetVariables per variable
        for (const v of variables) {
          const result = await sendOcppCommandAndWait(station.stationId, 'SetVariables', {
            setVariableData: [
              {
                component: { name: v.component },
                variable: { name: v.variable },
                attributeValue: v.value,
              },
            ],
          });

          if (result.error != null) {
            results.push({ component: v.component, variable: v.variable, status: result.error });
            hasFailure = true;
          } else {
            const setResult = result.response as {
              setVariableResult?: Array<{ attributeStatus?: string }>;
              status?: string;
            };
            const status =
              setResult.setVariableResult?.[0]?.attributeStatus ?? setResult.status ?? 'Unknown';
            results.push({ component: v.component, variable: v.variable, status });
            if (!isTaken(status)) hasFailure = true;
          }
        }
      } else {
        // OCPP 2.1: bulk SetVariables
        const result = await sendOcppCommandAndWait(
          station.stationId,
          'SetVariables',
          {
            setVariableData: variables.map((v) => ({
              component: { name: v.component },
              variable: setVariableTarget(v),
              attributeValue: v.value,
            })),
          },
          ocppVersion,
        );

        if (result.error != null) {
          for (const v of variables) {
            results.push({
              component: v.component,
              variable: v.variable,
              ...(v.variableInstance != null ? { variableInstance: v.variableInstance } : {}),
              status: result.error,
            });
          }
          hasFailure = true;
        } else {
          const response = result.response as {
            setVariableResult?: Array<{
              attributeStatus?: string;
              component?: { name?: string };
              variable?: { name?: string; instance?: string };
            }>;
          };
          const setResults = response.setVariableResult ?? [];
          for (const r of setResults) {
            const status = r.attributeStatus ?? 'Unknown';
            results.push({
              component: r.component?.name ?? '',
              variable: r.variable?.name ?? '',
              ...(r.variable?.instance != null ? { variableInstance: r.variable.instance } : {}),
              status,
            });
            if (!isTaken(status)) hasFailure = true;
          }
          for (const v of unansweredVariables(variables, setResults)) {
            results.push({
              component: v.component,
              variable: v.variable,
              ...(v.variableInstance != null ? { variableInstance: v.variableInstance } : {}),
              status: 'Unknown',
            });
            hasFailure = true;
          }
        }
      }

      // After push, refresh station configurations
      try {
        if (ocppVersion === '1.6') {
          await sendOcppCommandAndWait(station.stationId, 'GetConfiguration', {}, ocppVersion);
        } else {
          await sendOcppCommandAndWait(
            station.stationId,
            'GetBaseReport',
            {
              requestId: Math.floor(Math.random() * 2147483647),
              reportBase: 'FullInventory',
            },
            ocppVersion,
          );
        }
      } catch (err) {
        request.log.warn(
          { err, stationId: station.stationId },
          'Configuration refresh after the push failed, keeping the push result',
        );
      }

      // Audited whatever the outcome: a partly accepted push still changed
      // the variables the station accepted.
      const acceptedCount = results.filter((r) => isTaken(r.status)).length;
      await auditStationChange(request, id, 'configuration_pushed', {
        after: { templateId: body.templateId, results },
        notes: `Config template "${template.name}" pushed (${String(acceptedCount)} of ${String(variables.length)} accepted)`,
      });

      return { success: !hasFailure, results };
    },
  );

  // --- EV Charging Needs ---

  const evChargingNeedsItem = z
    .object({
      id: z.number().describe('EV charging needs row ID'),
      stationId: z.string().describe('Station ID'),
      evseId: z.number().describe('EVSE ID the needs apply to'),
      chargingNeeds: z
        .record(z.string(), z.unknown())
        .describe('Raw OCPP NotifyEVChargingNeeds payload'),
      departureTime: z.string().nullable().describe('Driver-provided departure time'),
      requestedEnergyTransfer: z
        .string()
        .nullable()
        .describe('Requested energy transfer mode (e.g., DC, AC_single_phase)'),
      controlMode: z.string().nullable().describe('Control mode (e.g., ScheduledControl)'),
      maxScheduleTuples: z.number().nullable().describe('Maximum number of schedule tuples'),
      csmsChargingProfile: z
        .record(z.string(), z.unknown())
        .nullable()
        .describe(
          'The ISO 15118 TxProfile the CSMS sent for these needs: { payload: SetChargingProfile payload, renegotiations }, null when none was sent',
        ),
      createdAt: z.string().describe('Row creation timestamp'),
      updatedAt: z.string().describe('Row update timestamp'),
    })
    .loose();

  app.get(
    '/stations/:id/ev-charging-needs',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List EV charging needs for a station',
        operationId: 'listStationEvChargingNeeds',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: arrayResponse(evChargingNeedsItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const data = await db
        .select()
        .from(evChargingNeeds)
        .where(
          and(
            eq(evChargingNeeds.stationId, id),
            inStationLogWindow(evChargingNeeds.updatedAt, await stationLogSince(id, userId)),
          ),
        )
        .orderBy(desc(evChargingNeeds.updatedAt));

      return data;
    },
  );

  const evChargingScheduleItem = z
    .object({
      id: z.number().describe('EV charging schedule row ID'),
      stationId: z.string().describe('Station ID'),
      evseId: z.number().describe('EVSE ID'),
      timeBase: z
        .string()
        .nullable()
        .describe('Time the schedule periods are relative to (ISO 8601)'),
      chargingSchedule: z
        .record(z.string(), z.unknown())
        .describe('The charging schedule the EV reported (OCPP ChargingScheduleType)'),
      withinLimits: z
        .boolean()
        .nullable()
        .describe(
          'Whether the schedule stays within the schedule the CSMS sent (false: rejected and renegotiated); null when not checked',
        ),
      createdAt: z.string().describe('Time the CSMS received the schedule'),
    })
    .loose();

  app.get(
    '/stations/:id/ev-charging-schedules',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List the charging schedules EVs reported for a station',
        operationId: 'listStationEvChargingSchedules',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(stationEvChargingSchedulesQuery),
        response: {
          200: paginatedResponse(evChargingScheduleItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof stationEvChargingSchedulesQuery>;
      const where = and(
        eq(evChargingSchedules.stationId, id),
        inStationLogWindow(evChargingSchedules.createdAt, await stationLogSince(id, userId)),
      );
      const [data, countResult] = await Promise.all([
        db
          .select()
          .from(evChargingSchedules)
          .where(where)
          .orderBy(...evChargingScheduleListSort.orderBy(query))
          .limit(query.limit)
          .offset((query.page - 1) * query.limit),
        db.select({ total: count() }).from(evChargingSchedules).where(where),
      ]);
      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        typeof data extends (infer U)[] ? U : never
      >;
    },
  );

  // --- Variable Monitoring Rules ---

  // OCPP 2.1 MonitorEnumType.
  const MONITOR_TYPES = [
    'UpperThreshold',
    'LowerThreshold',
    'Delta',
    'Periodic',
    'PeriodicClockAligned',
    'TargetDelta',
    'TargetDeltaRelative',
  ] as const;
  const MONITOR_POSITIVE_VALUE_TYPES = new Set<string>([
    'Delta',
    'Periodic',
    'PeriodicClockAligned',
  ]);

  const monitoringRuleItem = z
    .object({
      id: z.number().describe('Monitoring rule row ID'),
      stationId: z.string().describe('Station ID'),
      monitoringId: z
        .number()
        .nullable()
        .describe('OCPP monitor ID assigned by the station, if any'),
      component: z.string().describe('OCPP component name being monitored'),
      variable: z.string().describe('OCPP variable name being monitored'),
      type: z.enum(MONITOR_TYPES).describe('Monitor type (OCPP 2.1 MonitorEnumType)'),
      value: z.string().describe('Threshold or interval value (numeric stored as string)'),
      severity: z.number().describe('OCPP severity level 0-9'),
      status: z.enum(['pending', 'active', 'cleared', 'error']).describe('Rule status'),
      errorInfo: z.string().nullable().describe('Error info when status is error'),
      createdAt: z.string().describe('Row creation timestamp'),
      updatedAt: z.string().describe('Row update timestamp'),
    })
    .loose();

  // The reply keeps the columns it had before the low signal monitor columns
  // (component instance, source) were added.
  const MONITORING_RULE_COLUMNS = {
    id: variableMonitoringRules.id,
    stationId: variableMonitoringRules.stationId,
    monitoringId: variableMonitoringRules.monitoringId,
    component: variableMonitoringRules.component,
    variable: variableMonitoringRules.variable,
    type: variableMonitoringRules.type,
    value: variableMonitoringRules.value,
    severity: variableMonitoringRules.severity,
    status: variableMonitoringRules.status,
    errorInfo: variableMonitoringRules.errorInfo,
    createdAt: variableMonitoringRules.createdAt,
    updatedAt: variableMonitoringRules.updatedAt,
  };

  function monitoringRuleReply(
    row: typeof variableMonitoringRules.$inferSelect,
  ): Omit<
    typeof variableMonitoringRules.$inferSelect,
    'componentInstance' | 'source' | 'reportRequestId' | 'reportReason'
  > {
    return {
      id: row.id,
      stationId: row.stationId,
      monitoringId: row.monitoringId,
      component: row.component,
      variable: row.variable,
      type: row.type,
      value: row.value,
      severity: row.severity,
      status: row.status,
      errorInfo: row.errorInfo,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  const createMonitoringRuleBody = z
    .object({
      component: z.string().min(1).max(50).describe('OCPP component name'),
      variable: z.string().min(1).max(50).describe('OCPP variable name'),
      type: z.enum(MONITOR_TYPES).describe('Monitor type (OCPP 2.1 MonitorEnumType)'),
      value: z.number().describe('Threshold value or interval'),
      severity: z.number().int().min(0).max(9).default(0).describe('OCPP severity level 0-9'),
    })
    // A Delta monitor with a negative or zero value is rejected by the station
    // (N04.FR.14, N04.FR.20), and a periodic interval must be at least 1 second.
    .refine((b) => !MONITOR_POSITIVE_VALUE_TYPES.has(b.type) || b.value > 0, {
      error: 'value must be greater than 0 for Delta and periodic monitors',
      path: ['value'],
    });

  app.get(
    '/stations/:id/monitoring-rules',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List variable monitoring rules for a station',
        operationId: 'listStationMonitoringRules',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(stationMonitoringRulesQuery),
        response: {
          200: paginatedResponse(monitoringRuleItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof stationMonitoringRulesQuery>;

      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // The low signal monitors of the SIM settings are not operator rules.
      const where = and(
        eq(variableMonitoringRules.stationId, id),
        eq(variableMonitoringRules.source, 'operator'),
      );
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const [data, countResult] = await Promise.all([
        db
          .select(MONITORING_RULE_COLUMNS)
          .from(variableMonitoringRules)
          .where(where)
          .orderBy(...monitoringRuleListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(variableMonitoringRules).where(where),
      ]);

      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        typeof data extends (infer U)[] ? U : never
      >;
    },
  );

  app.post(
    '/stations/:id/monitoring-rules',
    {
      onRequest: [authorize(...ocppCommandRoutePermissions('SetVariableMonitoring'))],
      schema: {
        tags: ['Stations'],
        summary: 'Create a variable monitoring rule and send SetVariableMonitoring',
        description:
          'Inserts a variable_monitoring_rules row in pending state, sends SetVariableMonitoring to the station (OCPP 2.1 only, the station must be online) and waits for its reply. An Accepted result stores the monitor id the station assigned and sets the rule active. Any other result, a failed send or no reply sets the rule to error with the reason in errorInfo.',
        operationId: 'createStationMonitoringRule',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(createMonitoringRuleBody),
        response: {
          201: itemResponse(monitoringRuleItem),
          400: errorWith('Station offline, OCPP 1.6, or a monitor OCPP 2.0.1 does not define', [
            ERROR_CODES.STATION_OFFLINE,
            ERROR_CODES.NOT_SUPPORTED,
            ERROR_CODES.OCPP_VERSION_MISMATCH,
          ]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          502: errorWith('Station rejected the monitor or the command failed', [
            ERROR_CODES.MONITOR_REJECTED,
            ERROR_CODES.OCPP_COMMAND_FAILED,
          ]),
          504: errorWith('Station did not respond within timeout', [ERROR_CODES.STATION_TIMEOUT]),
        },
      },
    },
    async (request, reply) => {
      const body = parseZodRequest(createMonitoringRuleBody, request.body);
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [station] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      // Variable monitoring is OCPP 2.x device model only (use case N04).
      if (!isOcpp2x(station.ocppProtocol)) {
        await reply
          .status(400)
          .send({ error: 'Not supported for OCPP 1.6', code: 'NOT_SUPPORTED' });
        return;
      }
      if (station.ocppProtocol === 'ocpp2.0.1' && OCPP21_ONLY_MONITOR_TYPES.includes(body.type)) {
        await reply.status(400).send({
          error: `Monitor type ${body.type} is not available in OCPP 2.0.1`,
          code: 'OCPP_VERSION_MISMATCH',
        });
        return;
      }
      // A monitor is only stored once the station confirms it: an offline
      // station would leave the rule pending with no monitor id.
      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      const rule = await insertPendingMonitorRule({
        stationId: id,
        component: body.component,
        componentInstance: null,
        variable: body.variable,
        type: body.type,
        value: body.value,
        severity: body.severity,
        source: 'operator',
      });

      const result = await sendOcppCommandAndWait(
        station.stationId,
        'SetVariableMonitoring',
        { setMonitoringData: [setMonitoringDataItem(rule)] },
        '2.1',
      );

      const outcome = monitorSetOutcome(result);
      const [stored] = await db
        .update(variableMonitoringRules)
        .set({
          status: outcome.status,
          monitoringId: outcome.monitoringId,
          errorInfo: outcome.errorInfo,
          updatedAt: new Date(),
        })
        // Only the pending row this request created: a concurrent delete wins.
        .where(
          and(
            eq(variableMonitoringRules.id, rule.id),
            eq(variableMonitoringRules.status, 'pending'),
          ),
        )
        .returning(MONITORING_RULE_COLUMNS);
      // After the station answered: the table shows the rule's outcome. Not
      // awaited, and it never throws (its site read is inside its own try).
      void announceMonitoringRulesChange(rule.stationId);

      // The rule row exists whatever the station answered (active or error).
      await auditStationChange(request, id, 'monitoring_changed', {
        after: {
          ruleId: rule.id,
          component: body.component,
          variable: body.variable,
          type: body.type,
          value: String(body.value),
          severity: body.severity,
          status: outcome.status,
          monitoringId: outcome.monitoringId,
          errorInfo: outcome.errorInfo,
        },
        notes: `Monitoring rule ${String(rule.id)} created (${outcome.status})`,
      });

      if (outcome.status === 'active') {
        return reply.status(201).send(stored ?? monitoringRuleReply(rule));
      }
      request.log.warn(
        { ruleId: rule.id, stationId: station.stationId, errorInfo: outcome.errorInfo },
        'SetVariableMonitoring did not create the monitor',
      );
      if (result.timedOut === true) {
        await reply.status(504).send({ error: 'Station did not respond', code: 'STATION_TIMEOUT' });
        return;
      }
      const monitorRefusal = ocppVersionMismatchReason(result);
      if (monitorRefusal != null) {
        await reply.status(400).send({ error: monitorRefusal, code: 'OCPP_VERSION_MISMATCH' });
        return;
      }
      if (result.error != null) {
        await sendCommandFailure(reply, result);
        return;
      }
      await reply.status(502).send({
        error: `Station did not accept the monitor: ${outcome.errorInfo ?? 'unknown'}`,
        code: 'MONITOR_REJECTED',
        details: { stationAnswer: outcome.errorInfo ?? 'Unknown' },
      });
    },
  );

  const monitoringRuleIdParams = z.object({
    id: z.string().describe('Station ID'),
    ruleId: z.coerce
      .number()
      .int()
      .describe(
        'The id of the monitoring rule, as the list of rules returns it. Not its monitoringId, the number the station gave the monitor',
      ),
  });

  app.delete(
    '/stations/:id/monitoring-rules/:ruleId',
    {
      onRequest: [authorize(...ocppCommandRoutePermissions('ClearVariableMonitoring'))],
      schema: {
        tags: ['Stations'],
        summary: 'Clear a variable monitoring rule and send ClearVariableMonitoring',
        description:
          'Marks the rule cleared. An active rule (the station holds its monitor) needs an online station: the CSMS sends ClearVariableMonitoring and marks the rule cleared only when the station answers Accepted or NotFound. A rule the station never confirmed (pending or error) is cleared locally. Clearing a cleared rule does nothing.',
        operationId: 'deleteStationMonitoringRule',
        security: [{ bearerAuth: [] }],
        params: zodSchema(monitoringRuleIdParams),
        response: {
          204: { type: 'null' as const },
          400: errorWith('Station offline', [ERROR_CODES.STATION_OFFLINE]),
          404: errorWith('Station or rule not found', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.RULE_NOT_FOUND,
          ]),
          502: errorWith('Station kept the monitor or the command failed', [
            ERROR_CODES.MONITOR_CLEAR_REJECTED,
            ERROR_CODES.OCPP_COMMAND_FAILED,
          ]),
          504: errorWith('Station did not respond within timeout', [ERROR_CODES.STATION_TIMEOUT]),
        },
      },
    },
    async (request, reply) => {
      const { id, ruleId } = request.params as z.infer<typeof monitoringRuleIdParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [rule] = await db
        .select()
        .from(variableMonitoringRules)
        .where(
          and(
            eq(variableMonitoringRules.id, ruleId),
            eq(variableMonitoringRules.stationId, id),
            eq(variableMonitoringRules.source, 'operator'),
          ),
        );
      if (rule == null) {
        await reply
          .status(404)
          .send({ error: 'Monitoring rule not found', code: 'RULE_NOT_FOUND' });
        return;
      }
      if (rule.status === 'cleared') {
        return reply.status(204).send();
      }

      // The station holds the monitor: clear it there first, so the stored
      // state never says cleared while the station still monitors.
      if (rule.status === 'active' && rule.monitoringId != null) {
        const [station] = await db
          .select({ stationId: chargingStations.stationId, isOnline: chargingStations.isOnline })
          .from(chargingStations)
          .where(eq(chargingStations.id, id));
        if (station == null) {
          await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
          return;
        }
        if (!station.isOnline) {
          await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
          return;
        }
        const result = await sendOcppCommandAndWait(
          station.stationId,
          'ClearVariableMonitoring',
          { id: [rule.monitoringId] },
          '2.1',
        );
        const outcome = monitorClearOutcome(result, rule.monitoringId);
        if (outcome.kind !== 'cleared') {
          request.log.warn(
            { ruleId, monitoringId: rule.monitoringId, stationId: station.stationId, outcome },
            'ClearVariableMonitoring did not clear the monitor',
          );
          if (outcome.kind === 'rejected') {
            await reply.status(502).send({
              error: `Station kept the monitor: ${outcome.errorInfo}`,
              code: 'MONITOR_CLEAR_REJECTED',
              details: { stationAnswer: outcome.errorInfo },
            });
          } else if (outcome.timedOut) {
            await reply
              .status(504)
              .send({ error: 'Station did not respond', code: 'STATION_TIMEOUT' });
          } else {
            await reply.status(502).send({ error: outcome.errorInfo, code: 'OCPP_COMMAND_FAILED' });
          }
          return;
        }
      }

      await db
        .update(variableMonitoringRules)
        .set({ status: 'cleared', updatedAt: new Date() })
        .where(eq(variableMonitoringRules.id, ruleId));
      void announceMonitoringRulesChange(id);

      await auditStationChange(request, id, 'monitoring_changed', {
        before: { status: rule.status },
        after: { status: 'cleared' },
        facts: {
          ruleId: rule.id,
          component: rule.component,
          variable: rule.variable,
          type: rule.type,
          value: rule.value,
          severity: rule.severity,
          monitoringId: rule.monitoringId,
        },
        notes: `Monitoring rule ${String(rule.id)} cleared`,
      });

      return reply.status(204).send();
    },
  );

  // --- Event Alerts ---

  const eventAlertItem = z
    .object({
      id: z.number().describe('Event alert row ID'),
      stationId: z.string().describe('Station ID'),
      stationEventId: z
        .number()
        .nullable()
        .describe('Linked station_events row ID, if alert was raised by an event'),
      ruleId: z.number().nullable().describe('Linked event_alert_rules row ID, if any'),
      component: z.string().nullable().describe('OCPP component name that triggered the alert'),
      variable: z.string().nullable().describe('OCPP variable name that triggered the alert'),
      severity: z.number().nullable().describe('Severity level 0-9'),
      trigger: z
        .string()
        .nullable()
        .describe('Trigger reason (e.g., Alerting, Delta, Periodic, UpperThreshold)'),
      actualValue: z.string().nullable().describe('Reported value at the time of the alert'),
      techInfo: z.string().nullable().describe('Vendor-specific technical info'),
      acknowledgedAt: z.string().nullable().describe('When the alert was acknowledged'),
      acknowledgedBy: z.string().nullable().describe('User ID that acknowledged the alert'),
      createdAt: z.string().describe('Row creation timestamp'),
    })
    .loose();

  const eventAlertsQuery = paginationQuery.extend({
    severity: z.coerce.number().int().min(0).max(9).optional().describe('Filter by max severity'),
    acknowledged: z.enum(['true', 'false']).optional().describe('Filter by acknowledged status'),
  });

  app.get(
    '/stations/:id/event-alerts',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List event alerts for a station',
        operationId: 'listStationEventAlerts',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(eventAlertsQuery),
        response: {
          200: paginatedResponse(eventAlertItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const query = request.query as z.infer<typeof eventAlertsQuery>;

      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.id, id));
      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const conditions = [eq(eventAlerts.stationId, id)];
      const inWindow = inStationLogWindow(eventAlerts.createdAt, await stationLogSince(id, userId));
      if (inWindow != null) conditions.push(inWindow);
      if (query.severity != null) {
        conditions.push(sql`${eventAlerts.severity} <= ${query.severity}`);
      }
      if (query.acknowledged === 'true') {
        conditions.push(isNotNull(eventAlerts.acknowledgedAt));
      } else if (query.acknowledged === 'false') {
        conditions.push(sql`${eventAlerts.acknowledgedAt} IS NULL`);
      }

      const where = and(...conditions);
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const [alerts, countResult] = await Promise.all([
        db
          .select()
          .from(eventAlerts)
          .where(where)
          .orderBy(desc(eventAlerts.createdAt), desc(eventAlerts.id))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(eventAlerts).where(where),
      ]);

      const data = await hideInvisibleUsers(request, alerts, ['acknowledgedBy']);
      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        typeof data extends (infer U)[] ? U : never
      >;
    },
  );

  const alertIdParams = z.object({
    id: ID_PARAMS.stationId.describe('Station ID'),
    alertId: z.coerce.number().int().describe('Alert ID'),
  });

  app.post(
    '/stations/:id/event-alerts/:alertId/acknowledge',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Acknowledge an event alert',
        operationId: 'acknowledgeEventAlert',
        security: [{ bearerAuth: [] }],
        params: zodSchema(alertIdParams),
        response: {
          200: successResponse,
          404: errorWith('Resource not found', [
            ERROR_CODES.ALERT_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, alertId } = request.params as z.infer<typeof alertIdParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [updated] = await db
        .update(eventAlerts)
        .set({
          acknowledgedAt: new Date(),
          acknowledgedBy: userId,
        })
        .where(and(eq(eventAlerts.id, alertId), eq(eventAlerts.stationId, id)))
        .returning({
          id: eventAlerts.id,
          component: eventAlerts.component,
          variable: eventAlerts.variable,
          severity: eventAlerts.severity,
          acknowledgedAt: eventAlerts.acknowledgedAt,
        });

      if (updated == null) {
        await reply.status(404).send({ error: 'Alert not found', code: 'ALERT_NOT_FOUND' });
        return;
      }

      await auditStationChange(request, id, 'alert_acknowledged', {
        after: {
          alertId: updated.id,
          component: updated.component,
          variable: updated.variable,
          severity: updated.severity,
          acknowledgedAt: updated.acknowledgedAt,
        },
        notes: `Event alert ${String(updated.id)} acknowledged`,
      });

      return { success: true as const };
    },
  );

  // Standalone meter values (not linked to a session)
  app.get(
    '/stations/:id/standalone-meter-values',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List standalone meter values for a station',
        operationId: 'listStationMeterValues',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(stationMeterValueQuery),
        response: {
          200: paginatedResponse(stationMeterValueItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const { page, limit, measurand } = request.query as z.infer<typeof stationMeterValueQuery>;
      const offset = (page - 1) * limit;

      const [station] = await db
        .select({ id: chargingStations.id })
        .from(chargingStations)
        .where(eq(chargingStations.id, id))
        .limit(1);

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const conditions = [eq(meterValues.stationId, id), isNull(meterValues.sessionId)];
      const inWindow = inStationLogWindow(meterValues.createdAt, await stationLogSince(id, userId));
      if (inWindow != null) conditions.push(inWindow);
      if (measurand != null) {
        conditions.push(eq(meterValues.measurand, measurand));
      }
      const where = and(...conditions);

      const [data, countRows] = await Promise.all([
        db
          .select({
            id: meterValues.id,
            timestamp: meterValues.timestamp,
            measurand: meterValues.measurand,
            value: meterValues.value,
            unit: meterValues.unit,
            phase: meterValues.phase,
            location: meterValues.location,
            context: meterValues.context,
          })
          .from(meterValues)
          .where(where)
          .orderBy(desc(meterValues.timestamp))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(meterValues)
          .where(where),
      ]);

      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );
}
