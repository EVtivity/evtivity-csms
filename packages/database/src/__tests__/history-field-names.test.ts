// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { getTableColumns, type Table } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  chargingProfileTemplates,
  chargingStations,
  circuits,
  configTemplates,
  driverTokens,
  drivers,
  firmwareCampaigns,
  fleets,
  invoices,
  maintenanceEvents,
  neviExcludedDowntime,
  neviStationData,
  ocpiPartners,
  ocpiTariffMappings,
  panels,
  pkiCaCertificates,
  pricingGroups,
  pricingHolidays,
  receivedPaymentRefunds,
  receivedPayments,
  reportSchedules,
  reservations,
  roles,
  siteEnergyAssets,
  siteLoadManagement,
  sitePaymentConfigs,
  sites,
  stationImages,
  supportCases,
  tariffs,
  transformers,
  unmanagedLoads,
  users,
  vehicleDepartureSchedules,
  vehicles,
} from '../index.js';

// A history stores rows or parts of rows, and the CSMS names each field with `audit.fields`. A
// column without a name showed as "Free vend template id16" or "Vendor Id", English in every
// language. A new column of these tables needs a name in the five languages of the CSMS.

const TABLES: Record<string, Table> = {
  chargingProfileTemplates,
  chargingStations,
  circuits,
  configTemplates,
  driverTokens,
  drivers,
  firmwareCampaigns,
  fleets,
  invoices,
  maintenanceEvents,
  neviExcludedDowntime,
  neviStationData,
  ocpiPartners,
  ocpiTariffMappings,
  panels,
  pkiCaCertificates,
  pricingGroups,
  pricingHolidays,
  receivedPaymentRefunds,
  receivedPayments,
  reportSchedules,
  reservations,
  roles,
  siteEnergyAssets,
  sitePaymentConfigs,
  sites,
  stationImages,
  supportCases,
  tariffs,
  transformers,
  unmanagedLoads,
  users,
  vehicleDepartureSchedules,
  vehicles,
};
/** What the load management form saves; the other columns are the state of the loop. */
const CONFIG = ['strategy', 'isEnabled', 'departureBufferMinutes'] as const;
/** What the writers of the site history add beside whole rows. */
const EXTRA = [
  ...['panel', 'circuit', 'transformer', 'energyAsset', 'unmanagedLoad', 'paymentConfig'],
  ...['panelId', 'circuitId', 'transformerId', 'energyAssetId', 'unmanagedLoadId'],
  ...['panelIds', 'circuitIds', 'stepDownTransformerIds', 'unitBudgetsAtDefault'],
  ...['continuousLoadDefaultPercent', 'chargingPlan', 'cars', 'driverId', 'startsAt', 'endsAt'],
  ...['status', 'scope', 'siteId', 'pricingGroupId', 'isPublished', 'publishToAll'],
  ...['ocpiLocationId', 'partnerIds', 'payoutOnboardingInvite', 'expiresAt', 'sentTo'],
  ...['layoutDesign', 'revision', 'floors', 'elements', 'layoutFloorPlan', 'fileName', 'fileSize'],
];

describe('names of the fields in the histories', () => {
  it.each(['en', 'de', 'es', 'zh', 'zh-TW'])('are complete in %s', (language) => {
    const file = new URL(`../../../csms/src/i18n/locales/${language}.json`, import.meta.url);
    const { audit } = JSON.parse(readFileSync(file, 'utf8')) as {
      audit: { fields: Record<string, unknown> };
    };
    const fields = [
      ...Object.values(TABLES).flatMap((table) => Object.keys(getTableColumns(table))),
      ...CONFIG.filter((column) => column in getTableColumns(siteLoadManagement)),
      ...EXTRA,
    ];
    expect(fields.length).toBeGreaterThan(600);
    const unnamed = fields.filter((field) => typeof audit.fields[field] !== 'string');
    expect([...new Set(unnamed)]).toEqual([]);
  });
});
