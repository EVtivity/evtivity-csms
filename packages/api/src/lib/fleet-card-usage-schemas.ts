// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import {
  FLEET_CARD_CHARGE_SCOPES,
  FLEET_CARD_CHARGE_SITES_MAX,
  USAGE_LIMIT_BOUNDS,
} from '@evtivity/lib/fleet-usage-limits';
import { ID_PARAMS } from './id-validation.js';

const limit = (bounds: { min: number; max: number }, text: string) =>
  z
    .number()
    .int()
    .min(bounds.min)
    .max(bounds.max)
    .nullable()
    .optional()
    .describe(`${text} (${String(bounds.min)} to ${String(bounds.max)}); null for no limit`);

/** Request fields of a fleet card's charge scope, sites and usage limits. */
export const cardUsageBodyFields = {
  chargeScope: z
    .enum(FLEET_CARD_CHARGE_SCOPES)
    .optional()
    .describe(
      'Where the card may charge: network (every station, the default), fleet_stations (the stations of its fleet) or sites (the sites in chargeSiteIds). Only a card with a fleet takes a scope other than network (400 VALIDATION_ERROR, details.field chargeScope)',
    ),
  chargeSiteIds: z
    .array(ID_PARAMS.siteId)
    .max(FLEET_CARD_CHARGE_SITES_MAX)
    .optional()
    .describe(
      `The sites of scope sites, 1 to ${String(FLEET_CARD_CHARGE_SITES_MAX)}; replaces the card's sites. Another scope takes none. A fleet user names only sites that hold a station of the fleet. A site that cannot be chosen answers 400 VALIDATION_ERROR (details.field chargeSiteIds)`,
    ),
  dailySessionLimit: limit(
    USAGE_LIMIT_BOUNDS.cardDailySessions,
    'Most sessions the card may start in one calendar day of the system timezone, fleet cards only',
  ),
  concurrentSessionLimit: limit(
    USAGE_LIMIT_BOUNDS.cardConcurrentSessions,
    'Sessions at once: most charging sessions the card may run at the same time, any card. Null uses the company setting rfid.sessionsAtOncePerCard. A prepaid card always runs one',
  ),
  monthlyEnergyLimitKwh: limit(
    USAGE_LIMIT_BOUNDS.cardMonthlyEnergyKwh,
    'Most energy in kWh the card may charge in one calendar month of the system timezone, fleet cards only',
  ),
};

/** Response fields of a fleet card's charge scope, sites and usage limits. */
export const cardUsageResponseFields = {
  chargeScope: z
    .enum(FLEET_CARD_CHARGE_SCOPES)
    .describe('Where the card may charge: network, fleet_stations or sites'),
  chargeSiteIds: z.array(z.string()).describe('The sites of scope sites, empty for another scope'),
  dailySessionLimit: z
    .number()
    .nullable()
    .describe('Most sessions per calendar day, null for none'),
  concurrentSessionLimit: z
    .number()
    .nullable()
    .describe('Sessions at once of the card, null for the company setting'),
  monthlyEnergyLimitKwh: z
    .number()
    .nullable()
    .describe('Most kWh per calendar month, null for none'),
};

/** The usage fields a request sent, without the ones it left out. */
export function sentCardUsageFields(body: {
  chargeScope?: (typeof FLEET_CARD_CHARGE_SCOPES)[number] | undefined;
  chargeSiteIds?: string[] | undefined;
  dailySessionLimit?: number | null | undefined;
  concurrentSessionLimit?: number | null | undefined;
  monthlyEnergyLimitKwh?: number | null | undefined;
}) {
  return {
    ...(body.chargeScope !== undefined ? { chargeScope: body.chargeScope } : {}),
    ...(body.chargeSiteIds !== undefined ? { chargeSiteIds: body.chargeSiteIds } : {}),
    ...(body.dailySessionLimit !== undefined ? { dailySessionLimit: body.dailySessionLimit } : {}),
    ...(body.concurrentSessionLimit !== undefined
      ? { concurrentSessionLimit: body.concurrentSessionLimit }
      : {}),
    ...(body.monthlyEnergyLimitKwh !== undefined
      ? { monthlyEnergyLimitKwh: body.monthlyEnergyLimitKwh }
      : {}),
  };
}
