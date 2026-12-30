// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq, and, or, ilike, sql, gte, count, desc, ne, inArray, type SQL } from 'drizzle-orm';
import { FLEET_RESERVATIONS_FLEET_FK } from '../lib/fleet-gone.js';
import type { FastifyBaseLogger } from 'fastify';
import {
  db,
  client,
  writeAudit,
  fleetAuditLog,
  pgErrorCode,
  pgConstraintName,
  PG_FOREIGN_KEY_VIOLATION,
  ACCOUNT_BILLING_MIN_VERSION,
  MEMBER_INVOICE_MIN_VERSION,
  guardVersion,
  releaseUpgradePending,
  fleetCreditLevel,
  loadFleetCreditExposure,
  readUsageLimits,
  isOperatorStation,
  inOperatorStation,
  getSystemTimezone,
  getCompanyCurrency,
  applyLimitsToRunningSessions,
} from '@evtivity/database';
import { pushSessionLimits } from '../lib/session-limit-push.js';
import { fillDates, resolveCalendarRange } from '../lib/date-range.js';
import { startedOnDays, type StartDays } from '../lib/session-start-days.js';
import { sessionCostDetail } from '../lib/session-cost-detail.js';
import { sessionPrices } from '../lib/session-prices.js';
import { endedSessionCountSql, sessionSuccessPercent } from '../lib/session-success.js';
import type {
  AccountInvoiceRecipient,
  ChangedLimit,
  InvoiceDateMode,
  FleetCreditExposure,
  FleetCreditLevel,
  ReleaseUpgradePending,
} from '@evtivity/database';
import {
  sessionChargingPointColumns,
  sessionConnector,
  sessionConnectorJoin,
  sessionEvse,
  sessionEvseJoin,
  sessionUnit,
  sessionUnitJoin,
} from '../lib/session-charging-point.js';
import { sessionVehicleColumns, withVehicleFor } from '../lib/session-list-columns.js';
import { providerSwitchStore } from '../lib/provider-switch.js';
import {
  beforeExportRange,
  exportLimits,
  exportRangeCondition,
  limitExportRows,
  SESSION_EXPORT_MAX_ROWS,
  type SessionExportRange,
} from '../lib/fleet-session-export.js';
import { notifyFleetTaxIdChanged } from '../lib/fleet-tax-id-notice.js';
import {
  AppError,
  ValidationError,
  vatIdFormatProblem,
  escapeLikePattern,
  parseInvoiceDiscountRule,
} from '@evtivity/lib';
import type { InvoiceDiscountRule } from '@evtivity/lib';
import { assertAssignableTemplate } from '@evtivity/services/invoice-template.service';
import {
  notifyAccountBillingChange,
  enqueueFleetBillingFanout,
} from '@evtivity/services/fleet-billing-notice';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import { fleetSessionListSort } from '../lib/sorts/session-list-sort.js';
import {
  fleets,
  fleetDrivers,
  fleetReservations,
  fleetStations,
  drivers,
  driverTokens,
  invoices,
  receivedPayments,
  vehicles,
  chargingStations,
  chargingSessions,
  connectors,
  evses,
  sites,
  pricingGroupFleets,
  pricingGroups,
  userFleetAssignments,
} from '@evtivity/database';
import type { PaginationParams } from '../lib/pagination.js';
import { ALL_SITES_READER, type FleetReader } from '../lib/fleet-reader.js';
import { fleetPaidSessionCondition, operatorFleetSessionCondition } from '../lib/fleet-scope.js';
import type { ListSortParams } from '../lib/list-sort.js';
import {
  fleetDriverCountSql,
  fleetListSort,
  fleetStationCountSql,
} from '../lib/sorts/fleet-list-sort.js';
import { driverListSort } from '../lib/sorts/driver-list-sort.js';
import { vehicleListSort } from '../lib/sorts/vehicle-list-sort.js';
import { sessionsAtSites } from '../lib/session-site-scope.js';
import { sessionCurrencySql } from '@evtivity/services/company-currency';
import {
  buildDerivedStatusSubquery,
  buildStatusReasonSubquery,
} from '@evtivity/services/station-derived-status';
import { driverAvatarColumns } from './driver-avatar.service.js';
import { withAvatars } from './account-avatar.js';
import { fullNameMatches } from '../lib/person-search.js';
import {
  markFleetCardListsChanged,
  markStationLocalAuthListsChanged,
  releaseMemberFleetCards,
  type TokenActor,
} from './token.service.js';

/**
 * Lists fleets. Fleets are company-wide records, so every fleet is listed for
 * an operator; with `siteIds` (a site-restricted user) the station count covers
 * only the fleet's stations at those sites. A fleet user lists only its
 * assigned fleets, with no station count (it has no sites).
 */
export async function listFleets(
  params: PaginationParams & ListSortParams,
  reader: FleetReader = ALL_SITES_READER,
) {
  const { page, limit, search } = params;
  const offset = (page - 1) * limit;
  const siteIds = reader.kind === 'sites' ? reader.siteIds : [];

  let where = undefined;
  if (search) {
    const pattern = `%${escapeLikePattern(search)}%`;
    where = or(
      ilike(fleets.id, pattern),
      ilike(fleets.name, pattern),
      ilike(fleets.description, pattern),
    );
  }
  if (reader.kind === 'fleets') {
    where = and(
      where,
      reader.fleetIds.length > 0 ? inArray(fleets.id, reader.fleetIds) : sql`false`,
    );
  }

  const [data, countRows] = await Promise.all([
    db
      .select({
        id: fleets.id,
        name: fleets.name,
        description: fleets.description,
        accountBillingEnabled: fleets.accountBillingEnabled,
        createdAt: fleets.createdAt,
        updatedAt: fleets.updatedAt,
        driverCount: fleetDriverCountSql,
        stationCount: fleetStationCountSql(siteIds),
      })
      .from(fleets)
      .where(where)
      .orderBy(...fleetListSort(siteIds).orderBy(params))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(fleets)
      .where(where),
  ]);

  return { data, total: countRows[0]?.count ?? 0 };
}

export async function getFleet(id: string) {
  const [fleet] = await db.select().from(fleets).where(eq(fleets.id, id));
  return fleet ?? null;
}

/** True when the fleet is assigned to at least one pricing group. */
export async function fleetHasPricingGroup(fleetId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: pricingGroupFleets.id })
    .from(pricingGroupFleets)
    .where(eq(pricingGroupFleets.fleetId, fleetId))
    .limit(1);
  return row != null;
}

/** A fleet without a description stores null, also after its text was emptied. */
const withDescription = (description: string | undefined): { description?: string | null } =>
  description == null ? {} : { description: description.trim() === '' ? null : description };

export async function createFleet(data: { name: string; description?: string | undefined }) {
  const [fleet] = await db
    .insert(fleets)
    .values({ name: data.name, ...withDescription(data.description) })
    .returning();
  return fleet;
}

export async function updateFleet(
  id: string,
  data: { name?: string | undefined; description?: string | undefined },
) {
  const [fleet] = await db
    .update(fleets)
    .set({ ...data, ...withDescription(data.description), updatedAt: new Date() })
    .where(eq(fleets.id, id))
    .returning();
  return fleet ?? null;
}

const fleetHasBillingError = (): AppError =>
  new AppError(
    'The fleet has sessions billed to its account and cannot be deleted. Turn off account billing instead.',
    409,
    'FLEET_HAS_OPEN_BILLING',
  );

const fleetHasReservationsError = (): AppError =>
  new AppError(
    'The fleet has fleet reservations and cannot be deleted. Reservations are kept as history.',
    409,
    'FLEET_HAS_RESERVATIONS',
  );

const fleetHasCardsError = (): AppError =>
  new AppError(
    'The fleet owns RFID cards and cannot be deleted. Move the cards out of the fleet first.',
    409,
    'FLEET_HAS_CARDS',
  );

/** The foreign key from driver_tokens to fleets (ON DELETE RESTRICT). */
const DRIVER_TOKENS_FLEET_FK = 'driver_tokens_fleet_id_fleets_id_fk';

type FleetTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const fleetHasDriversError = (): AppError =>
  new AppError(
    'The fleet has drivers and cannot be deleted. Remove them from the fleet first.',
    409,
    'FLEET_HAS_DRIVERS',
  );

const fleetHasStationsError = (): AppError =>
  new AppError(
    'The fleet has stations and cannot be deleted. Remove them from the fleet first.',
    409,
    'FLEET_HAS_STATIONS',
  );

const fleetHasInvoicesError = (): AppError =>
  new AppError(
    'The fleet has invoices or received payments and cannot be deleted. They are kept as history.',
    409,
    'FLEET_HAS_INVOICES',
  );

/**
 * Deletes a fleet that nothing belongs to any more. Refused with 409 while it
 * has, in this order: sessions billed on account (FLEET_HAS_OPEN_BILLING, any
 * state: their billing stays with the fleet), invoices or received payments
 * (FLEET_HAS_INVOICES), fleet reservations, cancelled ones included
 * (FLEET_HAS_RESERVATIONS), RFID cards (FLEET_HAS_CARDS), drivers
 * (FLEET_HAS_DRIVERS) or stations (FLEET_HAS_STATIONS).
 *
 * The fleet row is locked FOR UPDATE before the checks. An insert that names
 * the fleet needs a key share lock on that row, so it waits: either the checks
 * see it, or it fails on its foreign key after the delete. Members and stations
 * would otherwise be dropped with the fleet (ON DELETE CASCADE). The fleet users
 * are read under the same lock, so none that loses the fleet is missed.
 */
export async function deleteFleet(id: string): Promise<DeletedFleet | null> {
  try {
    return await db.transaction((tx) => deleteEmptyFleet(tx, id));
  } catch (err) {
    // A reference the checks do not know refuses the delete on its foreign key.
    if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
      if (pgConstraintName(err) === FLEET_RESERVATIONS_FLEET_FK) throw fleetHasReservationsError();
      if (pgConstraintName(err) === DRIVER_TOKENS_FLEET_FK) throw fleetHasCardsError();
      throw fleetHasBillingError();
    }
    throw err;
  }
}

export interface DeletedFleet {
  fleet: typeof fleets.$inferSelect;
  /** The fleet users that lost it, each with every fleet it had (sorted). */
  fleetUsers: Map<string, string[]>;
}

/** The delete cascades the assignments away, so they are read before it. */
async function fleetUserAssignmentsOf(tx: FleetTx, id: string): Promise<Map<string, string[]>> {
  const assigned = tx
    .select({ userId: userFleetAssignments.userId })
    .from(userFleetAssignments)
    .where(eq(userFleetAssignments.fleetId, id));
  const rows = await tx
    .select({ userId: userFleetAssignments.userId, fleetId: userFleetAssignments.fleetId })
    .from(userFleetAssignments)
    .where(inArray(userFleetAssignments.userId, assigned));
  const byUser = new Map<string, string[]>();
  for (const row of rows) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row.fleetId]);
  for (const fleetIds of byUser.values()) fleetIds.sort();
  return byUser;
}

async function deleteEmptyFleet(tx: FleetTx, id: string): Promise<DeletedFleet | null> {
  const [locked] = await tx
    .select({ id: fleets.id })
    .from(fleets)
    .where(eq(fleets.id, id))
    .for('update');
  if (locked == null) return null;
  const [billed] = await tx
    .select({ id: chargingSessions.id })
    .from(chargingSessions)
    .where(eq(chargingSessions.billingFleetId, id))
    .limit(1);
  if (billed != null) throw fleetHasBillingError();
  const [invoiced] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(eq(invoices.fleetId, id))
    .limit(1);
  if (invoiced != null) throw fleetHasInvoicesError();
  const [received] = await tx
    .select({ id: receivedPayments.id })
    .from(receivedPayments)
    .where(eq(receivedPayments.payerFleetId, id))
    .limit(1);
  if (received != null) throw fleetHasInvoicesError();
  const [booked] = await tx
    .select({ id: fleetReservations.id })
    .from(fleetReservations)
    .where(eq(fleetReservations.fleetId, id))
    .limit(1);
  if (booked != null) throw fleetHasReservationsError();
  const [card] = await tx
    .select({ id: driverTokens.id })
    .from(driverTokens)
    .where(eq(driverTokens.fleetId, id))
    .limit(1);
  if (card != null) throw fleetHasCardsError();
  const [member] = await tx
    .select({ id: fleetDrivers.id })
    .from(fleetDrivers)
    .where(eq(fleetDrivers.fleetId, id))
    .limit(1);
  if (member != null) throw fleetHasDriversError();
  const [station] = await tx
    .select({ id: fleetStations.id })
    .from(fleetStations)
    .where(eq(fleetStations.fleetId, id))
    .limit(1);
  if (station != null) throw fleetHasStationsError();
  const fleetUsers = await fleetUserAssignmentsOf(tx, id);
  const [fleet] = await tx.delete(fleets).where(eq(fleets.id, id)).returning();
  return fleet == null ? null : { fleet, fleetUsers };
}

/**
 * A fleet billing change that older processes cannot follow is refused while
 * processes before `minVersion` may run: 409 FLEET_BILLING_OLD_PODS_CONNECTED
 * with the guard details. Turning account billing on needs v0.1.41 (older
 * processes neither stamp sessions nor keep account sessions off driver
 * invoices); invoicing each member needs v0.1.46 (older processes bill member
 * sessions on the fleet invoice and send member invoices to the fleet
 * contacts). When none is connected now but one was seen less than
 * LEGACY_CLEAN_MS ago, the details carry `allowedFrom`, the time the change is
 * allowed from. When no older process is connected or was seen recently but the
 * worker's version watch is missing or stale, the code is
 * FLEET_BILLING_VERSION_CHECK_STALE instead: the guard cannot tell, so it
 * still refuses (fail closed), and the operator checks the worker.
 */
export class FleetBillingUpgradePendingError extends AppError {
  readonly details: ReleaseUpgradePending;
  readonly minVersion: string;

  constructor(details: ReleaseUpgradePending, minVersion: string = ACCOUNT_BILLING_MIN_VERSION) {
    const stale = details.reason === 'version_check_stale';
    super(
      stale
        ? `The worker's process version check has not run recently, so the CSMS cannot confirm that every process runs v${minVersion} or later. Check that the worker is running, then change the fleet billing.`
        : details.allowedFrom != null
          ? `A process older than v${minVersion} ran until recently. You can change the fleet billing from ${details.allowedFrom}.`
          : `A process older than v${minVersion} is still connected. Finish the upgrade, then change the fleet billing.`,
      409,
      stale ? 'FLEET_BILLING_VERSION_CHECK_STALE' : 'FLEET_BILLING_OLD_PODS_CONNECTED',
    );
    this.name = 'FleetBillingUpgradePendingError';
    this.details = details;
    this.minVersion = minVersion;
  }
}

/** Who changed fleet billing, for the audit log and logs. */
export interface FleetBillingContext {
  actor: AuditActorInfo;
  log: FastifyBaseLogger;
}

/** A change of a fleet's account billing: the switch, the invoice recipient, or both. */
export interface FleetAccountBillingInput {
  enabled?: boolean | undefined;
  recipient?: AccountInvoiceRecipient | undefined;
}

/**
 * The release every process must run before a change is allowed (the P11
 * rollout layer), or null: invoicing each member needs
 * MEMBER_INVOICE_MIN_VERSION, turning account billing on
 * ACCOUNT_BILLING_MIN_VERSION. Turning it off and switching back to the fleet
 * are never refused.
 */
export function fleetBillingMinVersion(change: FleetAccountBillingInput): string | null {
  if (change.recipient === 'member') return MEMBER_INVOICE_MIN_VERSION;
  if (change.enabled === true) return ACCOUNT_BILLING_MIN_VERSION;
  return null;
}

/**
 * Changes charge on account (`accountBillingEnabled`) and who the account
 * invoices go to (`accountInvoiceRecipient`: the fleet, or each member) for a
 * fleet: the only writer of both columns (P3). One transaction under the
 * fleet row lock writes only the keys that differ, so a repeated request
 * audits and notifies nothing (P7). A change older processes cannot follow
 * runs the release guard first (fleetBillingMinVersion,
 * FleetBillingUpgradePendingError). On a change: fleet_audit_log
 * `billing_updated` with the changed keys, and one fan-out to the worker
 * (fleet.AccountBillingChanged to each member whose billing the change moved),
 * never inline in the request. Started sessions keep their stamp, so a switch
 * never moves them to another recipient. Null when the fleet does not exist.
 */
export async function setFleetAccountBilling(
  fleetId: string,
  input: FleetAccountBillingInput,
  ctx: FleetBillingContext,
) {
  const result = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(fleets).where(eq(fleets.id, fleetId)).for('update');
    if (current == null) return null;
    const before: Partial<
      Pick<typeof current, 'accountBillingEnabled' | 'accountInvoiceRecipient'>
    > = {};
    const after: Partial<
      Pick<typeof current, 'accountBillingEnabled' | 'accountInvoiceRecipient'>
    > = {};
    if (input.enabled !== undefined && input.enabled !== current.accountBillingEnabled) {
      before.accountBillingEnabled = current.accountBillingEnabled;
      after.accountBillingEnabled = input.enabled;
    }
    if (input.recipient !== undefined && input.recipient !== current.accountInvoiceRecipient) {
      before.accountInvoiceRecipient = current.accountInvoiceRecipient;
      after.accountInvoiceRecipient = input.recipient;
    }
    if (Object.keys(after).length === 0) return { fleet: current, diff: null };
    // Rollout rule (P11): the release guard shared with the payment provider
    // switch (process-versions.ts), only for a change older processes cannot follow.
    const minVersion = fleetBillingMinVersion({
      enabled: after.accountBillingEnabled,
      recipient: after.accountInvoiceRecipient,
    });
    if (minVersion != null) {
      const pending = await releaseUpgradePending(guardVersion(minVersion), providerSwitchStore());
      if (pending != null) throw new FleetBillingUpgradePendingError(pending, minVersion);
    }
    const [updated] = await tx
      .update(fleets)
      .set({ ...after, updatedAt: new Date() })
      .where(eq(fleets.id, fleetId))
      .returning();
    return { fleet: updated ?? current, diff: { before, after } };
  });
  if (result == null) return null;
  const { fleet, diff } = result;
  if (diff == null) return fleet;
  // A fleet card no member holds is listed on stations only while its fleet
  // can be billed, so the lists holding such cards need a push.
  if (diff.after.accountBillingEnabled !== undefined) await markFleetCardListsChanged(fleetId);

  await writeAudit(
    { table: fleetAuditLog, idColumn: 'fleet_id' },
    {
      entityId: fleetId,
      entityIdSnapshot: fleetId,
      action: 'billing_updated',
      ...ctx.actor,
      before: diff.before,
      after: diff.after,
    },
    db,
    ctx.log,
  );

  // One fan-out per change. `recipient` only when the recipient changed (a
  // switch-only change keeps the v0.1.45 payload shape).
  const recipientChanged = diff.after.accountInvoiceRecipient !== undefined;
  await enqueueFleetBillingFanout(
    {
      fleetId,
      enabled: fleet.accountBillingEnabled,
      changedAt: fleet.updatedAt.toISOString(),
      ...(recipientChanged
        ? {
            recipient: fleet.accountInvoiceRecipient,
            enabledChanged: diff.after.accountBillingEnabled !== undefined,
          }
        : {}),
    },
    ctx.log,
  );
  return fleet;
}

/** The fleet billing profile: who the fleet invoice goes to and how. */
export interface FleetBillingProfile {
  billingContactEmails: string[];
  billingLegalName: string | null;
  billingStreet: string | null;
  billingCity: string | null;
  billingState: string | null;
  billingZip: string | null;
  billingCountry: string | null;
  billingTaxId: string | null;
  invoiceLanguage: string;
  paymentTermsDays: number | null;
  autoInvoice: boolean;
  invoiceDateMode: InvoiceDateMode;
  /** The invoice template of the fleet's and its members' invoices; null uses the default. */
  invoiceTemplateId: string | null;
  /** The line discount rule of the fleet's account invoices (all four null: none). */
  invoiceDiscountKind: 'percent' | 'fixed' | null;
  invoiceDiscountPercent: string | null;
  invoiceDiscountFixedCents: number | null;
  invoiceDiscountLabel: string | null;
  /** Reverse charge on the fleet's own invoices (needs the VAT ID in billingTaxId). */
  reverseCharge: boolean;
  /** The buyer reference of the e-invoice (BT-10), such as a Leitweg-ID. */
  einvoiceBuyerReference: string | null;
  /** The fleet's registered e-invoice endpoint (BT-49): an EAS scheme of four digits and the id. */
  einvoiceEndpointScheme: string | null;
  einvoiceEndpointId: string | null;
}

type DiscountColumns =
  | 'invoiceDiscountKind'
  | 'invoiceDiscountPercent'
  | 'invoiceDiscountFixedCents'
  | 'invoiceDiscountLabel';

export type FleetBillingProfilePatch = {
  [K in Exclude<keyof FleetBillingProfile, DiscountColumns>]?: FleetBillingProfile[K] | undefined;
} & {
  /** The discount rule; null removes it. Checked with parseInvoiceDiscountRule. */
  invoiceDiscount?: InvoiceDiscountRule | null | undefined;
};

/** The v0.1.53 release applies discounts at issue: older processes would bill full price. */
export const INVOICE_DISCOUNT_MIN_VERSION = '0.1.53';

/** The fleet's discount rule from its columns, or null. */
export function fleetDiscountRule(fleet: FleetBillingProfile): InvoiceDiscountRule | null {
  if (fleet.invoiceDiscountKind === 'percent' && fleet.invoiceDiscountPercent != null) {
    return {
      kind: 'percent',
      percent: fleet.invoiceDiscountPercent,
      label: fleet.invoiceDiscountLabel ?? '',
    };
  }
  if (fleet.invoiceDiscountKind === 'fixed' && fleet.invoiceDiscountFixedCents != null) {
    return {
      kind: 'fixed',
      fixedCents: fleet.invoiceDiscountFixedCents,
      label: fleet.invoiceDiscountLabel ?? '',
    };
  }
  return null;
}

const PROFILE_KEYS = [
  'billingContactEmails',
  'billingLegalName',
  'billingStreet',
  'billingCity',
  'billingState',
  'billingZip',
  'billingCountry',
  'billingTaxId',
  'invoiceLanguage',
  'paymentTermsDays',
  'autoInvoice',
  'invoiceDateMode',
  'invoiceTemplateId',
  'invoiceDiscountKind',
  'invoiceDiscountPercent',
  'invoiceDiscountFixedCents',
  'invoiceDiscountLabel',
  'reverseCharge',
  'einvoiceBuyerReference',
  'einvoiceEndpointScheme',
  'einvoiceEndpointId',
] as const satisfies readonly (keyof FleetBillingProfile)[];

const PROFILE_TEXT_KEYS = [
  'billingLegalName',
  'billingStreet',
  'billingCity',
  'billingState',
  'billingZip',
  'billingCountry',
  'billingTaxId',
  'einvoiceBuyerReference',
  'einvoiceEndpointScheme',
  'einvoiceEndpointId',
] as const;

function pickBillingProfile(fleet: FleetBillingProfile): FleetBillingProfile {
  const profile = {} as Record<keyof FleetBillingProfile, unknown>;
  for (const key of PROFILE_KEYS) profile[key] = fleet[key];
  return profile as unknown as FleetBillingProfile;
}

/**
 * The profile after the patch: text trimmed (blank is null), contact emails
 * trimmed, lowercased and without duplicates. Keys not in the patch keep
 * their current value.
 */
export function mergeBillingProfile(
  current: FleetBillingProfile,
  patch: FleetBillingProfilePatch,
): FleetBillingProfile {
  const next: FleetBillingProfile = { ...current, billingContactEmails: [] };
  for (const key of PROFILE_TEXT_KEYS) {
    const value = patch[key];
    if (value === undefined) {
      next[key] = current[key];
    } else {
      const trimmed = value?.trim() ?? '';
      next[key] = trimmed === '' ? null : trimmed;
    }
  }
  const emails = patch.billingContactEmails ?? current.billingContactEmails;
  next.billingContactEmails = [
    ...new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => e !== '')),
  ];
  if (patch.invoiceLanguage !== undefined) next.invoiceLanguage = patch.invoiceLanguage;
  if (patch.paymentTermsDays !== undefined) next.paymentTermsDays = patch.paymentTermsDays;
  if (patch.autoInvoice !== undefined) next.autoInvoice = patch.autoInvoice;
  if (patch.invoiceDateMode !== undefined) next.invoiceDateMode = patch.invoiceDateMode;
  if (patch.invoiceTemplateId !== undefined) next.invoiceTemplateId = patch.invoiceTemplateId;
  if (patch.reverseCharge !== undefined) next.reverseCharge = patch.reverseCharge;
  if (patch.invoiceDiscount !== undefined) {
    const rule =
      patch.invoiceDiscount == null ? null : parseInvoiceDiscountRule(patch.invoiceDiscount);
    if (patch.invoiceDiscount != null && rule == null) {
      throw new ValidationError('The invoice discount is not valid', { field: 'invoiceDiscount' });
    }
    next.invoiceDiscountKind = rule?.kind ?? null;
    next.invoiceDiscountPercent = rule?.kind === 'percent' ? rule.percent : null;
    next.invoiceDiscountFixedCents = rule?.kind === 'fixed' ? rule.fixedCents : null;
    next.invoiceDiscountLabel = rule?.label ?? null;
  }
  return next;
}

/** The keys whose value differs, with their before and after values. */
export function diffBillingProfile(
  before: FleetBillingProfile,
  after: FleetBillingProfile,
): { before: Partial<FleetBillingProfile>; after: Partial<FleetBillingProfile> } | null {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of PROFILE_KEYS) {
    const same =
      key === 'billingContactEmails'
        ? before[key].join('\n') === after[key].join('\n')
        : before[key] === after[key];
    if (!same) {
      b[key] = before[key];
      a[key] = after[key];
    }
  }
  if (Object.keys(a).length === 0) return null;
  return { before: b, after: a };
}

const reverseChargeVatIdError = (): AppError =>
  new AppError(
    'Reverse charge needs the fleet VAT ID: the invoice must print it.',
    400,
    'FLEET_REVERSE_CHARGE_NEEDS_VAT_ID',
  );

const reverseChargeLockedError = (): AppError =>
  new AppError(
    'While reverse charge is on, only an operator changes the billing country or VAT ID of the fleet.',
    409,
    'FLEET_REVERSE_CHARGE_LOCKED',
  );

/**
 * The e-invoice endpoint is an EAS scheme (four digits) and an id, both or
 * neither (the check `fleets_einvoice_endpoint_check` holds the same rule).
 */
export function assertEInvoiceEndpoint(
  profile: Pick<FleetBillingProfile, 'einvoiceEndpointScheme' | 'einvoiceEndpointId'>,
): void {
  const scheme = profile.einvoiceEndpointScheme;
  const id = profile.einvoiceEndpointId;
  if (scheme == null && id == null) return;
  if (scheme == null || !/^\d{4}$/.test(scheme)) {
    throw new ValidationError('The e-invoice endpoint scheme is an EAS code of four digits', {
      field: 'einvoiceEndpointScheme',
    });
  }
  if (id == null) {
    throw new ValidationError('The e-invoice endpoint needs its id', {
      field: 'einvoiceEndpointId',
    });
  }
}

const billingContactRequiredError = (): AppError =>
  new AppError(
    'Automatic invoicing needs at least one billing contact.',
    400,
    'FLEET_BILLING_CONTACT_REQUIRED',
  );

/**
 * Updates the fleet billing profile: the only writer of the profile columns
 * (billing contacts, bill-to, invoice language, payment terms, auto invoice,
 * invoice date mode;
 * P3). Keys left out keep their value. Refused with 400
 * FLEET_BILLING_CONTACT_REQUIRED when auto invoice would be on without a
 * billing contact (the check `fleets_auto_invoice_contact_check` holds the
 * same rule). Only a change is written and audited (fleet_audit_log
 * `billing_updated` with the changed keys), so a repeated request writes
 * nothing (P7). Null when the fleet does not exist.
 */
export async function updateFleetBillingProfile(
  fleetId: string,
  patch: FleetBillingProfilePatch,
  ctx: FleetBillingContext & {
    /**
     * A fleet user's change: the user must still be assigned to the fleet,
     * read under the fleet row lock (an assignment removed meanwhile answers
     * null, like an unknown fleet).
     */
    fleetUserId?: string | undefined;
    /**
     * The caller may change the fleet manager fields only (a fleet user, or an
     * operator with fleetBilling:write alone): the billing country and VAT ID
     * of a reverse charge fleet are then refused (409 FLEET_REVERSE_CHARGE_LOCKED).
     */
    managerFieldsOnly?: boolean | undefined;
  },
) {
  const result = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(fleets).where(eq(fleets.id, fleetId)).for('update');
    if (current == null) return null;
    if (ctx.fleetUserId != null) {
      const [assigned] = await tx
        .select({ id: userFleetAssignments.id })
        .from(userFleetAssignments)
        .where(
          and(
            eq(userFleetAssignments.userId, ctx.fleetUserId),
            eq(userFleetAssignments.fleetId, fleetId),
          ),
        )
        .for('share');
      if (assigned == null) return null;
    }
    const next = mergeBillingProfile(current, patch);
    const diff = diffBillingProfile(pickBillingProfile(current), next);
    // The VAT ID and country decide reverse charge, an operator's decision.
    if (
      (ctx.managerFieldsOnly === true || ctx.fleetUserId != null) &&
      current.reverseCharge &&
      diff != null &&
      ('billingTaxId' in diff.after || 'billingCountry' in diff.after)
    ) {
      throw reverseChargeLockedError();
    }
    if (next.autoInvoice && next.billingContactEmails.length === 0) {
      throw billingContactRequiredError();
    }
    if (next.reverseCharge && next.billingTaxId == null) throw reverseChargeVatIdError();
    // The format of a VAT ID being set; a stored one stays until it is edited (OD-20).
    if (
      ('billingTaxId' in patch || 'billingCountry' in patch) &&
      next.billingTaxId != null &&
      vatIdFormatProblem(next.billingTaxId, next.billingCountry) != null
    ) {
      throw new ValidationError(
        'The VAT ID does not have the format of its country (an EU member state, GB or XI prefix, or an Australian ABN), or its prefix names another country than the billing country',
        { field: 'billingTaxId' },
      );
    }
    assertEInvoiceEndpoint(next);
    if (diff == null) return { fleet: current, diff };
    if (diff.after.invoiceTemplateId != null) {
      await assertAssignableTemplate(diff.after.invoiceTemplateId, tx);
    }
    // Rollout rule: a process of an older release ignores the rule and bills
    // full price, so a rule is set only once every process runs this release.
    const discountChanged =
      'invoiceDiscountKind' in diff.after ||
      'invoiceDiscountPercent' in diff.after ||
      'invoiceDiscountFixedCents' in diff.after ||
      'invoiceDiscountLabel' in diff.after;
    // The same holds for reverse charge: an older process would bill VAT without the note.
    const reverseChargeOn = 'reverseCharge' in diff.after && next.reverseCharge;
    if ((discountChanged && next.invoiceDiscountKind != null) || reverseChargeOn) {
      const pending = await releaseUpgradePending(
        guardVersion(INVOICE_DISCOUNT_MIN_VERSION),
        providerSwitchStore(),
      );
      if (pending != null) {
        throw new FleetBillingUpgradePendingError(pending, INVOICE_DISCOUNT_MIN_VERSION);
      }
    }
    const [updated] = await tx
      .update(fleets)
      .set({ ...diff.after, updatedAt: new Date() })
      .where(eq(fleets.id, fleetId))
      .returning();
    return { fleet: updated ?? current, diff };
  });
  if (result == null) return null;
  if (result.diff != null) {
    await writeAudit(
      { table: fleetAuditLog, idColumn: 'fleet_id' },
      {
        entityId: fleetId,
        entityIdSnapshot: fleetId,
        action: 'billing_updated',
        ...ctx.actor,
        before: result.diff.before,
        after: result.diff.after,
        notes: ctx.fleetUserId != null ? 'Billing profile changed by a fleet manager' : null,
      },
      db,
      ctx.log,
    );
    const taxIdChanged = 'billingTaxId' in result.diff.after;
    const countryChanged = 'billingCountry' in result.diff.after;
    if (taxIdChanged || countryChanged) {
      void notifyFleetTaxIdChanged(
        {
          fleetId,
          fleetName: result.fleet.name,
          previousTaxId: (taxIdChanged ? result.diff.before.billingTaxId : undefined) ?? null,
          newTaxId: result.fleet.billingTaxId ?? null,
          taxIdChanged,
          previousCountry: (countryChanged ? result.diff.before.billingCountry : undefined) ?? null,
          newCountry: result.fleet.billingCountry ?? null,
          countryChanged,
          reverseCharge: result.fleet.reverseCharge,
          changedByUserId: ctx.actor.actorUserId,
        },
        ctx.log,
      );
    }
  }
  return result.fleet;
}

/** A fleet's credit limit with its exposure now (GET and PATCH /v1/fleets/:id/credit-limit). */
export interface FleetCreditLimitView {
  creditLimitCents: number | null;
  warningPercent: number;
  exposure: FleetCreditExposure;
  /** Null when the fleet has no limit. */
  level: FleetCreditLevel | null;
}

/** The fleet's credit limit and exposure, or null when the fleet does not exist. */
export async function getFleetCreditLimit(fleetId: string): Promise<FleetCreditLimitView | null> {
  const [fleet] = await db
    .select({
      creditLimitCents: fleets.creditLimitCents,
      warningPercent: fleets.creditLimitWarningPercent,
    })
    .from(fleets)
    .where(eq(fleets.id, fleetId));
  if (fleet == null) return null;
  const exposure = await loadFleetCreditExposure(client, fleetId);
  return {
    creditLimitCents: fleet.creditLimitCents,
    warningPercent: fleet.warningPercent,
    exposure,
    level:
      fleet.creditLimitCents == null
        ? null
        : fleetCreditLevel(exposure.totalCents, fleet.creditLimitCents, fleet.warningPercent),
  };
}

/**
 * Sets the fleet's credit limit (null: none) and warning percent: the only
 * writer of fleets.credit_limit_cents and credit_limit_warning_percent (P3).
 * A start is refused while the exposure is at or above the limit; the check
 * reads the limit under the fleet row lock, so this UPDATE and a start check
 * never interleave. Runs under the same lock (SELECT ... FOR UPDATE): a value
 * left out keeps the locked row's value, so two concurrent requests that each
 * set one value never undo each other. Writes only the keys that differ; a
 * change writes fleet_audit_log `billing_updated` with the changed keys only
 * (P7: a repeated request writes and audits nothing). Null when the fleet does
 * not exist.
 */
export async function setFleetCreditLimit(
  fleetId: string,
  input: { creditLimitCents?: number | null | undefined; warningPercent?: number | undefined },
  ctx: FleetBillingContext,
): Promise<FleetCreditLimitView | null> {
  const result = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        creditLimitCents: fleets.creditLimitCents,
        creditLimitWarningPercent: fleets.creditLimitWarningPercent,
      })
      .from(fleets)
      .where(eq(fleets.id, fleetId))
      .for('update');
    if (current == null) return null;
    const before: Partial<typeof current> = {};
    const after: Partial<typeof current> = {};
    if (
      input.creditLimitCents !== undefined &&
      input.creditLimitCents !== current.creditLimitCents
    ) {
      before.creditLimitCents = current.creditLimitCents;
      after.creditLimitCents = input.creditLimitCents;
    }
    if (
      input.warningPercent !== undefined &&
      input.warningPercent !== current.creditLimitWarningPercent
    ) {
      before.creditLimitWarningPercent = current.creditLimitWarningPercent;
      after.creditLimitWarningPercent = input.warningPercent;
    }
    if (Object.keys(after).length === 0) return { diff: null };
    await tx
      .update(fleets)
      .set({ ...after, updatedAt: new Date() })
      .where(eq(fleets.id, fleetId));
    // The sessions that charge now are held to the new limit too.
    const pushes =
      after.creditLimitCents !== undefined
        ? await applyLimitsToRunningSessions(tx, [
            {
              kind: 'fleet_credit',
              fleetId,
              cents: after.creditLimitCents,
              before: current.creditLimitCents,
            },
          ])
        : [];
    return { diff: { before, after }, pushes };
  });
  if (result == null) return null;
  if (result.diff != null) {
    await writeAudit(
      { table: fleetAuditLog, idColumn: 'fleet_id' },
      {
        entityId: fleetId,
        entityIdSnapshot: fleetId,
        action: 'billing_updated',
        ...ctx.actor,
        before: result.diff.before,
        after: result.diff.after,
      },
      db,
      ctx.log,
    );
    void pushSessionLimits(result.pushes, ctx.log);
  }
  return getFleetCreditLimit(fleetId);
}

/** The six usage limit columns of a fleet (null: no limit; the alert percent is always set). */
export interface FleetUsageLimitValues {
  dailySessionLimit: number | null;
  concurrentSessionLimit: number | null;
  monthlyEnergyLimitKwh: number | null;
  monthlySpendLimitCents: number | null;
  memberMonthlySpendLimitCents: number | null;
  usageAlertPercent: number;
}

/** A fleet usage limit with its use this period; energy in kWh (3 decimals), spend in cents. */
export interface FleetUsageState {
  kind: 'daily_sessions' | 'concurrent_sessions' | 'energy' | 'pool_spend';
  limit: number;
  /** What the period really used. */
  used: number;
}

/** GET and PATCH /v1/fleets/:id/usage-limits. */
export interface FleetUsageLimitsView extends FleetUsageLimitValues {
  usage: FleetUsageState[];
}

const toKwh = (wh: number): number => Math.round(wh) / 1000;

/**
 * The fleet's usage limits and their use (readUsageLimits for the fleet alone:
 * no card, no member), or null when the fleet does not exist.
 */
export async function getFleetUsageLimits(fleetId: string): Promise<FleetUsageLimitsView | null> {
  const [fleet] = await db
    .select({
      dailySessionLimit: fleets.dailySessionLimit,
      concurrentSessionLimit: fleets.concurrentSessionLimit,
      monthlyEnergyLimitKwh: fleets.monthlyEnergyLimitKwh,
      monthlySpendLimitCents: fleets.monthlySpendLimitCents,
      memberMonthlySpendLimitCents: fleets.memberMonthlySpendLimitCents,
      usageAlertPercent: fleets.usageAlertPercent,
    })
    .from(fleets)
    .where(eq(fleets.id, fleetId));
  if (fleet == null) return null;
  const check = await readUsageLimits(client, { tokenId: null, fleetId, driverId: null });
  const usage: FleetUsageState[] = [];
  for (const state of check?.states ?? []) {
    if (state.scope !== 'fleet' || state.kind === 'member_spend') continue;
    usage.push(
      state.kind === 'energy'
        ? { kind: state.kind, limit: toKwh(state.limit), used: toKwh(state.used) }
        : {
            kind: state.kind,
            limit: state.limit,
            used: state.used,
          },
    );
  }
  return { ...fleet, usage };
}

/**
 * Sets the fleet's usage limits (null clears one) and alert percent: the only
 * writer of fleets.daily_session_limit, concurrent_session_limit,
 * monthly_energy_limit_kwh, monthly_spend_limit_cents,
 * member_monthly_spend_limit_cents and usage_alert_percent (P3). Runs under
 * the fleet row lock (SELECT ... FOR UPDATE), the lock the start checks take,
 * so a check never reads a half-written set: a value left out keeps the
 * locked row's value, only the keys that differ are written, and a change
 * writes fleet_audit_log `billing_updated` with the changed keys only (P7: a
 * repeated request writes and audits nothing). A fleet user's change needs
 * its assignment to the fleet, read under the lock. Null when the fleet does
 * not exist or the fleet user is not assigned to it.
 */
export async function setFleetUsageLimits(
  fleetId: string,
  input: { [K in keyof FleetUsageLimitValues]?: FleetUsageLimitValues[K] | undefined },
  ctx: FleetBillingContext & { fleetUserId?: string | undefined },
): Promise<FleetUsageLimitsView | null> {
  const result = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        dailySessionLimit: fleets.dailySessionLimit,
        concurrentSessionLimit: fleets.concurrentSessionLimit,
        monthlyEnergyLimitKwh: fleets.monthlyEnergyLimitKwh,
        monthlySpendLimitCents: fleets.monthlySpendLimitCents,
        memberMonthlySpendLimitCents: fleets.memberMonthlySpendLimitCents,
        usageAlertPercent: fleets.usageAlertPercent,
      })
      .from(fleets)
      .where(eq(fleets.id, fleetId))
      .for('update');
    if (current == null) return null;
    if (ctx.fleetUserId != null) {
      const [assigned] = await tx
        .select({ id: userFleetAssignments.id })
        .from(userFleetAssignments)
        .where(
          and(
            eq(userFleetAssignments.userId, ctx.fleetUserId),
            eq(userFleetAssignments.fleetId, fleetId),
          ),
        )
        .for('share');
      if (assigned == null) return null;
    }
    const before: Partial<FleetUsageLimitValues> = {};
    const after: Partial<FleetUsageLimitValues> = {};
    const keys = Object.keys(current) as (keyof FleetUsageLimitValues)[];
    for (const key of keys) {
      const value = input[key];
      if (value === undefined || value === current[key]) continue;
      Object.assign(before, { [key]: current[key] });
      Object.assign(after, { [key]: value });
    }
    if (Object.keys(after).length === 0) return { diff: null };
    await tx
      .update(fleets)
      .set({ ...after, updatedAt: new Date() })
      .where(eq(fleets.id, fleetId));
    // The sessions that charge now are held to the energy and spending limits too.
    const limits: ChangedLimit[] = [];
    if (after.monthlySpendLimitCents !== undefined) {
      limits.push({
        kind: 'fleet_spend',
        fleetId,
        cents: after.monthlySpendLimitCents,
        before: current.monthlySpendLimitCents,
      });
    }
    if (after.memberMonthlySpendLimitCents !== undefined) {
      limits.push({
        kind: 'member_spend',
        fleetId,
        cents: after.memberMonthlySpendLimitCents,
        before: current.memberMonthlySpendLimitCents,
      });
    }
    if (after.monthlyEnergyLimitKwh !== undefined) {
      limits.push({
        kind: 'fleet_energy',
        fleetId,
        kwh: after.monthlyEnergyLimitKwh,
        before: current.monthlyEnergyLimitKwh,
      });
    }
    const pushes = limits.length > 0 ? await applyLimitsToRunningSessions(tx, limits) : [];
    return { diff: { before, after }, pushes };
  });
  if (result == null) return null;
  if (result.diff != null) {
    await writeAudit(
      { table: fleetAuditLog, idColumn: 'fleet_id' },
      {
        entityId: fleetId,
        entityIdSnapshot: fleetId,
        action: 'billing_updated',
        ...ctx.actor,
        before: result.diff.before,
        after: result.diff.after,
        notes: ctx.fleetUserId != null ? 'Usage limits changed by a fleet manager' : null,
      },
      db,
      ctx.log,
    );
    void pushSessionLimits(result.pushes, ctx.log);
  }
  return getFleetUsageLimits(fleetId);
}

/**
 * Sets a member's opt-out back to card (fleet_drivers.account_billing_opt_out):
 * the only writer of the column (P3). Changes it only when it differs (P7). On
 * a change: fleet_audit_log `member_billing_opt_out_changed` and
 * fleet.AccountBillingChanged when the change moved the driver's billing.
 * Null when the driver is not a member of the fleet.
 */
export async function setMemberBillingOptOut(
  fleetId: string,
  driverId: string,
  optOut: boolean,
  ctx: FleetBillingContext,
) {
  const membership = and(eq(fleetDrivers.fleetId, fleetId), eq(fleetDrivers.driverId, driverId));
  const [updated] = await db
    .update(fleetDrivers)
    .set({ accountBillingOptOut: optOut })
    .where(and(membership, ne(fleetDrivers.accountBillingOptOut, optOut)))
    .returning();
  if (updated == null) {
    const [current] = await db.select().from(fleetDrivers).where(membership);
    return current ?? null;
  }

  await writeAudit(
    { table: fleetAuditLog, idColumn: 'fleet_id' },
    {
      entityId: fleetId,
      entityIdSnapshot: fleetId,
      action: 'member_billing_opt_out_changed',
      ...ctx.actor,
      before: { driverId, accountBillingOptOut: !optOut },
      after: { driverId, accountBillingOptOut: optOut },
    },
    db,
    ctx.log,
  );

  await notifyAccountBillingChange(client, driverId, { kind: 'optOut', fleetId, optOut }, ctx.log);
  return updated;
}

/**
 * After a member joined a fleet: the driver hears it once when the new
 * membership moved their billing (fleet.AccountBillingChanged).
 */
export async function notifyMemberJoined(
  fleetId: string,
  driverId: string,
  log: FastifyBaseLogger,
): Promise<void> {
  await notifyAccountBillingChange(client, driverId, { kind: 'joined', fleetId }, log);
}

/**
 * After a member left a fleet (`removed` is the deleted fleet_drivers row):
 * the driver hears it once when leaving moved their billing. Fail-open (P9).
 */
export async function notifyMemberLeft(
  removed: {
    id: number;
    fleetId: string;
    driverId: string;
    accountBillingOptOut: boolean;
    createdAt: Date;
  },
  log: FastifyBaseLogger,
): Promise<void> {
  const fleet = await getFleet(removed.fleetId);
  if (fleet == null) return;
  await notifyAccountBillingChange(
    client,
    removed.driverId,
    {
      kind: 'left',
      membership: {
        membershipId: removed.id,
        fleetId: removed.fleetId,
        fleetName: fleet.name,
        accountBillingEnabled: fleet.accountBillingEnabled,
        invoiceRecipient: fleet.accountInvoiceRecipient,
        optOut: removed.accountBillingOptOut,
        createdAt: removed.createdAt,
      },
    },
    log,
  );
}

/** Filters of the fleet member list (the member pickers search it). */
export interface FleetDriverFilter {
  search?: string | undefined;
  /** Only active members. */
  active?: boolean | undefined;
}

/**
 * The members of a fleet. A fleet user gets only the name and status of each
 * member: no contact, billing or avatar fields, and its search matches the
 * name only, so it tells nothing about a member's email.
 */
export async function getFleetDrivers(
  fleetId: string,
  page: number,
  limit: number,
  sort: ListSortParams = {},
  reader: FleetReader = ALL_SITES_READER,
  filter: FleetDriverFilter = {},
) {
  const offset = (page - 1) * limit;
  const conditions = [eq(fleetDrivers.fleetId, fleetId)];
  if (filter.active === true) conditions.push(eq(drivers.isActive, true));
  if (filter.search != null && filter.search.trim() !== '') {
    const pattern = `%${escapeLikePattern(filter.search.trim())}%`;
    const byName = [
      ilike(drivers.firstName, pattern),
      ilike(drivers.lastName, pattern),
      sql`(${drivers.firstName} || ' ' || ${drivers.lastName}) ILIKE ${pattern}`,
    ];
    const match = or(
      ...(reader.kind === 'fleets' ? byName : [...byName, ilike(drivers.email, pattern)]),
    );
    if (match != null) conditions.push(match);
  }
  const where = and(...conditions);

  const [data, countRows] = await Promise.all([
    db
      .select({
        id: drivers.id,
        firstName: drivers.firstName,
        lastName: drivers.lastName,
        email: drivers.email,
        phone: drivers.phone,
        isActive: drivers.isActive,
        accountBillingOptOut: fleetDrivers.accountBillingOptOut,
        createdAt: drivers.createdAt,
        ...driverAvatarColumns,
      })
      .from(fleetDrivers)
      .innerJoin(drivers, eq(fleetDrivers.driverId, drivers.id))
      .where(where)
      .orderBy(...driverListSort.orderBy(sort))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(fleetDrivers)
      .innerJoin(drivers, eq(fleetDrivers.driverId, drivers.id))
      .where(where),
  ]);

  const total = countRows[0]?.count ?? 0;
  if (reader.kind === 'fleets') {
    return {
      data: data.map((d) => ({
        id: d.id,
        firstName: d.firstName,
        lastName: d.lastName,
        isActive: d.isActive,
      })),
      total,
    };
  }
  return { data: await withAvatars(data), total };
}

export async function addDriverToFleet(fleetId: string, driverId: string) {
  // Schema enforces (fleet_id, driver_id) uniqueness. ON CONFLICT DO NOTHING
  // means a duplicate add returns no row instead of erroring; the caller
  // surfaces that as a clean 409 instead of a 500 from the unique violation.
  const [record] = await db
    .insert(fleetDrivers)
    .values({ fleetId, driverId })
    .onConflictDoNothing()
    .returning();
  return record ?? null;
}

/**
 * Removes a member from a fleet and, in the same transaction, takes back the
 * fleet's RFID cards the member held (given to no member and suspended, so
 * the fleet can hand them out again).
 */
/** A fleet user lost its assignment to the fleet before its removal of a member ran. */
export class FleetAssignmentLostError extends Error {
  constructor() {
    super('The fleet user is no longer assigned to the fleet');
  }
}

export async function removeDriverFromFleet(
  fleetId: string,
  driverId: string,
  actor: TokenActor = { type: 'system' },
  options: { fleetUserId?: string | undefined } = {},
) {
  const result = await db.transaction(async (tx) => {
    // A fleet user removes members only while it is still assigned to the fleet.
    if (options.fleetUserId != null) {
      const [assignment] = await tx
        .select({ id: userFleetAssignments.id })
        .from(userFleetAssignments)
        .where(
          and(
            eq(userFleetAssignments.userId, options.fleetUserId),
            eq(userFleetAssignments.fleetId, fleetId),
          ),
        )
        .for('share');
      if (assignment == null) throw new FleetAssignmentLostError();
    }
    const [record] = await tx
      .delete(fleetDrivers)
      .where(and(eq(fleetDrivers.fleetId, fleetId), eq(fleetDrivers.driverId, driverId)))
      .returning();
    if (record == null) return null;
    const cards = await releaseMemberFleetCards({ driverId, fleetId }, actor, tx);
    return { record, cards };
  });
  if (result == null) return null;
  await result.cards.afterCommit();
  return result.record;
}

/**
 * The fleet's stations. `siteIds` is the operator's `getUserSiteIds()`: a
 * site-restricted operator sees only the stations at its sites (null: all).
 */
export async function getFleetStations(
  fleetId: string,
  siteIds: string[] | null,
  page: { limit: number; offset: number },
) {
  const where = and(
    eq(fleetStations.fleetId, fleetId),
    isOperatorStation(),
    siteIds != null ? inArray(chargingStations.siteId, siteIds) : undefined,
  );
  const [data, totalRows] = await Promise.all([
    db
      .select({
        id: chargingStations.id,
        stationId: chargingStations.stationId,
        siteId: chargingStations.siteId,
        siteName: sites.name,
        model: chargingStations.model,
        securityProfile: chargingStations.securityProfile,
        ocppProtocol: chargingStations.ocppProtocol,
        status: buildDerivedStatusSubquery(chargingStations.id),
        statusReason: buildStatusReasonSubquery(chargingStations.id),
        onboardingStatus: chargingStations.onboardingStatus,
        connectorCount: sql<number>`COUNT(${connectors.id})::int`,
        connectorTypes: sql<
          string[]
        >`array_agg(DISTINCT ${connectors.connectorType}) FILTER (WHERE ${connectors.connectorType} IS NOT NULL)`,
        isOnline: chargingStations.isOnline,
        lastHeartbeat: chargingStations.lastHeartbeat,
        createdAt: chargingStations.createdAt,
      })
      .from(fleetStations)
      .innerJoin(chargingStations, eq(fleetStations.stationId, chargingStations.id))
      .leftJoin(sites, eq(chargingStations.siteId, sites.id))
      .leftJoin(evses, eq(evses.stationId, chargingStations.id))
      .leftJoin(connectors, eq(connectors.evseId, evses.id))
      .where(where)
      .groupBy(chargingStations.id, sites.name)
      .orderBy(desc(chargingStations.createdAt), desc(chargingStations.id))
      .limit(page.limit)
      .offset(page.offset),
    db
      .select({ count: count() })
      .from(fleetStations)
      .innerJoin(chargingStations, eq(fleetStations.stationId, chargingStations.id))
      .where(where),
  ]);
  return { data, total: totalRows[0]?.count ?? 0 };
}

export async function addStationToFleet(fleetId: string, stationId: string) {
  // Same idempotency guard as addDriverToFleet — schema unique on
  // (fleet_id, station_id), so a duplicate add returns no row.
  const [record] = await db
    .insert(fleetStations)
    .values({ fleetId, stationId })
    .onConflictDoNothing()
    .returning();
  // The fleet's cards scoped to its stations now charge here.
  if (record != null) await markStationLocalAuthListsChanged([stationId]);
  return record ?? null;
}

export async function removeStationFromFleet(fleetId: string, stationId: string) {
  const [record] = await db
    .delete(fleetStations)
    .where(and(eq(fleetStations.fleetId, fleetId), eq(fleetStations.stationId, stationId)))
    .returning();
  // The fleet's cards scoped to its stations no longer charge here.
  if (record != null) await markStationLocalAuthListsChanged([stationId]);
  return record ?? null;
}

/** Which of the fleet's vehicles match the typed text. A fleet user never learns a VIN, so its search leaves it out. */
function vehicleSearch(search: string | undefined, reader: FleetReader): SQL | undefined {
  const text = search?.trim() ?? '';
  if (text === '') return undefined;
  const pattern = `%${escapeLikePattern(text)}%`;
  return or(
    ilike(vehicles.licensePlate, pattern),
    ilike(vehicles.make, pattern),
    ilike(vehicles.model, pattern),
    sql`concat_ws(' ', ${vehicles.make}, ${vehicles.model}) ILIKE ${pattern}`,
    fullNameMatches(drivers.firstName, drivers.lastName, pattern),
    reader.kind === 'fleets' ? undefined : ilike(vehicles.vin, pattern),
  );
}

/** The vehicles of the fleet's members. A fleet user gets no VIN. */
export async function getFleetVehicles(
  fleetId: string,
  page: number,
  limit: number,
  sort: ListSortParams = {},
  reader: FleetReader = ALL_SITES_READER,
  filter: { search?: string | undefined } = {},
) {
  const offset = (page - 1) * limit;
  const where = and(eq(fleetDrivers.fleetId, fleetId), vehicleSearch(filter.search, reader));

  const [data, countRows] = await Promise.all([
    db
      .select({
        id: vehicles.id,
        driverId: vehicles.driverId,
        driverName: sql<string>`${drivers.firstName} || ' ' || ${drivers.lastName}`,
        make: vehicles.make,
        model: vehicles.model,
        year: vehicles.year,
        vin: vehicles.vin,
        licensePlate: vehicles.licensePlate,
      })
      .from(fleetDrivers)
      .innerJoin(drivers, eq(fleetDrivers.driverId, drivers.id))
      .innerJoin(vehicles, eq(vehicles.driverId, drivers.id))
      .where(where)
      .orderBy(...vehicleListSort.orderBy(sort))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(fleetDrivers)
      .innerJoin(drivers, eq(fleetDrivers.driverId, drivers.id))
      .innerJoin(vehicles, eq(vehicles.driverId, drivers.id))
      .where(where),
  ]);

  const total = countRows[0]?.count ?? 0;
  if (reader.kind === 'fleets') return { data: data.map((v) => withoutKeys(v, ['vin'])), total };
  return { data, total };
}

export async function searchAvailableVehicles(fleetId: string, search: string, limit: number) {
  const fleetDriverSubquery = sql`SELECT driver_id FROM fleet_drivers WHERE fleet_id = ${fleetId}`;
  const pattern = `%${escapeLikePattern(search)}%`;

  return db
    .select({
      id: vehicles.id,
      driverId: vehicles.driverId,
      driverName: sql<string>`${drivers.firstName} || ' ' || ${drivers.lastName}`,
      make: vehicles.make,
      model: vehicles.model,
      year: vehicles.year,
      vin: vehicles.vin,
      licensePlate: vehicles.licensePlate,
    })
    .from(vehicles)
    .innerJoin(drivers, eq(vehicles.driverId, drivers.id))
    .where(
      and(
        sql`${vehicles.driverId} NOT IN (${fleetDriverSubquery})`,
        or(
          ilike(vehicles.make, pattern),
          ilike(vehicles.model, pattern),
          ilike(vehicles.vin, pattern),
          ilike(vehicles.licensePlate, pattern),
          ilike(drivers.firstName, pattern),
          ilike(drivers.lastName, pattern),
          fullNameMatches(drivers.firstName, drivers.lastName, pattern),
        ),
      ),
    )
    .orderBy(drivers.firstName)
    .limit(limit);
}

/**
 * The sessions of a fleet. An operator sees the sessions of the fleet's drivers since they
 * joined, those billed to the fleet and those of the fleet's RFID cards
 * (`operatorFleetSessionCondition`), at its sites (`siteIds` null keeps every site).
 * A fleet user sees the sessions billed to the fleet on account and not passed
 * on to a member, at every site. The same scope applies to the fleet metrics and
 * energy history.
 */
function fleetSessionFilter(fleetId: string, reader: FleetReader) {
  if (reader.kind === 'fleets') {
    return and(fleetPaidSessionCondition([fleetId]), inOperatorStation(chargingSessions.stationId));
  }
  return and(
    operatorFleetSessionCondition([fleetId]),
    inOperatorStation(chargingSessions.stationId),
    reader.siteIds != null ? sessionsAtSites(reader.siteIds) : undefined,
  );
}

/** The optional filters of the fleet session list and its export. */
export interface FleetSessionFilters {
  /** Sessions started at or after this time. */
  from?: Date | null;
  /** Sessions started at or before this time. */
  to?: Date | null;
  /** Sessions started on these days, in the time zone of their site. */
  days?: StartDays | null;
  /** Sessions of this member of the fleet (a driver who is not a member lists nothing). */
  driverId?: string | undefined;
  /** Sessions with this RFID card of the fleet (another card lists nothing). */
  tokenId?: string | undefined;
}

/** The filter conditions on top of the reader's fleet session scope. */
export function fleetSessionFilterConditions(fleetId: string, filters: FleetSessionFilters) {
  return and(
    filters.from != null ? gte(chargingSessions.startedAt, filters.from) : undefined,
    filters.to != null ? sql`${chargingSessions.startedAt} <= ${filters.to}` : undefined,
    startedOnDays(filters.days ?? null),
    filters.driverId != null
      ? and(
          eq(chargingSessions.driverId, filters.driverId),
          sql`exists (select 1 from fleet_drivers where fleet_id = ${fleetId} and driver_id = ${filters.driverId})`,
        )
      : undefined,
    filters.tokenId != null
      ? and(
          eq(chargingSessions.tokenId, filters.tokenId),
          sql`exists (select 1 from driver_tokens where id = ${filters.tokenId} and fleet_id = ${fleetId})`,
        )
      : undefined,
  );
}

/** The name of a session's driver, null for an erased one. */
const sessionDriverNameSql = sql<
  string | null
>`case when ${drivers.erasedAt} is not null then null else nullif(trim(concat_ws(' ', ${drivers.firstName}, ${drivers.lastName})), '') end`;

/** The label of the session's RFID card when the fleet owns it, else null. */
function fleetCardLabelSql(fleetId: string): SQL<string | null> {
  return sql<
    string | null
  >`case when ${driverTokens.fleetId} = ${fleetId} then ${driverTokens.label} else null end`;
}

export async function getFleetSessions(
  fleetId: string,
  page: number,
  limit: number,
  reader: FleetReader,
  sortParams: ListSortParams = {},
  filters: FleetSessionFilters = {},
  readsSessions = false,
) {
  const offset = (page - 1) * limit;
  const driverFilter = and(
    fleetSessionFilter(fleetId, reader),
    fleetSessionFilterConditions(fleetId, filters),
  );

  const currency = await getCompanyCurrency();
  const [rows, countRows] = await Promise.all([
    db
      .select({
        id: chargingSessions.id,
        stationId: chargingSessions.stationId,
        stationName: chargingStations.stationId,
        siteName: sites.name,
        siteTimezone: sites.timezone,
        ...sessionChargingPointColumns,
        ...sessionVehicleColumns,
        transactionId: chargingSessions.transactionId,
        status: chargingSessions.status,
        startedAt: chargingSessions.startedAt,
        endedAt: chargingSessions.endedAt,
        idleStartedAt: chargingSessions.idleStartedAt,
        co2AvoidedKg: chargingSessions.co2AvoidedKg,
        stoppedReason: chargingSessions.stoppedReason,
        // An erased member keeps no name; a member's own card label is the member's.
        driverId: chargingSessions.driverId,
        driverName: sessionDriverNameSql,
        driverErased: sql<boolean>`(${drivers.erasedAt} is not null)`,
        cardLabel: fleetCardLabelSql(fleetId),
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
      .leftJoin(driverTokens, eq(chargingSessions.tokenId, driverTokens.id))
      .leftJoin(sessionEvse, sessionEvseJoin)
      .leftJoin(sessionUnit, sessionUnitJoin)
      .leftJoin(sessionConnector, sessionConnectorJoin)
      .where(driverFilter)
      .orderBy(...fleetSessionListSort.orderBy(sortParams))
      .limit(limit)
      .offset(offset),
    db
      .select({
        count: sql<number>`count(*)::int`,
        energyWh: sql<number>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric), 0)::float8`,
        costCents: sql<number>`coalesce(sum(coalesce(${chargingSessions.finalCostCents}, ${chargingSessions.currentCostCents}, 0)) filter (where upper(${sessionCurrencySql()}) = ${currency}), 0)::float8`,
      })
      .from(chargingSessions)
      .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
      .where(driverFilter),
  ]);

  const [counted] = countRows;
  const total = counted?.count ?? 0;
  const energyWh = counted?.energyWh ?? 0;
  if (reader.kind === 'fleets') {
    return {
      data: rows.map((row) =>
        // Never the vehicle: its name can be a license plate and its captured id a VIN.
        fleetUserSessionRow(withVehicleFor(false, row), reader.paymentsRead),
      ),
      total,
      // Every row of the filters, in the company currency.
      sums: {
        energyWh,
        ...(reader.paymentsRead ? { costCents: counted?.costCents ?? 0, currency } : {}),
      },
    };
  }
  return {
    data: rows.map((row) => withoutKeys(withVehicleFor(readsSessions, row), ['stoppedReason'])),
    total,
  };
}

/**
 * The rows of a fleet session export: the fleet session list of the reader
 * with its filters, newest first. A fleet user's rows carry no RFID card value
 * and no OCPP transaction id; the driver is a name only.
 */
export async function listFleetSessionsForExport(
  fleetId: string,
  reader: FleetReader,
  range: SessionExportRange,
  filters: Pick<FleetSessionFilters, 'days' | 'driverId' | 'tokenId'>,
) {
  const scope = and(
    fleetSessionFilter(fleetId, reader),
    fleetSessionFilterConditions(fleetId, filters),
  );
  const found = await db
    .select({
      id: chargingSessions.id,
      status: chargingSessions.status,
      startedAt: chargingSessions.startedAt,
      endedAt: chargingSessions.endedAt,
      energyDeliveredWh: chargingSessions.energyDeliveredWh,
      siteName: sites.name,
      stationName: chargingStations.stationId,
      ...sessionChargingPointColumns,
      // An erased member keeps no name: the rows say only that the driver was erased.
      driverName: sql<
        string | null
      >`case when ${drivers.erasedAt} is not null then null else nullif(trim(concat_ws(' ', ${drivers.firstName}, ${drivers.lastName})), '') end`,
      driverErased: sql<boolean>`(${drivers.erasedAt} is not null)`,
      cardLabel: sql<
        string | null
      >`case when ${driverTokens.fleetId} = ${fleetId} then ${driverTokens.label} else null end`,
      idToken: driverTokens.idToken,
      transactionId: chargingSessions.transactionId,
      currentCostCents: chargingSessions.currentCostCents,
      finalCostCents: chargingSessions.finalCostCents,
      currency: sessionCurrencySql(),
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
    .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
    .leftJoin(drivers, eq(chargingSessions.driverId, drivers.id))
    .leftJoin(driverTokens, eq(chargingSessions.tokenId, driverTokens.id))
    .leftJoin(sessionEvse, sessionEvseJoin)
    .leftJoin(sessionUnit, sessionUnitJoin)
    .leftJoin(sessionConnector, sessionConnectorJoin)
    .where(and(scope, exportRangeCondition(range)))
    .orderBy(desc(chargingSessions.startedAt), desc(chargingSessions.id))
    .limit(SESSION_EXPORT_MAX_ROWS + 1);
  const { rows, cut } = limitExportRows(found);
  const [older] = range.defaultFrom
    ? await db
        .select({ id: chargingSessions.id })
        .from(chargingSessions)
        .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
        .where(and(scope, beforeExportRange(range)))
        .limit(1)
    : [];
  return {
    rows:
      reader.kind === 'fleets'
        ? rows.map((row) => ({ ...row, idToken: null, transactionId: null }))
        : rows,
    limited: exportLimits({ days: older != null, rows: cut }),
  };
}

export async function getFleetMetrics(fleetId: string, months: number, reader: FleetReader) {
  const since = new Date();
  since.setMonth(since.getMonth() - months);

  const driverFilter = fleetSessionFilter(fleetId, reader);

  // Three independent aggregations — fan them in parallel so the metrics
  // endpoint is bounded by the slowest query, not the sum.
  const [[sessionStats], [driverStats], [vehicleStats]] = await Promise.all([
    db
      .select({
        totalSessions: count(),
        completedSessions: sql<number>`count(*) filter (where ${chargingSessions.status} = 'completed')`,
        faultedSessions: sql<number>`count(*) filter (where ${chargingSessions.status} = 'faulted')`,
        endedSessions: endedSessionCountSql,
        totalEnergyWh: sql<number>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric), 0)`,
        avgDurationMinutes: sql<number>`coalesce(avg(extract(epoch from (${chargingSessions.endedAt} - ${chargingSessions.startedAt})) / 60) filter (where ${chargingSessions.endedAt} is not null), 0)`,
        activeDrivers: sql<number>`count(distinct ${chargingSessions.driverId})`,
      })
      .from(chargingSessions)
      .where(and(driverFilter, gte(chargingSessions.startedAt, since))),
    db
      .select({
        totalDrivers: count(),
      })
      .from(fleetDrivers)
      .where(eq(fleetDrivers.fleetId, fleetId)),
    db
      .select({
        totalVehicles: sql<number>`count(*)::int`,
      })
      .from(fleetDrivers)
      .innerJoin(vehicles, eq(vehicles.driverId, fleetDrivers.driverId))
      .where(eq(fleetDrivers.fleetId, fleetId)),
  ]);

  const total = sessionStats?.totalSessions ?? 0;
  const completed = sessionStats?.completedSessions ?? 0;

  return {
    totalSessions: total,
    completedSessions: completed,
    faultedSessions: sessionStats?.faultedSessions ?? 0,
    endedSessions: sessionStats?.endedSessions ?? 0,
    sessionSuccessPercent: sessionSuccessPercent(completed, sessionStats?.endedSessions ?? 0),
    totalEnergyWh: sessionStats?.totalEnergyWh ?? 0,
    avgSessionDurationMinutes: Math.round(sessionStats?.avgDurationMinutes ?? 0),
    activeDrivers: sessionStats?.activeDrivers ?? 0,
    totalDrivers: driverStats?.totalDrivers ?? 0,
    totalVehicles: vehicleStats?.totalVehicles ?? 0,
    periodMonths: months,
  };
}

export async function getFleetEnergyHistory(fleetId: string, days: number, reader: FleetReader) {
  const timeZone = await getSystemTimezone();
  const { since, dates } = resolveCalendarRange({ days: String(days) }, timeZone);

  const driverFilter = fleetSessionFilter(fleetId, reader);

  const rows = await db
    .select({
      date: sql<string>`date_trunc('day', ${chargingSessions.startedAt} AT TIME ZONE ${timeZone})::date::text`,
      energyWh: sql<string>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric), 0)`,
    })
    .from(chargingSessions)
    .where(and(driverFilter, gte(chargingSessions.startedAt, since)))
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  const charged = rows.map((r) => ({ date: r.date, energyWh: Number(r.energyWh) }));
  return fillDates(dates, charged, (date) => ({ date, energyWh: 0 }));
}

export async function getFleetPricingGroup(fleetId: string) {
  const rows = await db
    .select({
      id: pricingGroups.id,
      name: pricingGroups.name,
      description: pricingGroups.description,
      isDefault: pricingGroups.isDefault,
      tariffCount: sql<number>`(select count(*)::int from tariffs where tariffs.pricing_group_id = ${pricingGroups.id})`,
    })
    .from(pricingGroupFleets)
    .innerJoin(pricingGroups, eq(pricingGroupFleets.pricingGroupId, pricingGroups.id))
    .where(eq(pricingGroupFleets.fleetId, fleetId))
    .limit(1);
  return rows[0] ?? null;
}

export async function addPricingGroupToFleet(fleetId: string, pricingGroupId: string) {
  const [record] = await db
    .insert(pricingGroupFleets)
    .values({ fleetId, pricingGroupId })
    .onConflictDoUpdate({
      target: [pricingGroupFleets.fleetId],
      set: { pricingGroupId, createdAt: new Date() },
    })
    .returning();
  return record;
}

export async function removePricingGroupFromFleet(fleetId: string, pricingGroupId: string) {
  const [record] = await db
    .delete(pricingGroupFleets)
    .where(
      and(
        eq(pricingGroupFleets.fleetId, fleetId),
        eq(pricingGroupFleets.pricingGroupId, pricingGroupId),
      ),
    )
    .returning();
  return record ?? null;
}

/**
 * A session row as a fleet user reads it: no OCPP transaction id, no driver id
 * (a fleet user has no driver page), and the cost only with payments:read.
 */
function fleetUserSessionRow<T extends object>(row: T, paymentsRead: boolean): Partial<T> {
  return withoutKeys(row, ['transactionId', 'driverId', ...(paymentsRead ? [] : COST_KEYS)]);
}

const COST_KEYS = ['currentCostCents', 'finalCostCents', 'currency'] as const;

/** A copy of a row without some of its fields. */
function withoutKeys<T extends object>(row: T, keys: readonly string[]): Partial<T> {
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => !keys.includes(key)),
  ) as Partial<T>;
}

/**
 * One session of the fleet session list, in a reduced view: where, when, how
 * much energy, the driver's name and the label of a card the fleet owns, and
 * the cost only with `includeCost`. Never the RFID value, a payment record,
 * meter values or OCPP data. Null when the session is not in the reader's
 * fleet session list.
 */
export async function getFleetSession(
  fleetId: string,
  sessionId: string,
  reader: FleetReader,
  includeCost: boolean,
) {
  const [row] = await db
    .select({
      id: chargingSessions.id,
      status: chargingSessions.status,
      startedAt: chargingSessions.startedAt,
      endedAt: chargingSessions.endedAt,
      energyDeliveredWh: chargingSessions.energyDeliveredWh,
      siteName: sites.name,
      siteTimezone: sites.timezone,
      stationName: chargingStations.stationId,
      ...sessionChargingPointColumns,
      stoppedReason: chargingSessions.stoppedReason,
      // An erased member keeps no name: the rows say only that the driver was erased.
      driverName: sessionDriverNameSql,
      driverErased: sql<boolean>`(${drivers.erasedAt} is not null)`,
      // The label of a member's own card is the member's: only a fleet card's shows.
      cardLabel: fleetCardLabelSql(fleetId),
      costBreakdown: chargingSessions.costBreakdown,
      tariffId: chargingSessions.tariffId,
      currentCostCents: chargingSessions.currentCostCents,
      finalCostCents: chargingSessions.finalCostCents,
      currency: sessionCurrencySql(),
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
    .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
    .leftJoin(drivers, eq(chargingSessions.driverId, drivers.id))
    .leftJoin(driverTokens, eq(chargingSessions.tokenId, driverTokens.id))
    .leftJoin(sessionEvse, sessionEvseJoin)
    .leftJoin(sessionUnit, sessionUnitJoin)
    .leftJoin(sessionConnector, sessionConnectorJoin)
    .where(and(eq(chargingSessions.id, sessionId), fleetSessionFilter(fleetId, reader)));
  if (row == null) return null;
  const { costBreakdown, tariffId, ...session } = row;
  if (!includeCost) return withoutKeys(session, COST_KEYS);
  // The parts of the cost and the prices it was made with; no pricing group or tariff name.
  const cost = await sessionCostDetail({ ...session, costBreakdown, tariffId });
  return {
    ...session,
    cost: withoutKeys(cost, ['tariffs']),
    prices: await sessionPrices(session.id),
  };
}
