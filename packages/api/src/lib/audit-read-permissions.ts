// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';
import type { Permission } from '@evtivity/lib';
import type { AuditEntityType } from '@evtivity/database';
import { requestHasPermission, requestReachesStationData } from '../middleware/rbac.js';

/**
 * The read permission an audit entity type needs on top of `audit:read`:
 * its history holds what the resource's own routes show only with that permission. A type not listed follows
 * `audit:read` and the site scope alone. AI conversation rows are further
 * limited to the conversation's owner in the audit routes
 * (`auditReaderCondition`), as the conversation routes are.
 */
export const AUDIT_READ_PERMISSION: Readonly<Partial<Record<AuditEntityType, Permission>>> = {
  setting: 'settings.system:read',
  user: 'users:read',
  role: 'users:read',
  api_key: 'users:read',
  payment: 'payments:read',
  invoice: 'invoices:read',
  received_payment: 'payments:read',
  driver: 'drivers:read',
  token: 'tokens:read',
  // Fleet billing rows hold the credit limit
  // and billing mode (payments:read on the fleet routes), vehicle rows the VIN
  // and Autocharge ids (drivers:read), schedule rows the recipients.
  fleet: 'payments:read',
  vehicle: 'drivers:read',
  report_schedule: 'reports:read',
  // Terminal rows name the stations and the operator payments on them.
  payment_terminal: 'paymentTerminals:read',
  // Departure rows name fleet vehicles and their routes (fleets:read on the departure routes).
  vehicle_departure: 'fleets:read',
  // Depot system rows name its depots, its sign-in locks and request counts.
  depot_system: 'settings.integrations:read',
  // Template rows name the template revisions and the default changes.
  invoice_template: 'settings.invoiceTemplates:read',
  // Legal document rows name the published versions and the requirement changes.
  legal_document: 'legalDocuments:read',
  // Each type below holds what its resource's routes show only with their read
  // permission: session rows the final cost
  // and the stop reason, pricing rows the prices, support case rows the case
  // text, partner rows the roaming credentials' changes.
  session: 'sessions:read',
  reservation: 'reservations:read',
  tariff: 'pricing:read',
  pricing_group: 'pricing:read',
  pricing_assignment: 'pricing:read',
  holiday: 'pricing:read',
  support_case: 'support:read',
  ocpi_partner: 'roaming:read',
  certificate: 'certificates:read',
  smart_charging_template: 'smartCharging:read',
  config_template: 'settings.stationConfig:read',
  firmware_campaign: 'settings.firmware:read',
  maintenance_event: 'maintenance:read',
  ai_insight: 'aiInsights:read',
  ai_proposal: 'aiInsights:read',
  notification_template: 'notifications:read',
  station_message_template: 'settings.integrations:read',
  sim: 'sims:read',
};

/** The fields of a site row that need a permission of their own, and which. */
const SITE_ROW_FIELDS: ReadonlyArray<{ field: string; permission: Permission }> = [
  // The driver whose cards an automatic site simulation charges with, as its route shows it.
  { field: 'driverId', permission: 'drivers:read' },
  // The totals before and after the stored electricity costs were replaced: money, as in the
  // metrics of the site.
  { field: 'electricityCostCents', permission: 'payments:read' },
];

/**
 * Leaves the fields of `SITE_ROW_FIELDS` the caller may not read out of the before and
 * after of the site rows; the rest of the row stays.
 */
export async function hideSiteRowFields<
  T extends { entityType: string; before: unknown; after: unknown },
>(request: FastifyRequest, rows: T[]): Promise<T[]> {
  if (!rows.some((r) => r.entityType === 'site')) return rows;
  const hidden = new Set<string>();
  for (const { field, permission } of SITE_ROW_FIELDS) {
    if (!(await requestHasPermission(request, permission))) hidden.add(field);
  }
  if (hidden.size === 0) return rows;
  const strip = (value: unknown): unknown =>
    value == null || typeof value !== 'object' || Array.isArray(value)
      ? value
      : Object.fromEntries(Object.entries(value).filter(([key]) => !hidden.has(key)));
  return rows.map((r) =>
    r.entityType === 'site' ? { ...r, before: strip(r.before), after: strip(r.after) } : r,
  );
}

/**
 * Audit entity types whose history is station side data with no read permission of
 * their own: refused to a role whose ceiling holds no station data (the Finance
 * Manager), as its station reports are; every other caller follows `audit:read`.
 */
export const STATION_SIDE_AUDIT_TYPES: readonly AuditEntityType[] = [
  'site',
  'station',
  'station_image',
  'local_auth_list',
  'event_alert_rule',
];

/**
 * The audit entity types of `types` the request may read: each needs its
 * resource read permission (`requestHasPermission`, so an API key's scope
 * applies) and, for a station side type, a role ceiling that reaches station
 * data. Answered with one permission check per distinct permission.
 */
export async function readableAuditTypes(
  request: FastifyRequest,
  types: readonly AuditEntityType[],
): Promise<AuditEntityType[]> {
  const needed = [...new Set(types.map((t) => AUDIT_READ_PERMISSION[t]).filter((p) => p != null))];
  const held = new Map<Permission, boolean>();
  await Promise.all(
    needed.map(async (permission) => {
      held.set(permission, await requestHasPermission(request, permission));
    }),
  );
  const stationSide = types.some((t) => STATION_SIDE_AUDIT_TYPES.includes(t))
    ? await requestReachesStationData(request)
    : true;
  return types.filter((t) => {
    if (!stationSide && STATION_SIDE_AUDIT_TYPES.includes(t)) return false;
    const permission = AUDIT_READ_PERMISSION[t];
    return permission == null || held.get(permission) === true;
  });
}
