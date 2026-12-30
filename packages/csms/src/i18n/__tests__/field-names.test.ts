// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

// The history of a record and "Check these fields: ..." name a field with `audit.fields`. It is
// the name its form shows, in every language. Load management: `load-management-texts.test.ts`.

interface Texts {
  audit: { fields: Record<string, string | Record<string, string>> };
  pricing: Record<string, string>;
}
const LOCALES = Object.entries(
  import.meta.glob<Texts>('../locales/*.json', { import: 'default', eager: true }),
);

/** Field of a request body or a history entry -> the label of its form field. */
const LABELS: Record<string, string> = {
  firstName: 'users.firstName',
  lastName: 'users.lastName',
  city: 'sites.city',
  postalCode: 'sites.postalCode',
  country: 'sites.country',
  latitude: 'sites.latitude',
  longitude: 'sites.longitude',
  timezone: 'sites.timezone',
  contactName: 'sites.contactName',
  contactEmail: 'sites.contactEmail',
  contactPhone: 'sites.contactPhone',
  contactIsPublic: 'sites.contactIsPublic',
  hoursOfOperation: 'sites.hoursOfOperation',
  licensePlate: 'vehicles.licensePlate',
  make: 'vehicles.make',
  vin: 'vehicles.vin',
  year: 'vehicles.year',
  model: 'stations.model',
  serialNumber: 'stations.serialNumber',
  ocppProtocol: 'stations.ocppProtocol',
  ocppVersion: 'configTemplates.ocppVersion',
  securityProfile: 'stations.securityProfile',
  tokenType: 'commands.tokenType',
  idToken: 'tokens.idToken',
  startsAt: 'reservations.startsAt',
  expiresAt: 'reservations.expiresAt',
  validFrom: 'smartCharging.validFrom',
  validTo: 'smartCharging.validTo',
  startSchedule: 'smartCharging.startSchedule',
  profileKind: 'smartCharging.profileKind',
  profilePurpose: 'smartCharging.profilePurpose',
  recurrencyKind: 'smartCharging.recurrencyKind',
  chargingRateUnit: 'smartCharging.chargingRateUnit',
  vendorId: 'stations.vendor',
  schedulePeriods: 'smartCharging.schedulePeriods',
  duration: 'smartCharging.duration',
  profileId: 'smartCharging.profileId',
  stackLevel: 'smartCharging.stackLevel',
  targetFilter: 'configTemplates.targetFilter',
  variables: 'configTemplates.variables',
  firmwareUrl: 'firmwareCampaigns.firmwareUrl',
  version: 'firmwareCampaigns.version',
  installDateTime: 'firmwareCampaigns.installDateTime',
  taxRate: 'pricing.taxRate',
  loadPriority: 'pricing.loadPriority',
  priority: 'pricing.priority',
  assignedTo: 'supportCases.assignedTo',
  category: 'supportCases.category',
  subject: 'supportCases.subject',
  frequency: 'reports.frequency',
  format: 'reports.format',
  permissions: 'users.permissions',
  password: 'users.password',
  phone: 'drivers.phone',
  maxCurrentA: 'pricing.maxCurrent',
  address: 'sites.address',
  state: 'sites.state',
  concurrentSessionLimit: 'fleets.usageLimits.concurrent',
  dailySessionLimit: 'fleets.usageLimits.daily',
  recipientEmails: 'reports.recipientEmails',
  reportType: 'reports.reportType',
  retries: 'firmwareCampaigns.retries',
  bodyType: 'vehicles.bodyType',
  color: 'vehicles.color',
  ocpiTariffId: 'roaming.tariffs.ocpiTariffId',
};

/** Labels a form writes as a sentence, not as a title. */
const SENTENCES = new Set(['emaid', 'contactIsPublic', 'pricePerMinute', 'pricePerSession']);
const SMALL_WORDS = new Set([
  'a',
  'an',
  'and',
  'at',
  'by',
  'for',
  'from',
  'in',
  'of',
  'or',
  'per',
  'the',
  'to',
]);
const UNITS = /^\(?(?:base64|kWh|kW|kWp|kVA|%)\)?$/;

function text(texts: Texts, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], texts);
}

describe.each(LOCALES)('names of fields in %s', (_file, texts) => {
  it('are the labels of the forms', () => {
    for (const [field, label] of Object.entries(LABELS)) {
      expect(text(texts, label), label).toBeTypeOf('string');
      expect([field, texts.audit.fields[field]]).toEqual([field, text(texts, label)]);
    }
    // The form adds the tax basis in brackets.
    for (const field of ['pricePerKwh', 'pricePerMinute', 'pricePerSession']) {
      expect(texts.pricing[`${field}_net`]).toContain(texts.audit.fields[field]);
    }
  });
});

it('are titles in English, as the labels', () => {
  const english = LOCALES.find(([file]) => file.endsWith('/en.json'))?.[1];
  const names = Object.entries(english?.audit.fields ?? {}).flatMap(([field, name]) =>
    typeof name === 'string' ? [[field, name] as const] : Object.entries(name),
  );
  expect(names.length).toBeGreaterThan(100);
  const wrong = names.filter(
    ([field, name]) =>
      !SENTENCES.has(field) &&
      name
        .split(' ')
        .some((w, i) => /^\(?[a-z]/.test(w) && !UNITS.test(w) && (i === 0 || !SMALL_WORDS.has(w))),
  );
  expect(wrong).toEqual([]);
});
