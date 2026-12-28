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

export const rebillStatusField = z
  .enum(SESSION_REBILL_STATUSES)
  .nullable()
  .describe(
    'Operator re-bill of a session the CSMS gave up ending: in_progress, billed, or manual (to be billed outside the platform); null when never re-billed',
  );

export const sessionBillingColumns = {
  checkBilling: sql<boolean>`(${chargingSessions.implausible} IS NOT NULL AND ${chargingSessions.implausibleCheckedAt} IS NULL)`,
  rebillStatus: chargingSessions.rebillStatus,
};

export const sessionBillingShape = {
  checkBilling: z
    .boolean()
    .describe(
      'True while an operator should check the billing: the station sent times or energy that cannot be right (or more power than the connector is rated for), and nobody marked the session as checked',
    ),
  rebillStatus: rebillStatusField,
};
