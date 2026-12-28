// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { getTableColumns, type Table } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  circuits,
  panels,
  siteEnergyAssets,
  siteLoadManagement,
  sitePaymentConfigs,
  sites,
  transformers,
  unmanagedLoads,
} from '../index.js';

// The history of a site stores these rows as they are, and the CSMS names each field with
// `audit.fields`. A column without a name showed as "Free vend template id16".

const TABLES: Record<string, Table> = {
  sites,
  panels,
  circuits,
  transformers,
  unmanagedLoads,
  siteEnergyAssets,
  sitePaymentConfigs,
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

describe('names of the fields in the history of a site', () => {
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
    expect(fields.length).toBeGreaterThan(130);
    const unnamed = fields.filter((field) => typeof audit.fields[field] !== 'string');
    expect([...new Set(unnamed)]).toEqual([]);
  });
});
