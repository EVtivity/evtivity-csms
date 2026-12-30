// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The vehicle and the billing badges of a session list. `GET /v1/sessions` and
// `GET /v1/sites/:id/sessions` share them, because the CSMS draws both with one table.

import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { chargingSessions, SESSION_REBILL_STATUSES } from '@evtivity/database';
import { sessionVehicleNameSql } from './sorts/all-sessions-list-sort.js';
import { sessionVehicleCaptureItem } from './vehicle-response.js';

/** The captured vehicle id of a session row, or null. */
export function sessionVehicleCapture(row: {
  vehicleIdValue: string | null;
  vehicleIdType: string | null;
  vehicleIdSource: string | null;
}): { value: string; type: string; source: string } | null {
  return row.vehicleIdValue != null && row.vehicleIdType != null && row.vehicleIdSource != null
    ? { value: row.vehicleIdValue, type: row.vehicleIdType, source: row.vehicleIdSource }
    : null;
}

/** The vehicle columns; the query joins `vehicles`, and `withVehicleCapture` maps the row. */
export const sessionVehicleColumns = {
  vehicleId: chargingSessions.vehicleId,
  vehicleName: sessionVehicleNameSql,
  vehicleIdValue: chargingSessions.vehicleIdValue,
  vehicleIdType: chargingSessions.vehicleIdType,
  vehicleIdSource: chargingSessions.vehicleIdSource,
  autocharge: chargingSessions.autocharge,
};

export function withVehicleCapture<
  T extends {
    vehicleIdValue: string | null;
    vehicleIdType: string | null;
    vehicleIdSource: string | null;
  },
>({ vehicleIdValue, vehicleIdType, vehicleIdSource, ...row }: T) {
  return {
    ...row,
    vehicleCapture: sessionVehicleCapture({ vehicleIdValue, vehicleIdType, vehicleIdSource }),
  };
}

export const sessionVehicleShape = {
  vehicleId: z.string().nullable().describe('Vehicle linked to the session'),
  vehicleName: z
    .string()
    .nullable()
    .describe(
      'Linked vehicle: year, make and model, else its license plate. A vehicle deleted since keeps the name it had',
    ),
  vehicleCapture: sessionVehicleCaptureItem,
  autocharge: z
    .boolean()
    .describe('The session was authorized by an Autocharge vehicle (charge by plugging in)'),
};

/** The same fields for a list that leaves them out without `sessions:read`. */
export const optionalSessionVehicleShape = z.object(sessionVehicleShape).partial().shape;

/** A row with its vehicle for a reader with `sessions:read`, else without any of it. */
export function withVehicleFor<
  T extends {
    vehicleId: string | null;
    vehicleName: string | null;
    autocharge: boolean;
    vehicleIdValue: string | null;
    vehicleIdType: string | null;
    vehicleIdSource: string | null;
  },
>(readsSessions: boolean, row: T) {
  const { vehicleId, vehicleName, autocharge, vehicleCapture, ...rest } = withVehicleCapture(row);
  return readsSessions ? { ...rest, vehicleId, vehicleName, autocharge, vehicleCapture } : rest;
}

export const rebillStatusField = z
  .enum(SESSION_REBILL_STATUSES)
  .nullable()
  .describe(
    'Operator re-bill of a session the CSMS gave up ending: in_progress, billed, or manual (to be billed outside the platform); null when never re-billed, and without payments:read',
  );

/**
 * A re-billed session that waits for billing outside the platform: left to manual billing and
 * on no invoice. The one condition of the badge and of the `manual_billing` filter.
 */
export const manualBillingSql = sql<boolean>`(${chargingSessions.rebillStatus} IS NOT NULL AND ${chargingSessions.rebillStatus} = 'manual' AND ${chargingSessions.invoiceId} IS NULL)`;

export const sessionBillingColumns = {
  checkBilling: sql<boolean>`(${chargingSessions.implausible} IS NOT NULL AND ${chargingSessions.implausibleCheckedAt} IS NULL)`,
  rebillStatus: chargingSessions.rebillStatus,
  manualBilling: manualBillingSql,
};

export const sessionBillingShape = {
  checkBilling: z
    .boolean()
    .describe(
      'True while an operator should check the billing: the station sent times or energy that cannot be right (or more power than the connector is rated for), and nobody marked the session as checked',
    ),
  rebillStatus: rebillStatusField,
  manualBilling: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      'True while the session waits for billing outside the platform: rebillStatus manual and on no invoice; null without payments:read',
    ),
};

/** A row for a reader without `payments:read`: the re-bill tells how a session was paid. */
export function withBillingFor<T extends object>(readsPayments: boolean, row: T) {
  return readsPayments ? row : { ...row, rebillStatus: null, manualBilling: null };
}
