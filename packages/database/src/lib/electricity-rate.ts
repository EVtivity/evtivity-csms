// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq } from 'drizzle-orm';
import type postgres from 'postgres';
import { computeSessionElectricityCost, electricityRateChanges } from '@evtivity/lib';
import type {
  ElectricityRatePeriod,
  ElectricityRatePeriodRestrictions,
  SessionElectricityCost,
} from '@evtivity/lib';
import { db } from '../config.js';
import { siteElectricityRatePeriods } from '../schema/assets.js';
import { sessionEnergyReadings } from './session-measurement.js';

/**
 * A site's electricity rate periods, read from the database each time: the API
 * saves them and other processes price with them, so a copy kept in a process
 * would price a session with rates that are no longer in force. Throws on a DB
 * error.
 */
export async function loadElectricityRatePeriodsForSite(
  siteId: string,
  database: Pick<typeof db, 'select'> = db,
): Promise<ElectricityRatePeriod[]> {
  const rows = await database
    .select()
    .from(siteElectricityRatePeriods)
    .where(eq(siteElectricityRatePeriods.siteId, siteId));
  return rows.map((row) => ({
    id: row.id,
    siteId: row.siteId,
    name: row.name,
    ratePerKwh: row.ratePerKwh,
    restrictions: row.restrictions as ElectricityRatePeriodRestrictions | null,
    priority: row.priority,
    isDefault: row.isDefault,
  }));
}

/**
 * The electricity cost of an ended session (computeSessionElectricityCost), with
 * its energy readings read only when the rate changed while it charged.
 * `readingsSince`, for a cost that replaces a stored one: no cost (`no_readings`)
 * for a session over a rate change that started before it (part of its readings
 * may be pruned) or has no reading in between, so a stored cost is never replaced
 * by a guess. Null: readings are kept forever.
 */
export async function sessionElectricityCost(
  sql: postgres.Sql,
  session: {
    id: string;
    startedAt: Date | null;
    endedAt: Date;
    energyWh: number;
    timezone: string | null | undefined;
  },
  periods: ElectricityRatePeriod[],
  options: { readingsSince?: Date | null } = {},
): Promise<SessionElectricityCost> {
  const { startedAt, endedAt, energyWh, timezone } = session;
  const changes =
    energyWh > 0 &&
    startedAt != null &&
    electricityRateChanges(periods, startedAt, endedAt, timezone);
  const readings = changes ? await sessionEnergyReadings(sql, session.id) : [];
  if (
    changes &&
    options.readingsSince !== undefined &&
    ((options.readingsSince != null && startedAt < options.readingsSince) ||
      !readings.some((r) => r.at > startedAt && r.at < endedAt))
  ) {
    return { costCents: null, reason: 'no_readings' };
  }
  return computeSessionElectricityCost({
    periods,
    startedAt,
    endedAt,
    energyWh,
    timezone,
    readings,
  });
}
