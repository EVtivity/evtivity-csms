// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { RESERVATION_CANCEL_REASONS } from '@evtivity/lib/reservation-cancel-cause';
import { EMAIL_ADDRESS_MAX } from '@evtivity/lib/email-address';
import { VEHICLE_YEAR_PATTERN } from '@evtivity/lib/vehicle-year';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq, ne, and, or, ilike, sql, desc, asc } from 'drizzle-orm';
import {
  db,
  client,
  pgErrorCode,
  PG_UNIQUE_VIOLATION,
  PG_FOREIGN_KEY_VIOLATION,
  resolveAccountBilling,
  resolveDriverPricingSource,
  inOperatorStation,
  getDriverDefaults,
} from '@evtivity/database';
import {
  ACCOUNT_INVOICE_RECIPIENTS,
  drivers,
  fleets,
  driverTokens,
  vehicles,
  vehicleEfficiencyLookup,
  chargingSessions,
  chargingStations,
  sites,
  pricingGroupDrivers,
  pricingGroups,
  reservations,
  writeAudit,
  driverAuditLog,
  pricingAssignmentAuditLog,
} from '@evtivity/database';
import { takeCurrentTimezone } from '../lib/saved-timezone.js';
import {
  sessionVehicleColumns,
  sessionVehicleShape,
  withVehicleCapture,
} from '../lib/session-list-columns.js';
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
import { getAuditActor } from '../lib/audit-actor.js';
import {
  INVALID_PHONE_REPLY,
  normalizedPhone,
  phoneToStore,
  readPhoneInput,
} from '../lib/phone-input.js';
import { publishPricingChanged } from '../lib/pricing-events.js';
import { pricingGroupExists } from '../lib/pricing-group-lookup.js';
import { parseZodRequest, zodSchema } from '../lib/zod-schema.js';
import { sessionListSort } from '../lib/sorts/session-list-sort.js';
import { driverReservationListSort } from '../lib/sorts/reservation-list-sort.js';
import { sessionCurrencySql } from '@evtivity/services/company-currency';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import { driverListSort } from '../lib/sorts/driver-list-sort.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { getUserSiteIds, isAllSiteUser, requireAllSiteAccess } from '../lib/site-access.js';
import { reservationsAtSites, sessionsAtSites } from '../lib/session-site-scope.js';
import * as tokenService from '../services/token.service.js';
import { getPortalAccess, inviteDriverToPortal } from '../services/driver-portal-access.service.js';
import {
  getDriverBillingAddress,
  updateDriverBillingAddress,
} from '../services/driver-billing.service.js';
import {
  driverBillingAddressBody,
  driverBillingAddressItem,
} from '../lib/driver-billing-address-schema.js';
import { OCPP_ID_TOKEN_TYPES } from '@evtivity/lib/id-token-types';
import { SESSIONS_AT_ONCE_MAX } from '@evtivity/lib/sessions-at-once';
import type { JwtPayload } from '../plugins/auth.js';
import {
  AppError,
  DISTANCE_UNITS,
  newDriverPreferences,
  UI_LANGUAGES,
  ValidationError,
} from '@evtivity/lib';
import { assertAssignableTemplate } from '@evtivity/services/invoice-template.service';
import {
  paginatedResponse,
  itemResponse,
  successResponse,
  arrayResponse,
  errorWith,
} from '../lib/response-schemas.js';

import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { emailEquals } from '../lib/email-match.js';
import { eraseDriver } from '../services/driver-erasure.service.js';
import { changedFields } from '../lib/audit-diff.js';
import { factorProof } from '../lib/mfa-factor-proof.js';
import { sendSecurityNotice } from '../lib/security-notice.js';
import {
  requireSessionProof,
  SESSION_PROOF_ERROR_CODES,
  sessionProofErrorFields,
} from '../lib/session-proof.js';
import {
  deleteRecoveryCodes,
  deleteWebauthnCredentials,
  mfaFactorCounts,
} from '../services/mfa-factor.service.js';
import { endDriverSessions } from '../services/refresh-token.service.js';
import { writeDriverEmail } from '../services/driver-email.service.js';
import { sendDriverEmailVerification } from '../lib/driver-email-verification.js';
import {
  applyDriverDeactivation,
  reactivateDriverTokens,
} from '../services/driver-status.service.js';
import * as vehicleService from '../services/vehicle.service.js';
import {
  replyVehicleServiceError,
  vehicleAcPhasesBodyFields,
  vehicleAcPhasesItemFields,
  vehicleAppearanceBodyFields,
  vehicleAppearanceItemFields,
  vehicleBatteryBodyFields,
  vehicleBatteryItemFields,
  vehiclePreconditioningBodyFields,
  vehiclePreconditioningItemFields,
  vehicleAutochargeFields,
  vehicleLastSeen,
} from '../lib/vehicle-response.js';
import { avatarItem } from '../lib/avatar-item.js';
import { driverAvatarColumns } from '../services/driver-avatar.service.js';
import { withAvatars } from '../services/account-avatar.js';
import { tokenLabelSchema } from '../lib/token-label.js';
import { refuseDriverBinding } from '../lib/token-driver-binding.js';
import { containsPattern } from '../lib/like-pattern.js';
import { fullNameMatches } from '../lib/person-search.js';
import { cancellationFeeCurrencySql } from '../lib/reservation-columns.js';

// Company-wide configuration: a site-restricted user gets this 404 before any
// read or write (requireAllSiteAccess, features/site-access-control.md).
const ALL_SITES_PRICING_GROUP_NOT_FOUND = {
  error: 'Pricing group not found',
  code: 'PRICING_GROUP_NOT_FOUND',
} as const;
const driverItem = z
  .object({
    id: z.string().describe('Driver identifier'),
    firstName: z.string().max(100).nullable().describe('Driver first name'),
    lastName: z.string().max(100).nullable().describe('Driver last name'),
    email: z.email().max(255).nullable().describe('Driver email address'),
    phone: z.string().max(50).nullable().describe('Driver phone number in E.164 format'),
    language: z
      .string()
      .describe('Preferred language of the portal, notifications and invoices (e.g. en, de)'),
    timezone: z.string().optional().describe('IANA timezone of the driver (e.g. America/New_York)'),
    distanceUnit: z
      .enum(DISTANCE_UNITS)
      .optional()
      .describe('Preferred distance unit of the portal and app (miles or km)'),
    isActive: z.boolean().describe('Whether the driver account is enabled'),
    simulatorOnly: z
      .boolean()
      .optional()
      .describe(
        'A simulator test driver: its RFID cards charge at simulator stations only (set by the seed)',
      ),
    erasedAt: z.coerce
      .date()
      .nullable()
      .optional()
      .describe(
        'When the personal data was erased (POST /v1/drivers/:id/erase), or null. An erased driver is an anonymized stub that cannot change.',
      ),
    createdAt: z.coerce.date().describe('Timestamp when the driver was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the driver was last updated'),
    invoiceTemplateId: z
      .string()
      .nullable()
      .optional()
      .describe("Invoice template of the driver's invoices; null uses the default template"),
    avatar: avatarItem
      .optional()
      .describe('The avatar the driver set in the portal or app. Read-only for operators'),
  })
  .loose();

const portalAccessItem = z
  .object({
    status: z
      .enum(['active', 'invited', 'none'])
      .describe(
        'Driver portal access: active (has a password), invited (open invitation), or none',
      ),
    inviteExpiresAt: z.coerce
      .date()
      .nullable()
      .describe('When the open invitation expires, or null when there is none'),
  })
  .loose();

const fleetRefItem = z
  .object({
    id: z.string().describe('Fleet identifier'),
    name: z.string().max(255).describe('Fleet display name'),
  })
  .loose();

const driverBillingItem = z
  .object({
    mode: z
      .enum(['card', 'account'])
      .describe(
        "How the driver's new sessions are paid: account (billed to billingFleet, no card) or card",
      ),
    billingFleet: fleetRefItem
      .nullable()
      .describe(
        'The fleet new sessions are billed to (the oldest membership in a fleet with account billing that the driver has not opted out of), or null for card',
      ),
    invoicedTo: z
      .enum(ACCOUNT_INVOICE_RECIPIENTS)
      .nullable()
      .describe(
        "Who gets the monthly invoice of the driver's new account sessions: fleet (billingFleet's invoice) or member (the driver's own invoice, via billingFleet); null for card",
      ),
    pricingFleet: fleetRefItem
      .nullable()
      .describe(
        'The fleet whose pricing group prices the driver (the oldest membership in a fleet with a pricing group), or null, also when a driver pricing group overrides it. Can differ from billingFleet.',
      ),
    pricingSource: z
      .enum(['driver', 'fleet'])
      .nullable()
      .describe(
        'What prices the driver at every station: driver (a driver pricing group, which overrides fleet pricing), fleet (pricingFleet), or null (the station, site or default group)',
      ),
    pricingGroup: z
      .object({
        id: z.string().describe('Pricing group identifier'),
        name: z.string().describe('Pricing group name'),
      })
      .loose()
      .nullable()
      .describe('The driver or fleet pricing group, null when pricingSource is null'),
  })
  .loose();

const driverDetailItem = driverItem
  .extend({
    portalAccess: portalAccessItem.describe('Driver portal access state'),
    billing: driverBillingItem.describe('Billing mode, billing fleet and pricing fleet'),
    tokensRevokedWithDriver: z
      .array(
        z.object({
          id: z.string().describe('Token identifier'),
          idToken: z.string().describe('OCPP idToken value'),
          tokenType: z.string().describe('OCPP token type'),
          label: z.string().nullable().describe('Label of the token'),
        }),
      )
      .describe(
        'Tokens the deactivation of the driver turned off, which PATCH with reactivateTokenIds turns on again. Empty without tokens:read.',
      ),
  })
  .loose();

const portalInviteItem = z
  .object({
    expiresAt: z.coerce.date().describe('When the invitation link expires'),
  })
  .loose();

const driverTokenItem = z
  .object({
    id: z.string().describe('Token identifier'),
    driverId: z.string().describe('Owning driver identifier'),
    idToken: z.string().max(255).describe('Token value (e.g. RFID card UID, eMAID)'),
    tokenType: z
      .string()
      .max(20)
      .describe('OCPP IdToken type (e.g. ISO14443, ISO15693, Central, eMAID)'),
    label: z.string().nullable().describe('Free-text label of the token, null if none'),
    isActive: z.boolean().describe('Whether the token is currently usable for authorization'),
    createdAt: z.coerce.date().describe('Timestamp when the token was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the token was last updated'),
  })
  .loose();

const listedDriverTokenItem = driverTokenItem.extend({
  fleetId: z
    .string()
    .nullable()
    .describe('The fleet that owns the RFID card, null for a card of the driver'),
  fleetName: z.string().nullable().describe('Name of that fleet'),
});

const driverPricingGroupItem = z
  .object({
    id: z.string().describe('Pricing group identifier'),
    name: z.string().max(255).describe('Pricing group display name'),
    description: z.string().max(1000).nullable().describe('Pricing group description'),
    isDefault: z.boolean().describe('Whether this is the system default pricing group'),
    tariffCount: z.number().int().min(0).describe('Number of tariffs in this pricing group'),
  })
  .loose();

const driverPricingGroupRecordItem = z
  .object({
    driverId: z.string().describe('Driver identifier'),
    pricingGroupId: z.string().describe('Pricing group identifier'),
  })
  .loose();

const addDriverPricingGroupBody = z.object({
  pricingGroupId: ID_PARAMS.pricingGroupId.describe('Pricing group ID to assign to the driver'),
});

const driverPricingGroupParams = z.object({
  id: ID_PARAMS.driverId.describe('Driver ID'),
  pricingGroupId: ID_PARAMS.pricingGroupId.describe('Pricing group ID'),
});

const mfaResetBody = z.object({
  proof: factorProof
    .optional()
    .describe('Fresh proof of the signed-in account, required from a session'),
});

const driverParams = z.object({
  id: ID_PARAMS.driverId.describe('Driver ID'),
});

const eraseDriverBody = z.object({
  confirm: z
    .string()
    .max(64)
    .describe('The driver id, typed again to confirm the irreversible erasure'),
});

const driverErasureItem = z
  .object({
    erasedAt: z.coerce.date().describe('When the personal data was erased'),
    paymentMethodsRemoved: z.number().int().min(0).describe('Saved payment methods removed'),
    vehiclesRemoved: z.number().int().min(0).describe('Vehicles removed'),
    tokensDeactivated: z.number().int().min(0).describe('Tokens deactivated'),
    tokenLabelsCleared: z.number().int().min(0).describe('Token labels cleared'),
    fleetCardsReleased: z
      .number()
      .int()
      .min(0)
      .describe('Fleet RFID cards the driver held, given back to their fleet'),
    avatarRemoved: z
      .boolean()
      .describe('Whether an avatar was removed (an uploaded image is deleted from storage)'),
    reservationsCancelled: z
      .number()
      .int()
      .min(0)
      .describe('Open reservations cancelled without a fee, so their connectors are free'),
  })
  .loose();

// A site-restricted user gets this before an erasure (requireAllSiteAccess).
const DRIVER_NOT_FOUND_BODY = { error: 'Driver not found', code: 'DRIVER_NOT_FOUND' } as const;

const driverReservationItem = z
  .object({
    id: z.string().describe('Internal reservation row id'),
    reservationId: z.number().describe('OCPP integer reservation id'),
    stationId: z.string().describe('Station UUID'),
    stationOcppId: z.string().describe('Station OCPP id (display label)'),
    siteName: z.string().nullable().describe('Site name'),
    siteTimezone: z
      .string()
      .nullable()
      .optional()
      .describe('IANA time zone of the site; the times of this row are shown in it'),
    status: z.string().describe('Reservation status'),
    startsAt: z.coerce.date().nullable().describe('Reservation start (null = at-creation)'),
    expiresAt: z.coerce.date().describe('Reservation expiry'),
    createdAt: z.coerce.date().describe('Timestamp when the reservation was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the reservation was last updated'),
    cancelledBy: z
      .enum(['driver', 'operator', 'system'])
      .nullable()
      .describe('Actor who cancelled (driver/operator/system)'),
    cancelReason: z
      .enum(RESERVATION_CANCEL_REASONS)
      .nullable()
      .describe('Typed cancel reason enum value'),
    cancelNote: z.string().max(500).nullable().describe('Operator-provided free-text note'),
    cancellationFeeCents: z
      .number()
      .int()
      .min(0)
      .describe('Fee actually charged (cents, tax included, 0 when waived)'),
    cancellationFeeCurrency: z
      .string()
      .length(3)
      .nullable()
      .optional()
      .describe(
        'ISO 4217 currency the cancellation fee was charged in, from its payment record; null when there is none',
      ),
  })
  .loose();

const driverLanguage = z
  .enum(UI_LANGUAGES)
  .describe('Preferred language of the portal, notifications and invoices');

const driverDistanceUnit = z
  .enum(DISTANCE_UNITS)
  .describe('Preferred distance unit of the portal and app (miles or km)');

const createDriverBody = z.object({
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  email: z.email().max(EMAIL_ADDRESS_MAX).optional(),
  phone: z.string().max(50).optional(),
  language: driverLanguage
    .optional()
    .describe('Preferred language. Unset: the system.driverLanguage setting (default en)'),
  timezone: z
    .string()
    .max(50)
    .optional()
    .describe('IANA timezone. Unset: the system.timezone setting (default America/New_York)'),
  distanceUnit: driverDistanceUnit
    .optional()
    .describe('Preferred distance unit. Unset: the system.distanceUnit setting (default miles)'),
});

const updateDriverBody = z.object({
  firstName: z.string().min(1).max(100).optional(),
  lastName: z.string().min(1).max(100).optional(),
  email: z
    .email()
    .max(EMAIL_ADDRESS_MAX)
    .nullable()
    .optional()
    .describe(
      'Email address. Null removes it, refused for a driver with portal access (the email is the sign-in). A change (not only of case) marks the email unverified, revokes the open invitation, password reset and verification links sent to the old address, and emails a verification link to the new address when the driver has portal access.',
    ),
  phone: z
    .string()
    .max(50)
    .nullable()
    .optional()
    .describe(
      'Phone number. Null or an empty string removes it, refused while the driver signs in with SMS codes.',
    ),
  language: driverLanguage.optional(),
  isActive: z
    .boolean()
    .optional()
    .describe(
      'Whether the driver account is active. false also deactivates every active token of the driver, ends the portal sessions and revokes the open emailed links; true reactivates only the tokens in reactivateTokenIds, the others revoked with the driver stay revoked.',
    ),
  reactivateTokenIds: z
    .array(ID_PARAMS.driverTokenId)
    .max(1000)
    .optional()
    .describe(
      'With isActive true: turns on these tokens again. Each must be one of tokensRevokedWithDriver, never one that was revoked by itself. Needs tokens:write.',
    ),
  timezone: z.string().max(50).optional().describe('IANA timezone (e.g. America/New_York)'),
  distanceUnit: driverDistanceUnit.optional(),
  invoiceTemplateId: z
    .string()
    .min(1)
    .max(64)
    .nullable()
    .optional()
    .describe(
      "Invoice template of the driver's invoices; null uses the default template. Needs payments:write, settings.invoiceTemplates:read and access to every site (else 403 INSUFFICIENT_PERMISSIONS); an archived or unknown template answers 404 INVOICE_TEMPLATE_NOT_FOUND",
    ),
});

const createTokenBody = z.object({
  idToken: z.string().min(1).max(255).describe('Token identifier (e.g. RFID card UID)'),
  tokenType: z
    .enum(OCPP_ID_TOKEN_TYPES)
    .describe('OCPP IdToken type (one of the OCPP 2.1 IdTokenEnumType values)'),
  label: tokenLabelSchema(
    'Free-text label, e.g. "Pool RFID card, fleet 3", shown to the driver in the portal',
  )
    .nullable()
    .optional(),
  concurrentSessionLimit: z
    .number()
    .int()
    .min(1)
    .max(SESSIONS_AT_ONCE_MAX)
    .nullable()
    .optional()
    .describe(
      'Sessions at once: most charging sessions the card may run at the same time (1 to 100). Null or left out uses the company setting rfid.sessionsAtOncePerCard. A prepaid card always runs one',
    ),
});

const driverSessionItem = z
  .object({
    id: z.string().describe('Charging session identifier'),
    stationId: z.string().describe('Station identifier where the session occurred'),
    stationName: z.string().max(255).nullable().describe('Station OCPP id (display label)'),
    siteName: z.string().max(255).nullable().describe('Site name where the station is located'),
    siteTimezone: z
      .string()
      .nullable()
      .optional()
      .describe('IANA time zone of the site; the times of this row are shown in it'),
    ...sessionChargingPointShape,
    ...sessionListStateShape,
    ...sessionVehicleShape,
    driverId: z.string().nullable().describe('Driver identifier, null for guest sessions'),
    driverName: z.string().max(255).nullable().describe('Driver full name'),
    transactionId: z.string().nullable().describe('OCPP transaction identifier'),
    status: z
      .string()
      .max(50)
      .describe('Session status (active, completed, failed, faulted, etc.)'),
    startedAt: z.coerce.date().describe('Timestamp when the session started'),
    endedAt: z.coerce
      .date()
      .nullable()
      .describe('Timestamp when the session ended, null if active'),
    energyDeliveredWh: z.coerce
      .number()
      .min(0)
      .nullable()
      .describe('Total energy delivered in watt-hours'),
    currentCostCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe('Running cost in cents during active session'),
    finalCostCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe('Final billed cost in cents after session completes'),
    currency: z.string().length(3).describe('ISO 4217 currency the session is billed in'),
  })
  .loose();

const vehicleItem = z
  .object({
    id: z.string().describe('Vehicle identifier'),
    driverId: z.string().describe('Owning driver identifier'),
    make: z.string().max(100).nullable().describe('Vehicle make (e.g. Tesla, BMW)'),
    model: z.string().max(100).nullable().describe('Vehicle model (e.g. Model 3, i4)'),
    year: z.string().regex(VEHICLE_YEAR_PATTERN).nullable().describe('Model year (4-digit)'),
    licensePlate: z.string().max(20).nullable().describe('Vehicle license plate'),
    ...vehicleAppearanceItemFields,
    ...vehicleBatteryItemFields,
    ...vehicleAcPhasesItemFields,
    ...vehiclePreconditioningItemFields,
    ...vehicleAutochargeFields,
    autochargeBlockedAt: z.coerce
      .date()
      .nullable()
      .describe(
        'When an operator blocked the vehicle: its ids are refused at every start and the driver cannot turn Autocharge on',
      ),
    createdAt: z.coerce.date().describe('Timestamp when the vehicle was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the vehicle was last updated'),
  })
  .loose();

const vehicleUsageItem = z
  .object({
    plannedDepartures: z
      .number()
      .int()
      .nullable()
      .describe('Scheduled departures a delete removes; null without fleets:read'),
    schedules: z
      .number()
      .int()
      .nullable()
      .describe('Weekly departure schedules a delete removes; null without fleets:read'),
    sessions: z
      .number()
      .int()
      .nullable()
      .describe('Sessions that stay after a delete, with its name; null without sessions:read'),
    usedAtOtherSites: z
      .boolean()
      .describe(
        "The vehicle also has departures, schedules or sessions outside the caller's sites, of the kinds the caller may read",
      ),
  })
  .loose();

const vehicleIdFields = {
  vin: z
    .string()
    .max(17)
    .nullable()
    .optional()
    .describe('VIN (17 characters, no I, O or Q; stored uppercase). Null or empty removes it.'),
  evccid: z
    .string()
    .max(255)
    .nullable()
    .optional()
    .describe(
      'EVCCID or MAC address of the EV charging controller (any case and separators; stored normalized). Null or empty removes it.',
    ),
  autochargeEnabled: z
    .boolean()
    .optional()
    .describe('Autocharge (charge by plugging in); needs a VIN or an EVCCID'),
};

const createVehicleBody = z.object({
  make: z.string().min(1).max(100).describe('Vehicle make (e.g. Tesla, BMW)'),
  model: z.string().min(1).max(100).describe('Vehicle model (e.g. Model 3, i4)'),
  year: z.string().regex(VEHICLE_YEAR_PATTERN).optional().describe('Model year (4-digit)'),
  licensePlate: z.string().max(20).optional().describe('License plate number'),
  ...vehicleAppearanceBodyFields,
  ...vehicleBatteryBodyFields,
  ...vehicleAcPhasesBodyFields,
  ...vehiclePreconditioningBodyFields,
  ...vehicleIdFields,
});

const updateVehicleBody = z.object({
  make: z.string().min(1).max(100).optional(),
  model: z.string().min(1).max(100).optional(),
  year: z
    .string()
    .regex(VEHICLE_YEAR_PATTERN)
    .nullable()
    .optional()
    .describe('Model year (4-digit). Null removes it.'),
  licensePlate: z
    .string()
    .max(20)
    .nullable()
    .optional()
    .describe('License plate. Null removes it.'),
  ...vehicleAppearanceBodyFields,
  ...vehicleBatteryBodyFields,
  ...vehicleAcPhasesBodyFields,
  ...vehiclePreconditioningBodyFields,
  ...vehicleIdFields,
});

const vehicleParams = z.object({
  id: ID_PARAMS.driverId.describe('Driver ID'),
  vehicleId: ID_PARAMS.vehicleId.describe('Vehicle ID'),
});

const sessionsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  ...sessionListSort.query,
});

const driverReservationsQuery = paginationQuery.extend({
  ...driverReservationListSort.query,
});

const driverListQuery = paginationQuery.extend({
  status: z.enum(['active', 'inactive']).optional().describe('Filter by driver status'),
  simulatorOnly: z
    .boolean()
    .optional()
    .describe('true lists only simulator test drivers, false leaves them out'),
  ...driverListSort.query,
});

// Safe column projection used by every operator-facing read of `drivers`.
// Excludes `passwordHash` and `totpSecretEnc` so neither leaves the database
// in an API response (the response Zod schema uses .loose() so an
// unfiltered select() would expose both fields to anyone with drivers:read).
const driverSafeSelect = {
  id: drivers.id,
  firstName: drivers.firstName,
  lastName: drivers.lastName,
  email: drivers.email,
  phone: drivers.phone,
  registrationSource: drivers.registrationSource,
  language: drivers.language,
  timezone: drivers.timezone,
  themePreference: drivers.themePreference,
  distanceUnit: drivers.distanceUnit,
  mfaEnabled: drivers.mfaEnabled,
  mfaMethod: drivers.mfaMethod,
  isActive: drivers.isActive,
  emailVerified: drivers.emailVerified,
  lastNotificationReadAt: drivers.lastNotificationReadAt,
  erasedAt: drivers.erasedAt,
  simulatorOnly: drivers.simulatorOnly,
  invoiceTemplateId: drivers.invoiceTemplateId,
  createdAt: drivers.createdAt,
  updatedAt: drivers.updatedAt,
} as const;

/** The driver fields an audit row records: no password, MFA secret or timestamps. */
const DRIVER_AUDIT_KEYS = [
  'firstName',
  'lastName',
  'email',
  'phone',
  'language',
  'timezone',
  'distanceUnit',
  'isActive',
  'emailVerified',
  'invoiceTemplateId',
] as const;

function pickPublic(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(DRIVER_AUDIT_KEYS.map((key) => [key, row[key] ?? null]));
}

export function driverRoutes(app: FastifyInstance): void {
  app.get(
    '/drivers',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'List all drivers with pagination',
        operationId: 'listDrivers',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(driverListQuery),
        response: { 200: paginatedResponse(driverItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof driverListQuery>;
      const { page, limit, search, status, simulatorOnly } = query;
      const offset = (page - 1) * limit;

      const conditions = [];
      if (search) {
        const pattern = containsPattern(search);
        conditions.push(
          or(
            ilike(drivers.id, pattern),
            ilike(drivers.firstName, pattern),
            ilike(drivers.lastName, pattern),
            fullNameMatches(drivers.firstName, drivers.lastName, pattern),
            ilike(drivers.email, pattern),
            ilike(drivers.phone, pattern),
          ),
        );
      }
      if (status != null) {
        conditions.push(eq(drivers.isActive, status === 'active'));
      }
      if (simulatorOnly != null) {
        conditions.push(eq(drivers.simulatorOnly, simulatorOnly));
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [data, countRows] = await Promise.all([
        db
          .select({ ...driverSafeSelect, ...driverAvatarColumns })
          .from(drivers)
          .where(where)
          // Stable ordering so pagination doesn't shuffle rows between pages.
          .orderBy(...driverListSort.orderBy(query))
          .limit(limit)
          .offset(offset)
          .then((rows) => withAvatars(rows)),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(drivers)
          .where(where),
      ]);

      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  app.get(
    '/drivers/:id',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'Get a driver by ID',
        operationId: 'getDriver',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        response: {
          200: itemResponse(driverDetailItem),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      const [row] = await db
        .select({ ...driverSafeSelect, ...driverAvatarColumns })
        .from(drivers)
        .where(eq(drivers.id, id));
      if (row == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }
      const [driver] = await withAvatars([row]);
      if (driver == null) return;
      const [portalAccess, billingFleet, pricing, revokedWithDriver, factors] = await Promise.all([
        getPortalAccess(driver.id),
        resolveAccountBilling(client, driver.id),
        resolveDriverPricingSource(client, driver.id),
        requestHasPermission(request, 'tokens:read').then((allowed) =>
          allowed ? tokenService.tokensRevokedWithDriver(driver.id) : [],
        ),
        mfaFactorCounts({ driverId: driver.id }),
      ]);
      return {
        ...driver,
        passkeyCount: factors.passkeyCount,
        portalAccess,
        tokensRevokedWithDriver: revokedWithDriver,
        billing: {
          mode: billingFleet != null ? 'account' : 'card',
          billingFleet:
            billingFleet != null
              ? { id: billingFleet.fleetId, name: billingFleet.fleetName }
              : null,
          invoicedTo: billingFleet?.recipient ?? null,
          pricingFleet:
            pricing?.source === 'fleet' ? { id: pricing.fleetId, name: pricing.fleetName } : null,
          pricingSource: pricing?.source ?? null,
          pricingGroup:
            pricing != null ? { id: pricing.pricingGroupId, name: pricing.pricingGroupName } : null,
        },
      };
    },
  );

  app.post(
    '/drivers/:id/portal-invite',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Invite a driver to the driver portal',
        description:
          'Emails the driver a single-use link to set a password on their existing record, so they keep their sessions, tokens, payment methods, and invoices. The link expires after 7 days. Sending again replaces the earlier link. Only for active drivers with an email address and no portal password yet.',
        operationId: 'inviteDriverToPortal',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        response: {
          200: itemResponse(portalInviteItem),
          400: errorWith('Driver has no email address', [ERROR_CODES.DRIVER_EMAIL_REQUIRED]),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
          409: errorWith('Driver is inactive or already has portal access', [
            ERROR_CODES.DRIVER_INACTIVE,
            ERROR_CODES.PORTAL_ALREADY_ACTIVE,
          ]),
        },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      return inviteDriverToPortal(id, { actor: getAuditActor(request), log: request.log });
    },
  );

  app.post(
    '/drivers/:id/mfa/reset',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Turn off the MFA of a driver',
        description:
          'Clears the MFA method, TOTP secret, recovery codes and passkeys of the driver, ends every session of the driver and writes an mfa_reset audit row. For a driver who lost the second factor, or whose method was switched off and who has no recovery code. Optional JSON body `{ proof }`: from a signed-in session `proof` is required, a fresh proof of the account (a factor it holds, else its password; 400 VALIDATION_ERROR with proofKinds without it); an API key sends none. Never available to the AI assistant or MCP.',
        operationId: 'resetDriverMfa',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        response: {
          200: successResponse,
          400: errorWith(
            'A missing or wrong proof',
            SESSION_PROOF_ERROR_CODES,
            sessionProofErrorFields,
          ),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      // Optional JSON body { proof }: an API key sends none (parsed here, not by the schema).
      const { proof } = parseZodRequest(mfaResetBody, request.body ?? {});
      const [before] = await db
        .select({ mfaEnabled: drivers.mfaEnabled, mfaMethod: drivers.mfaMethod })
        .from(drivers)
        .where(eq(drivers.id, id));
      if (before == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }
      // A stolen operator session must not strip the second factor of a driver.
      if (!(await requireSessionProof(request, reply, proof))) return;
      const { passkeyCount } = await mfaFactorCounts({ driverId: id });
      await db.transaction(async (tx) => {
        await tx
          .update(drivers)
          .set({
            mfaEnabled: false,
            mfaMethod: null,
            totpSecretEnc: null,
            totpLastStep: null,
            mfaFailedCount: 0,
            mfaLockedUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(drivers.id, id));
        await deleteRecoveryCodes({ driverId: id }, tx);
        await deleteWebauthnCredentials({ driverId: id }, tx);
      });
      await endDriverSessions(id);
      if (before.mfaEnabled || passkeyCount > 0) {
        sendSecurityNotice(
          { driverId: id },
          'security.FactorRemoved',
          { mfaTurnedOff: true, byAdmin: true },
          request.log,
          { textAccountPhone: before.mfaEnabled && before.mfaMethod === 'sms' },
        );
      }
      await writeAudit(
        { table: driverAuditLog, idColumn: 'driver_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'mfa_reset',
          ...getAuditActor(request),
          before,
          after: { mfaEnabled: false, mfaMethod: null },
        },
        db,
        request.log,
      );
      return { success: true };
    },
  );

  app.get(
    '/drivers/:id/billing-address',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'Get the driver billing address',
        description:
          'The bill-to block of the invoices a fleet addresses to each member. A null name prints the first and last name.',
        operationId: 'getDriverBillingAddress',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        response: {
          200: itemResponse(driverBillingAddressItem),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      return getDriverBillingAddress(id);
    },
  );

  app.patch(
    '/drivers/:id/billing-address',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Update the driver billing address',
        description:
          'Sets the bill-to block of the invoices a fleet addresses to each member. Fields left out keep their value; null or a blank string clears a field. A change is audited (billing_address_updated with the changed fields); a request that changes nothing is not. The driver can edit the same address in the portal.',
        operationId: 'updateDriverBillingAddress',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        body: zodSchema(driverBillingAddressBody),
        response: {
          200: itemResponse(driverBillingAddressItem),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
          409: errorWith('Driver erased', [ERROR_CODES.DRIVER_ERASED]),
        },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      const body = request.body as z.infer<typeof driverBillingAddressBody>;
      return updateDriverBillingAddress(id, body, {
        actor: getAuditActor(request),
        log: request.log,
      });
    },
  );

  app.get(
    '/drivers/defaults',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'Get the preferences new drivers start with',
        description:
          'The timezone (system.timezone), distance unit (system.distanceUnit) and language (system.driverLanguage) a driver created without them gets. An unset or invalid setting answers America/New_York, miles and en.',
        operationId: 'getDriverDefaults',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(
            z
              .object({
                timezone: z.string().describe('IANA timezone of new drivers'),
                distanceUnit: z.enum(DISTANCE_UNITS).describe('Distance unit of new drivers'),
                language: z.enum(UI_LANGUAGES).describe('Language of new drivers'),
              })
              .loose(),
          ),
        },
      },
    },
    async () => getDriverDefaults(),
  );

  app.post(
    '/drivers',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Create a new driver',
        operationId: 'createDriver',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createDriverBody),
        response: {
          201: itemResponse(driverItem),
          400: errorWith('Invalid phone number', [ERROR_CODES.VALIDATION_ERROR]),
          409: errorWith('Duplicate email', [ERROR_CODES.DUPLICATE_EMAIL]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof createDriverBody>;

      if (!takeCurrentTimezone(body)) {
        await reply.status(400).send({ error: 'Invalid IANA timezone', code: 'VALIDATION_ERROR' });
        return;
      }

      // Stored, compared and texted in E.164 only.
      const createPhoneIn = readPhoneInput(body.phone);
      if (createPhoneIn.kind === 'invalid') {
        await reply.status(400).send(INVALID_PHONE_REPLY);
        return;
      }
      const createPhone = phoneToStore(createPhoneIn);
      if (createPhone !== undefined) body.phone = createPhone ?? undefined;

      if (body.email !== undefined) {
        body.email = body.email.toLowerCase();
        const [existing] = await db
          .select({ id: drivers.id })
          .from(drivers)
          .where(emailEquals(drivers.email, body.email));
        if (existing != null) {
          await reply.status(409).send({ error: 'Email already in use', code: 'DUPLICATE_EMAIL' });
          return;
        }
      }

      let driver;
      try {
        // Preferences the request leaves out take the company defaults
        // (Settings > Company).
        const preferences = newDriverPreferences(body, await getDriverDefaults());
        [driver] = await db
          .insert(drivers)
          .values({ ...body, ...preferences, emailSetByOperator: body.email != null })
          .returning(driverSafeSelect);
      } catch (err) {
        // The pre-check above is non-transactional, so two concurrent POSTs with the
        // same lowercased email can both pass it and race here. The partial unique
        // index uq_drivers_email_lower (migration 0052) raises 23505 on the loser.
        if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
          await reply.status(409).send({ error: 'Email already in use', code: 'DUPLICATE_EMAIL' });
          return;
        }
        throw err;
      }
      if (driver != null) {
        const actor = getAuditActor(request);
        await writeAudit(
          { table: driverAuditLog, idColumn: 'driver_id' },
          {
            entityId: driver.id,
            entityIdSnapshot: driver.id,
            action: 'created',
            ...actor,
            after: driver,
          },
          db,
          request.log,
        );
      }
      await reply.status(201).send(driver);
    },
  );

  app.patch(
    '/drivers/:id',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Update a driver by ID',
        operationId: 'updateDriver',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        body: zodSchema(updateDriverBody),
        response: {
          200: itemResponse(driverItem),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          403: errorWith(
            'Choosing an invoice template or reactivating tokens needs more permissions',
            [ERROR_CODES.INSUFFICIENT_PERMISSIONS],
          ),
          404: errorWith('Driver or invoice template not found', [
            ERROR_CODES.DRIVER_NOT_FOUND,
            ERROR_CODES.INVOICE_TEMPLATE_NOT_FOUND,
          ]),
          409: errorWith('Email already in use or driver erased', [
            ERROR_CODES.DUPLICATE_EMAIL,
            ERROR_CODES.DRIVER_ERASED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      const body = request.body as z.infer<typeof updateDriverBody>;

      if (!takeCurrentTimezone(body)) {
        await reply.status(400).send({ error: 'Invalid IANA timezone', code: 'VALIDATION_ERROR' });
        return;
      }
      const reactivateTokenIds = body.reactivateTokenIds ?? [];
      if (reactivateTokenIds.length > 0) {
        if (body.isActive !== true) {
          throw new ValidationError('reactivateTokenIds needs isActive true', {
            field: 'reactivateTokenIds',
          });
        }
        if (!(await requestHasPermission(request, 'tokens:write'))) {
          await reply.status(403).send({
            error: 'Reactivating the tokens of the driver needs tokens:write',
            code: 'INSUFFICIENT_PERMISSIONS',
          });
          return;
        }
        const offered = new Set((await tokenService.tokensRevokedWithDriver(id)).map((r) => r.id));
        if (reactivateTokenIds.some((tokenId) => !offered.has(tokenId))) {
          throw new ValidationError(
            'reactivateTokenIds holds a token that was not revoked with this driver',
            { field: 'reactivateTokenIds' },
          );
        }
      }
      if (body.invoiceTemplateId !== undefined) {
        // Templates print on every site's invoices: only an all-site user picks one.
        const { userId } = request.user as { userId: string };
        const allowed =
          (await requestHasPermission(request, 'payments:write')) &&
          (await requestHasPermission(request, 'settings.invoiceTemplates:read')) &&
          (await isAllSiteUser(userId));
        if (!allowed) {
          await reply.status(403).send({
            error:
              'Choosing an invoice template needs payments:write and settings.invoiceTemplates:read',
            code: 'INSUFFICIENT_PERMISSIONS',
          });
          return;
        }
        if (body.invoiceTemplateId != null) {
          try {
            await assertAssignableTemplate(body.invoiceTemplateId);
          } catch (err) {
            if (err instanceof AppError && err.code === 'INVOICE_TEMPLATE_NOT_FOUND') {
              await reply
                .status(404)
                .send({ error: 'Invoice template not found', code: 'INVOICE_TEMPLATE_NOT_FOUND' });
              return;
            }
            throw err;
          }
        }
      }

      // The full row: the password and MFA columns decide the email and phone
      // guards below. The audit row holds changed public fields only.
      const [before] = await db.select().from(drivers).where(eq(drivers.id, id));
      if (before == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }
      if (before.erasedAt != null) {
        await reply.status(409).send({ error: 'The driver was erased', code: 'DRIVER_ERASED' });
        return;
      }

      const email =
        body.email === undefined
          ? undefined
          : body.email === null
            ? null
            : body.email.toLowerCase();
      const phoneIn = readPhoneInput(body.phone);
      if (phoneIn.kind === 'invalid') {
        await reply.status(400).send(INVALID_PHONE_REPLY);
        return;
      }
      const phone = phoneToStore(phoneIn);

      if (email === null && before.passwordHash != null) {
        await reply.status(400).send({
          error: 'A driver with portal access needs an email address to sign in',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      if (phone === null && before.mfaEnabled && before.mfaMethod === 'sms') {
        await reply.status(400).send({
          error: 'The driver signs in with SMS codes: the phone number cannot be removed',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      if (email != null) {
        const [collision] = await db
          .select({ id: drivers.id })
          .from(drivers)
          .where(and(emailEquals(drivers.email, email), ne(drivers.id, id)));
        if (collision != null) {
          await reply.status(409).send({ error: 'Email already in use', code: 'DUPLICATE_EMAIL' });
          return;
        }
      }

      const fields: Record<string, unknown> = { updatedAt: new Date() };
      if (body.firstName !== undefined) fields['firstName'] = body.firstName;
      if (body.lastName !== undefined) fields['lastName'] = body.lastName;
      // A new address is unverified until the driver opens the link sent to
      // it. A case-only change is the same address and stays verified.
      const emailChanged =
        email !== undefined && (email ?? '') !== (before.email ?? '').toLowerCase();
      if (phone !== undefined) fields['phone'] = phone;
      if (body.language !== undefined) fields['language'] = body.language;
      if (body.isActive !== undefined) fields['isActive'] = body.isActive;
      if (body.timezone !== undefined) fields['timezone'] = body.timezone;
      if (body.distanceUnit !== undefined) fields['distanceUnit'] = body.distanceUnit;
      if (body.invoiceTemplateId !== undefined)
        fields['invoiceTemplateId'] = body.invoiceTemplateId;

      let updated;
      let previousEmail = before.email;
      try {
        [updated] = await db.transaction(async (tx) => {
          // Checked again under a share lock: an archive of the template waits for this update.
          if (typeof body.invoiceTemplateId === 'string') {
            await assertAssignableTemplate(body.invoiceTemplateId, tx);
          }
          if (email !== undefined && email !== before.email) {
            // The operator typed a new address: no reset link goes there until verified.
            const written = await writeDriverEmail(tx, id, {
              email,
              verified: emailChanged ? false : before.emailVerified,
              setByOperator: emailChanged ? email != null : before.emailSetByOperator,
            });
            if (written == null) {
              throw new AppError('The driver was erased', 409, 'DRIVER_ERASED');
            }
            previousEmail = written.emailBefore;
          }
          return tx
            .update(drivers)
            .set(fields)
            .where(eq(drivers.id, id))
            .returning(driverSafeSelect);
        });
      } catch (err) {
        // The collision pre-check is non-transactional, so a concurrent
        // INSERT/UPDATE with the same lowercased email can happen between the
        // check and this UPDATE (uq_drivers_email_lower).
        if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
          await reply.status(409).send({ error: 'Email already in use', code: 'DUPLICATE_EMAIL' });
          return;
        }
        if (err instanceof AppError && err.code === 'INVOICE_TEMPLATE_NOT_FOUND') {
          await reply
            .status(404)
            .send({ error: 'Invoice template not found', code: 'INVOICE_TEMPLATE_NOT_FOUND' });
          return;
        }
        throw err;
      }

      if (updated == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }

      const ctx = { actor: getAuditActor(request), log: request.log };

      if (emailChanged) {
        // A driver with portal access gets a verification link at the new
        // address; one without gets it with the portal invitation.
        if (email != null && before.passwordHash != null) {
          await sendDriverEmailVerification(
            {
              id,
              firstName: updated.firstName,
              lastName: updated.lastName,
              email,
              language: updated.language,
            },
            request.log,
          );
        }
      }

      // An operator changed the address or number the driver's links and codes go to:
      // tell the driver at the previous one.
      if (emailChanged && previousEmail != null && previousEmail !== '') {
        sendSecurityNotice({ driverId: id }, 'security.EmailChanged', {}, request.log, {
          email: previousEmail,
        });
      }
      if (phone !== undefined && normalizedPhone(before.phone) !== normalizedPhone(phone)) {
        sendSecurityNotice(
          { driverId: id },
          'security.PhoneChanged',
          { byAdmin: true, phoneRemoved: phone == null },
          request.log,
          { phone: before.phone },
        );
      }

      // Before the token steps: the stored change is in the history even when one of them fails.
      const diff = changedFields(pickPublic(before), pickPublic(updated));
      if (Object.keys(diff.after).length > 0) {
        let action = 'updated';
        if (body.isActive !== undefined && body.isActive !== before.isActive) {
          action = body.isActive ? 'activated' : 'deactivated';
        }
        await writeAudit(
          { table: driverAuditLog, idColumn: 'driver_id' },
          {
            entityId: updated.id,
            entityIdSnapshot: updated.id,
            action,
            ...ctx.actor,
            before: diff.before,
            after: diff.after,
          },
          db,
          request.log,
        );
      }

      // Runs on every isActive: false, also for a driver already inactive, so
      // a retry after a failed token step completes it. The same for true.
      if (body.isActive === false) await applyDriverDeactivation(id, ctx);
      if (body.isActive === true) await reactivateDriverTokens(id, reactivateTokenIds, ctx);

      return updated;
    },
  );

  app.get(
    '/drivers/:id/tokens',
    {
      onRequest: [authorize('tokens:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'List tokens for a driver',
        operationId: 'listDriverTokens',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        response: { 200: arrayResponse(listedDriverTokenItem) },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      const rows = await db
        .select({ token: driverTokens, fleetName: fleets.name })
        .from(driverTokens)
        .leftJoin(fleets, eq(driverTokens.fleetId, fleets.id))
        .where(eq(driverTokens.driverId, id))
        .orderBy(desc(driverTokens.createdAt), desc(driverTokens.id));
      return rows.map(({ token, fleetName }) => ({ ...token, fleetName }));
    },
  );

  app.post(
    '/drivers/:id/tokens',
    {
      onRequest: [authorize('tokens:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Create a token for a driver',
        description:
          'Adds an active token to the driver. Refused with 409 DRIVER_INACTIVE for an inactive driver, whose tokens must stay off.',
        operationId: 'createDriverToken',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        body: zodSchema(createTokenBody),
        response: {
          201: itemResponse(driverTokenItem),
          403: errorWith(
            'A fleet RFID card of the driver re-added by a caller without fleetCards:write or all-site access',
            [ERROR_CODES.FORBIDDEN, ERROR_CODES.INSUFFICIENT_PERMISSIONS],
          ),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
          409: errorWith(
            "Duplicate token, inactive driver, a Plug and Charge contract token, or another driver's vehicle id",
            [
              ERROR_CODES.TOKEN_DUPLICATE,
              ERROR_CODES.DRIVER_INACTIVE,
              ERROR_CODES.PNC_CONTRACT_TOKEN_LOCKED,
              ERROR_CODES.VEHICLE_ID_IN_USE,
            ],
          ),
        },
      },
    },
    async (request, reply) => {
      // Linking a card to a driver needs drivers:write, as on every token route.
      if (await refuseDriverBinding(request, reply, true)) return;
      const { id } = request.params as z.infer<typeof driverParams>;
      const body = request.body as z.infer<typeof createTokenBody>;
      try {
        const token = await tokenService.createToken(
          {
            driverId: id,
            idToken: body.idToken,
            tokenType: body.tokenType,
            label: body.label,
            ...(body.concurrentSessionLimit !== undefined
              ? { concurrentSessionLimit: body.concurrentSessionLimit }
              : {}),
          },
          tokenService.tokenActorOf(getAuditActor(request)),
          // A re-added fleet card of the driver needs the fleet card permission.
          { fleetCardsWrite: await requestHasPermission(request, 'fleetCards:write') },
        );
        await reply.status(201).send(token);
      } catch (err) {
        if (err instanceof tokenService.TokenDriverNotFoundError) {
          await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
          return;
        }
        if (err instanceof tokenService.FleetCardPermissionError) {
          await reply.status(403).send({
            error: 'Changing fleet RFID cards needs the fleetCards:write permission',
            code: 'INSUFFICIENT_PERMISSIONS',
          });
          return;
        }
        if (err instanceof tokenService.FleetCardSiteScopeError) {
          await reply.status(403).send({
            error: 'Only an operator with access to every site changes a fleet RFID card',
            code: 'FORBIDDEN',
          });
          return;
        }
        if (err instanceof tokenService.PncContractTokenError) {
          await reply.status(409).send({
            error: 'This token is the eMAID of a Plug and Charge contract',
            code: 'PNC_CONTRACT_TOKEN_LOCKED',
          });
          return;
        }
        if (err instanceof tokenService.TokenDriverInactiveError) {
          await reply.status(409).send({ error: 'Driver is inactive', code: 'DRIVER_INACTIVE' });
          return;
        }
        if (err instanceof tokenService.VehicleIdTokenInUseError) {
          await reply.status(409).send({
            error: "Another driver's vehicle uses this id",
            code: 'VEHICLE_ID_IN_USE',
          });
          return;
        }
        if (err instanceof tokenService.DuplicateTokenError) {
          await reply
            .status(409)
            .send({ error: 'Token already registered', code: 'TOKEN_DUPLICATE' });
          return;
        }
        throw err;
      }
    },
  );

  // --- Vehicles ---

  app.get(
    '/drivers/:id/vehicles',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'List vehicles for a driver',
        operationId: 'listDriverVehicles',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        response: { 200: arrayResponse(vehicleItem) },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      const rows = await db
        .select()
        .from(vehicles)
        .where(eq(vehicles.driverId, id))
        .orderBy(desc(vehicles.createdAt), desc(vehicles.id));
      const { userId } = request.user as JwtPayload;
      const lastSeen = await vehicleLastSeen(
        rows.map((r) => r.id),
        await getUserSiteIds(userId),
      );
      return rows.map((r) => ({ ...r, lastSeen: lastSeen.get(r.id) ?? null }));
    },
  );

  app.get(
    '/drivers/:id/vehicles/:vehicleId',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'Get a single vehicle for a driver',
        operationId: 'getDriverVehicle',
        security: [{ bearerAuth: [] }],
        params: zodSchema(vehicleParams),
        response: {
          200: itemResponse(vehicleItem),
          404: errorWith('Vehicle not found', [ERROR_CODES.VEHICLE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, vehicleId } = request.params as z.infer<typeof vehicleParams>;
      const [vehicle] = await db
        .select()
        .from(vehicles)
        .where(and(eq(vehicles.id, vehicleId), eq(vehicles.driverId, id)));
      if (vehicle == null) {
        await reply.status(404).send({ error: 'Vehicle not found', code: 'VEHICLE_NOT_FOUND' });
        return;
      }
      const { userId } = request.user as JwtPayload;
      const lastSeen = await vehicleLastSeen([vehicle.id], await getUserSiteIds(userId));
      return { ...vehicle, lastSeen: lastSeen.get(vehicle.id) ?? null };
    },
  );

  app.get(
    '/drivers/:id/vehicles/:vehicleId/usage',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'What deleting a vehicle takes along',
        description:
          "Counted at the caller's sites. Read before a delete: the planned departures and weekly schedules go with the vehicle, its sessions stay with its name.",
        operationId: 'getDriverVehicleUsage',
        security: [{ bearerAuth: [] }],
        params: zodSchema(vehicleParams),
        response: {
          200: itemResponse(vehicleUsageItem),
          404: errorWith('Vehicle not found', [ERROR_CODES.VEHICLE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, vehicleId } = request.params as z.infer<typeof vehicleParams>;
      const [vehicle] = await db
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(and(eq(vehicles.id, vehicleId), eq(vehicles.driverId, id)));
      if (vehicle == null) {
        await reply.status(404).send({ error: 'Vehicle not found', code: 'VEHICLE_NOT_FOUND' });
        return;
      }
      const { userId } = request.user as JwtPayload;
      return vehicleService.vehicleUsage(vehicle.id, {
        siteIds: await getUserSiteIds(userId),
        departures: await requestHasPermission(request, 'fleets:read'),
        sessions: await requestHasPermission(request, 'sessions:read'),
      });
    },
  );

  app.post(
    '/drivers/:id/vehicles',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Create a vehicle for a driver',
        operationId: 'createDriverVehicle',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        body: zodSchema(createVehicleBody),
        response: {
          201: itemResponse(vehicleItem),
          400: errorWith('Validation error', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.VEHICLE_ID_REQUIRED,
          ]),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
          409: errorWith('Driver erased or vehicle id in use', [
            ERROR_CODES.DRIVER_ERASED,
            ERROR_CODES.VEHICLE_ID_IN_USE,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      const body = request.body as z.infer<typeof createVehicleBody>;
      const [driverRow] = await db
        .select({ id: drivers.id, erasedAt: drivers.erasedAt })
        .from(drivers)
        .where(eq(drivers.id, id));
      if (driverRow == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }
      if (driverRow.erasedAt != null) {
        await reply.status(409).send({ error: 'The driver was erased', code: 'DRIVER_ERASED' });
        return;
      }
      try {
        const vehicle = await vehicleService.createVehicle(
          id,
          body,
          getAuditActor(request),
          request.log,
        );
        await reply.status(201).send({ ...vehicle, lastSeen: null });
      } catch (err) {
        if (await replyVehicleServiceError(reply, err)) return;
        throw err;
      }
    },
  );

  app.patch(
    '/drivers/:id/vehicles/:vehicleId',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Update a vehicle',
        operationId: 'updateDriverVehicle',
        security: [{ bearerAuth: [] }],
        params: zodSchema(vehicleParams),
        body: zodSchema(updateVehicleBody),
        response: {
          200: itemResponse(vehicleItem),
          400: errorWith('Validation error', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.VEHICLE_ID_REQUIRED,
          ]),
          404: errorWith('Vehicle not found', [ERROR_CODES.VEHICLE_NOT_FOUND]),
          409: errorWith('Vehicle id in use', [ERROR_CODES.VEHICLE_ID_IN_USE]),
        },
      },
    },
    async (request, reply) => {
      const { id, vehicleId } = request.params as z.infer<typeof vehicleParams>;
      const body = request.body as z.infer<typeof updateVehicleBody>;

      try {
        const updated = await vehicleService.updateVehicle(
          id,
          vehicleId,
          body,
          getAuditActor(request),
          request.log,
        );
        const { userId } = request.user as JwtPayload;
        const lastSeen = await vehicleLastSeen([updated.id], await getUserSiteIds(userId));
        return { ...updated, lastSeen: lastSeen.get(updated.id) ?? null };
      } catch (err) {
        if (await replyVehicleServiceError(reply, err)) return;
        throw err;
      }
    },
  );

  app.delete(
    '/drivers/:id/vehicles/:vehicleId',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Delete a vehicle',
        operationId: 'deleteDriverVehicle',
        security: [{ bearerAuth: [] }],
        params: zodSchema(vehicleParams),
        response: {
          204: { type: 'null' as const },
          404: errorWith('Vehicle not found', [ERROR_CODES.VEHICLE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, vehicleId } = request.params as z.infer<typeof vehicleParams>;

      try {
        await vehicleService.deleteVehicle(id, vehicleId, getAuditActor(request), request.log);
      } catch (err) {
        if (await replyVehicleServiceError(reply, err)) return;
        throw err;
      }
      await reply.status(204).send();
    },
  );

  // Operator block: the vehicle's ids are refused at every start, with
  // Autocharge on or off, and the driver cannot turn Autocharge back on.
  const setBlocked =
    (blocked: boolean) =>
    async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      const { id, vehicleId } = request.params as z.infer<typeof vehicleParams>;
      try {
        const vehicle = await vehicleService.setVehicleBlocked(
          id,
          vehicleId,
          blocked,
          getAuditActor(request),
          request.log,
        );
        const { userId } = request.user as JwtPayload;
        const lastSeen = await vehicleLastSeen([vehicle.id], await getUserSiteIds(userId));
        return { ...vehicle, lastSeen: lastSeen.get(vehicle.id) ?? null };
      } catch (err) {
        if (await replyVehicleServiceError(reply, err)) return;
        throw err;
      }
    };

  app.post(
    '/drivers/:id/vehicles/:vehicleId/block',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Block a vehicle: its VIN and EVCCID are refused at every start',
        operationId: 'blockDriverVehicle',
        security: [{ bearerAuth: [] }],
        params: zodSchema(vehicleParams),
        response: {
          200: itemResponse(vehicleItem),
          404: errorWith('Vehicle not found', [ERROR_CODES.VEHICLE_NOT_FOUND]),
        },
      },
    },
    setBlocked(true),
  );

  app.post(
    '/drivers/:id/vehicles/:vehicleId/unblock',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Unblock a vehicle',
        operationId: 'unblockDriverVehicle',
        security: [{ bearerAuth: [] }],
        params: zodSchema(vehicleParams),
        response: {
          200: itemResponse(vehicleItem),
          404: errorWith('Vehicle not found', [ERROR_CODES.VEHICLE_NOT_FOUND]),
        },
      },
    },
    setBlocked(false),
  );

  // --- Vehicle lookup catalog (typeahead source) ---

  const vehicleLookupQuery = z.object({
    make: z.string().optional().describe('Filter models by make (case-insensitive)'),
  });
  const vehicleLookupResponse = z
    .object({
      makes: z.array(z.string()).describe('Distinct vehicle makes seeded in the lookup table'),
      models: z
        .array(
          z
            .object({
              make: z.string().describe('Vehicle make'),
              model: z.string().describe('Vehicle model'),
            })
            .loose(),
        )
        .describe('Make/model pairs, optionally filtered by ?make='),
    })
    .loose();

  const knownVehicleIdQuery = z.object({
    value: z.string().min(1).max(255).describe('VIN or EVCCID as a station would send it'),
  });

  app.get(
    '/vehicles/known-id',
    {
      // The Simulate tab asks before it sends the value from a simulated station.
      onRequest: [authorize('drivers:read', 'stations:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Whether a vehicle of a driver holds a vehicle ID',
        operationId: 'isKnownVehicleId',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(knownVehicleIdQuery),
        response: {
          200: itemResponse(
            z
              .object({
                known: z
                  .boolean()
                  .describe('Whether a vehicle holds the value as its VIN or EVCCID'),
              })
              .loose(),
          ),
        },
      },
    },
    async (request) => {
      const { value } = request.query as z.infer<typeof knownVehicleIdQuery>;
      return { known: await vehicleService.isKnownVehicleId(value) };
    },
  );

  app.get(
    '/vehicles/lookup',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'List known vehicle makes and models for autocomplete',
        operationId: 'lookupVehicles',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(vehicleLookupQuery),
        response: { 200: itemResponse(vehicleLookupResponse) },
      },
    },
    async (request) => {
      const { make } = request.query as z.infer<typeof vehicleLookupQuery>;

      const makeRows = await db
        .selectDistinct({ make: vehicleEfficiencyLookup.make })
        .from(vehicleEfficiencyLookup)
        .orderBy(asc(vehicleEfficiencyLookup.make));

      const modelRows =
        make != null && make.trim() !== ''
          ? await db
              .selectDistinct({
                make: vehicleEfficiencyLookup.make,
                model: vehicleEfficiencyLookup.model,
              })
              .from(vehicleEfficiencyLookup)
              .where(sql`LOWER(${vehicleEfficiencyLookup.make}) = LOWER(${make})`)
              .orderBy(asc(vehicleEfficiencyLookup.model))
          : await db
              .selectDistinct({
                make: vehicleEfficiencyLookup.make,
                model: vehicleEfficiencyLookup.model,
              })
              .from(vehicleEfficiencyLookup)
              .orderBy(asc(vehicleEfficiencyLookup.make), asc(vehicleEfficiencyLookup.model));

      return {
        makes: makeRows.map((r) => r.make),
        models: modelRows,
      };
    },
  );

  app.post(
    '/drivers/:id/erase',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Erase a driver (GDPR right to erasure)',
        description:
          "Irreversible. Anonymizes the driver: name, email, phone, billing address, password, MFA, notification preferences, vehicles, push tokens and emailed links are removed; saved payment methods are detached from the provider (best effort) and deleted; tokens are deactivated and portal sessions end. The driver row stays as an anonymized stub (erasedAt set), so sessions, payment records, invoices and credit notes keep their accounting history and snapshots, and earlier audit rows are kept. Writes one driver.erased audit row with counts only. The body must repeat the driver id in confirm. Needs access to every site, because the erasure reaches the driver's data at all sites (404 DRIVER_NOT_FOUND otherwise). 409 DRIVER_HAS_ACTIVE_SESSION while a session of the driver is active, 409 DRIVER_ERASED when already erased.",
        operationId: 'eraseDriver',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        body: zodSchema(eraseDriverBody),
        response: {
          200: itemResponse(driverErasureItem),
          400: errorWith('Confirmation does not match', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
          409: errorWith('Driver erased or charging', [
            ERROR_CODES.DRIVER_ERASED,
            ERROR_CODES.DRIVER_HAS_ACTIVE_SESSION,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, DRIVER_NOT_FOUND_BODY))) return;
      const { id } = request.params as z.infer<typeof driverParams>;
      const body = request.body as z.infer<typeof eraseDriverBody>;
      if (body.confirm !== id) {
        await reply.status(400).send({
          error: 'Type the driver id in confirm to erase the driver',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      return eraseDriver(id, { actor: getAuditActor(request), log: request.log });
    },
  );

  app.delete(
    '/drivers/:id',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Deactivate a driver by ID',
        description:
          'Soft delete: sets the driver inactive and deactivates every active token, ends the portal sessions and revokes the open emailed links. Sessions, invoices, payment records and the audit history stay. Repeating it on an inactive driver deactivates any token left active and writes no second audit row.',
        operationId: 'deleteDriver',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        response: {
          204: { type: 'null' as const },
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverParams>;

      const [driver] = await db.select(driverSafeSelect).from(drivers).where(eq(drivers.id, id));
      if (driver == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }

      // Soft delete: the driver row, sessions, invoices and payment records
      // stay. Guarded so a repeated DELETE writes no second audit row.
      const [changed] = await db
        .update(drivers)
        .set({ isActive: false, updatedAt: new Date() })
        .where(and(eq(drivers.id, id), eq(drivers.isActive, true)))
        .returning({ id: drivers.id });

      const ctx = { actor: getAuditActor(request), log: request.log };
      // Before the token step: the stored change is in the history even when that fails.
      if (changed != null) {
        await writeAudit(
          { table: driverAuditLog, idColumn: 'driver_id' },
          {
            entityId: driver.id,
            entityIdSnapshot: driver.id,
            action: 'deleted',
            ...ctx.actor,
            before: pickPublic(driver),
            after: { isActive: false },
          },
          db,
          request.log,
        );
      }

      // Also for a driver already inactive: deactivates tokens left active.
      await applyDriverDeactivation(id, ctx);

      await reply.status(204).send();
    },
  );

  app.get(
    '/drivers/:id/sessions',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'List charging sessions for a driver',
        description:
          "The driver's charging sessions, newest first. A user restricted to some sites sees only the sessions at those sites. vehicleCapture is null without sessions:read.",
        operationId: 'listDriverSessions',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        querystring: zodSchema(sessionsQuery),
        response: {
          200: paginatedResponse(driverSessionItem),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      const { page, limit } = request.query as z.infer<typeof sessionsQuery>;
      const offset = (page - 1) * limit;

      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      const where = and(
        eq(chargingSessions.driverId, id),
        siteIds != null ? sessionsAtSites(siteIds) : undefined,
        // Sessions of conformance test stations are never listed.
        inOperatorStation(chargingSessions.stationId),
      );

      // Run the existence check in parallel with the data + count queries.
      // The existence check selects only id (not the full row, which would
      // pull passwordHash and totpSecretEnc unnecessarily).
      const [driverRows, rows, countRows] = await Promise.all([
        db.select({ id: drivers.id }).from(drivers).where(eq(drivers.id, id)),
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
          })
          .from(chargingSessions)
          .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
          .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
          .leftJoin(drivers, eq(chargingSessions.driverId, drivers.id))
          .leftJoin(vehicles, eq(chargingSessions.vehicleId, vehicles.id))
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

      if (driverRows[0] == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }

      // The captured id can be the VIN of a car: only for a reader of the sessions.
      const readsSessions = await requestHasPermission(request, 'sessions:read');
      const data = rows
        .map(withVehicleCapture)
        .map((row) => (readsSessions ? row : { ...row, vehicleCapture: null }));
      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // --- Reservations ---

  app.get(
    '/drivers/:id/reservations',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'List reservations for a driver, with cancel metadata',
        description:
          "The driver's reservations, newest first. A user restricted to some sites sees only the reservations at those sites.",
        operationId: 'listDriverReservations',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        querystring: zodSchema(driverReservationsQuery),
        response: {
          200: paginatedResponse(driverReservationItem),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      const { page, limit } = request.query as z.infer<typeof driverReservationsQuery>;
      const offset = (page - 1) * limit;

      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      const where = and(
        eq(reservations.driverId, id),
        siteIds != null ? reservationsAtSites(siteIds) : undefined,
        // Reservations of conformance test stations are never listed.
        inOperatorStation(reservations.stationId),
      );
      // Existence check runs in parallel with data + count.
      const [driverRows, data, countRows] = await Promise.all([
        db.select({ id: drivers.id }).from(drivers).where(eq(drivers.id, id)),
        db
          .select({
            id: reservations.id,
            reservationId: reservations.reservationId,
            stationId: reservations.stationId,
            stationOcppId: chargingStations.stationId,
            siteName: sites.name,
            siteTimezone: sites.timezone,
            status: reservations.status,
            startsAt: reservations.startsAt,
            expiresAt: reservations.expiresAt,
            createdAt: reservations.createdAt,
            updatedAt: reservations.updatedAt,
            cancelledBy: reservations.cancelledBy,
            cancelReason: reservations.cancelReason,
            cancelNote: reservations.cancelNote,
            cancellationFeeCents: reservations.cancellationFeeCents,
            cancellationFeeCurrency: cancellationFeeCurrencySql,
          })
          .from(reservations)
          .innerJoin(chargingStations, eq(reservations.stationId, chargingStations.id))
          .leftJoin(sites, eq(chargingStations.siteId, sites.id))
          .where(where)
          .orderBy(
            ...driverReservationListSort.orderBy(
              request.query as z.infer<typeof driverReservationsQuery>,
            ),
          )
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(reservations)
          .where(where),
      ]);

      if (driverRows[0] == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }

      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // --- Pricing Groups ---

  app.get(
    '/drivers/:id/pricing-groups',
    {
      onRequest: [authorize('drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: 'Get the pricing group for a driver',
        operationId: 'getDriverPricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        response: { 200: itemResponse(driverPricingGroupItem.nullable()) },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof driverParams>;
      const rows = await db
        .select({
          id: pricingGroups.id,
          name: pricingGroups.name,
          description: pricingGroups.description,
          isDefault: pricingGroups.isDefault,
          tariffCount: sql<number>`(select count(*)::int from tariffs where tariffs.pricing_group_id = ${pricingGroups.id})`,
        })
        .from(pricingGroupDrivers)
        .innerJoin(pricingGroups, eq(pricingGroupDrivers.pricingGroupId, pricingGroups.id))
        .where(eq(pricingGroupDrivers.driverId, id))
        .limit(1);
      return rows[0] ?? null;
    },
  );

  app.post(
    '/drivers/:id/pricing-groups',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Assign a pricing group to a driver',
        operationId: 'addDriverPricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        body: zodSchema(addDriverPricingGroupBody),
        response: {
          201: itemResponse(driverPricingGroupRecordItem),
          404: errorWith('Driver or pricing group not found', [
            ERROR_CODES.DRIVER_NOT_FOUND,
            ERROR_CODES.PRICING_GROUP_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_PRICING_GROUP_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof driverParams>;
      const body = request.body as z.infer<typeof addDriverPricingGroupBody>;
      // Pre-check pricing group existence so a typo'd id returns a clean
      // 404 instead of a 500 from the FK violation. Run the previous-row
      // lookup in parallel — the typo case is rare so wasting one query
      // there is cheaper than the round-trip it saves on the success path.
      const [pgExists, previousRows] = await Promise.all([
        pricingGroupExists(body.pricingGroupId),
        db.select().from(pricingGroupDrivers).where(eq(pricingGroupDrivers.driverId, id)),
      ]);
      if (!pgExists) {
        await reply
          .status(404)
          .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
        return;
      }
      const previous = previousRows[0];
      let record;
      try {
        [record] = await db
          .insert(pricingGroupDrivers)
          .values({ driverId: id, pricingGroupId: body.pricingGroupId })
          .onConflictDoUpdate({
            target: [pricingGroupDrivers.driverId],
            set: { pricingGroupId: body.pricingGroupId, createdAt: new Date() },
          })
          .returning();
      } catch (err) {
        // The pre-check is non-transactional, so the pricing group can be
        // deleted between the lookup and this INSERT. Map the FK violation
        // back to 404 — same pattern as sites/stations/fleets.
        // The other parent of the row is the driver.
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
          if (await pricingGroupExists(body.pricingGroupId)) {
            await reply.status(404).send(DRIVER_NOT_FOUND_BODY);
            return;
          }
          await reply
            .status(404)
            .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
          return;
        }
        throw err;
      }
      const actor = getAuditActor(request);
      // Two independent audit rows for two different tables — write in
      // parallel. Both calls swallow errors internally so the response is
      // never blocked by an audit failure.
      await Promise.all([
        writeAudit(
          { table: pricingAssignmentAuditLog, idColumn: 'pricing_assignment_id' },
          {
            entityId: id,
            entityIdSnapshot: id,
            action: previous == null ? 'created' : 'updated',
            ...actor,
            before:
              previous == null
                ? null
                : { scope: 'driver', driverId: id, pricingGroupId: previous.pricingGroupId },
            after: { scope: 'driver', driverId: id, pricingGroupId: body.pricingGroupId },
          },
          db,
          request.log,
        ),
        writeAudit(
          { table: driverAuditLog, idColumn: 'driver_id' },
          {
            entityId: id,
            entityIdSnapshot: id,
            action: 'pricing_assignment_changed',
            ...actor,
            before: previous == null ? null : { pricingGroupId: previous.pricingGroupId },
            after: { pricingGroupId: body.pricingGroupId },
          },
          db,
          request.log,
        ),
      ]);
      await publishPricingChanged({
        pricingGroupId: body.pricingGroupId,
        action: 'assignment.changed',
        driverId: id,
      });
      await reply.status(201).send(record);
    },
  );

  app.delete(
    '/drivers/:id/pricing-groups/:pricingGroupId',
    {
      onRequest: [authorize('drivers:write')],
      schema: {
        tags: ['Drivers'],
        summary: 'Remove a pricing group from a driver',
        operationId: 'removeDriverPricingGroup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverPricingGroupParams),
        response: {
          200: itemResponse(driverPricingGroupRecordItem),
          404: errorWith('Pricing assignment not found', [
            ERROR_CODES.PRICING_GROUP_NOT_FOUND,
            ERROR_CODES.PRICING_ASSIGNMENT_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_PRICING_GROUP_NOT_FOUND))) return;
      const { id, pricingGroupId } = request.params as z.infer<typeof driverPricingGroupParams>;
      const [record] = await db
        .delete(pricingGroupDrivers)
        .where(
          and(
            eq(pricingGroupDrivers.driverId, id),
            eq(pricingGroupDrivers.pricingGroupId, pricingGroupId),
          ),
        )
        .returning();
      if (record == null) {
        await reply.status(404).send({
          error: 'Pricing group not found for driver',
          code: 'PRICING_ASSIGNMENT_NOT_FOUND',
        });
        return;
      }
      const actor = getAuditActor(request);
      await Promise.all([
        writeAudit(
          { table: pricingAssignmentAuditLog, idColumn: 'pricing_assignment_id' },
          {
            entityId: id,
            entityIdSnapshot: id,
            action: 'deleted',
            ...actor,
            before: { scope: 'driver', driverId: id, pricingGroupId },
          },
          db,
          request.log,
        ),
        writeAudit(
          { table: driverAuditLog, idColumn: 'driver_id' },
          {
            entityId: id,
            entityIdSnapshot: id,
            action: 'pricing_assignment_changed',
            ...actor,
            before: { pricingGroupId },
          },
          db,
          request.log,
        ),
      ]);
      await publishPricingChanged({
        pricingGroupId,
        action: 'assignment.changed',
        driverId: id,
      });
      return record;
    },
  );
}
