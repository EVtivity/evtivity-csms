// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Local dev seed (npm run db:seed). Adds missing settings, roles, the admin
// user, and permissions. When SEED_DEMO=true also generates the full demo
// dataset (sites, 2000 stations, sessions, drivers, etc.) into an empty
// inventory. Idempotent and non-destructive: never truncates or deletes, and
// never overwrites an existing setting, role, or user. The one exception is
// `--apply-config`, which writes the values of seed.config.json (and
// REGISTRATION_POLICY) over existing settings on purpose.
// Demo generation is skipped when the demo or a site of the operator exists; for a clean
// slate, drop and recreate the database (or the docker volume), run
// db:migrate, then re-run this seed. For production initial setup see
// seed-admin.ts; for the docker-build dev station fixture see seed-dev-stations.ts.

import { backfillInvoiceSnapshots } from './lib/invoice-snapshot-backfill.js';
import { allocateInvoiceNumber } from './lib/invoice-number.js';
import { X509Certificate, randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, client } from './config.js';
import { sql, eq, and, inArray, isNotNull, isNull, notInArray } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { sessionSiteIdSql } from './lib/session-site.js';
import { demoVehicleLook } from './seed-demo-vehicles.js';
import {
  getCompanyCurrency,
  getCompanyTaxBasis,
  clearSystemSettingsCache,
} from './lib/system-settings.js';
import {
  settings,
  sites,
  vendors,
  chargingStations,
  evses,
  connectors,
  roles,
  users,
  pricingGroups,
  pricingGroupStations,
  pricingGroupFleets,
  pricingGroupSites,
  pricingGroupDrivers,
  pricingHolidays,
  siteElectricityRatePeriods,
  drivers,
  driverTokens,
  vehicles,
  fleets,
  fleetDrivers,
  fleetStations,
  chargingSessions,
  transactionEvents,
  reservations,
  siteLoadManagement,
  paymentRecords,
  supportCases,
  supportCaseSessions,
  supportCaseMessages,
  ocpiPartners,
  ocpiPartnerEndpoints,
  pkiCaCertificates,
  stationCertificates,
  driverPaymentMethods,
  driverPaymentCustomers,
  notifications,
  firmwareCampaigns,
  firmwareCampaignStations,
  configTemplates,
  configTemplatePushes,
  configTemplatePushStations,
  driverFavoriteStations,
  chargingProfileTemplates,
  carbonIntensityFactors,
  userPermissions,
  userSiteAssignments,
  stationMessageTemplates,
  cssStations,
  cssEvses,
  tariffs,
  displayMessages,
  firmwareUpdates,
  stationLocalAuthVersions,
  stationLocalAuthEntries,
  ocpiRoamingSessions,
  ocpiCdrs,
  ocpiTariffMappings,
  stationAuditLog,
  siteAuditLog,
  securityEvents,
  chargingProfiles,
  fleetReservations,
  invoices,
  invoiceLineItems,
  receivedPayments,
  receivedPaymentAllocations,
} from './schema/index.js';
import { acceptPendingFixtureStations } from './lib/fixture-stations.js';
import { issueOcpiRegistrationToken } from './lib/ocpi-registration-token.js';
import { REBILL_DEMO_METHOD_ID } from './seed-demo-cards.js';
import { insertDemoMeterValues, type DemoMeterValueRow } from './seed-meter-values.js';
import {
  ensureSiteElectricityRates,
  seedElectricityRateRows,
  seedSessionElectricityCostCents,
} from './seed-electricity-rates.js';
import {
  SEED_STATION_UNITS_KEY,
  applySeedStationUnitsSetting,
  mapSeedSettings,
  seedSettingRows,
} from './seed-settings.js';
import { writeStationUnitsSetting } from './lib/station-units-setting.js';
import { demoConfigPush } from './seed-config-pushes.js';
import { DEMO_SESSION_HISTORY, planDemoSessionHistory } from './seed-demo-session-plan.js';
import { fleetHistoryCandidates, selectFleetHistory } from './seed-fleet-history-plan.js';
import {
  demoAcConnectorKw,
  demoStationProtocol,
  STARTER_SITE_NAMES,
  STATION_MODELS,
  STATION_MODELS_16,
} from './seed-station-defs.js';
import argon2 from 'argon2';
import { DEFAULT_WEEK_START } from '@evtivity/lib/report-period';
import { DEFAULT_INVOICE_NUMBERING } from '@evtivity/lib/invoice-number-pattern';
import {
  calculateCo2AvoidedKg,
  FLEET_MANAGER_ROLE_NAME,
  FINANCE_ROLE_NAME,
  permissionCatalog,
  STATION_MESSAGE_DEFAULTS,
  STATION_MESSAGE_LANGUAGES,
  DEFAULT_STATION_MESSAGE_LANGUAGE,
  mapConnectorTypeToCss,
  cssEvseSupply,
  DEFAULT_CURRENCY,
  DEFAULT_PRICE_DISPLAY,
  DEFAULT_TAX_BASIS,
  splitGrossByTaxRate,
  taxTotals,
  chargedCostBreakdown,
  type LoadAllocationStrategy,
} from '@evtivity/lib';
import { STATION_PASSWORD_HASH_OPTIONS } from '@evtivity/lib';
import { isOcpp2x } from '@evtivity/lib/ocpp-version';
import type {
  ElectricityRatePeriod,
  ElectricityRatePeriodRestrictions,
  SessionCostBreakdown,
} from '@evtivity/lib';

/**
 * The stored split of a demo session cost (net_cents, tax_cents,
 * cost_breakdown), as the cost assembly writes it with every cost: the
 * charged amount split at the session's tax rate.
 */
function demoCostSplit(
  costCents: number,
  taxRate: number,
): { netCents: number; taxCents: number; costBreakdown: SessionCostBreakdown } {
  const costBreakdown = chargedCostBreakdown(costCents, taxRate, DEFAULT_TAX_BASIS);
  return { netCents: costBreakdown.netCents, taxCents: costBreakdown.taxCents, costBreakdown };
}

// Helper data
// Demo sites rotate through the strategies that need no departures.
const DEMO_LOAD_STRATEGIES: readonly LoadAllocationStrategy[] = ['equal_share', 'priority_based'];

const US_CITIES = [
  { city: 'San Francisco', state: 'CA', zip: '94105' },
  { city: 'Los Angeles', state: 'CA', zip: '90001' },
  { city: 'San Diego', state: 'CA', zip: '92101' },
  { city: 'San Jose', state: 'CA', zip: '95101' },
  { city: 'Sacramento', state: 'CA', zip: '95814' },
  { city: 'New York', state: 'NY', zip: '10001' },
  { city: 'Brooklyn', state: 'NY', zip: '11201' },
  { city: 'Austin', state: 'TX', zip: '73301' },
  { city: 'Houston', state: 'TX', zip: '77001' },
  { city: 'Dallas', state: 'TX', zip: '75201' },
  { city: 'Seattle', state: 'WA', zip: '98101' },
  { city: 'Portland', state: 'OR', zip: '97201' },
  { city: 'Denver', state: 'CO', zip: '80201' },
  { city: 'Chicago', state: 'IL', zip: '60601' },
  { city: 'Miami', state: 'FL', zip: '33101' },
  { city: 'Atlanta', state: 'GA', zip: '30301' },
  { city: 'Boston', state: 'MA', zip: '02101' },
  { city: 'Phoenix', state: 'AZ', zip: '85001' },
  { city: 'Las Vegas', state: 'NV', zip: '89101' },
  { city: 'Nashville', state: 'TN', zip: '37201' },
];

const CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  'San Francisco': { lat: 37.7749, lng: -122.4194 },
  'Los Angeles': { lat: 34.0522, lng: -118.2437 },
  'San Diego': { lat: 32.7157, lng: -117.1611 },
  'San Jose': { lat: 37.3382, lng: -121.8863 },
  Sacramento: { lat: 38.5816, lng: -121.4944 },
  'New York': { lat: 40.7128, lng: -74.006 },
  Brooklyn: { lat: 40.6782, lng: -73.9442 },
  Austin: { lat: 30.2672, lng: -97.7431 },
  Houston: { lat: 29.7604, lng: -95.3698 },
  Dallas: { lat: 32.7767, lng: -96.797 },
  Seattle: { lat: 47.6062, lng: -122.3321 },
  Portland: { lat: 45.5152, lng: -122.6784 },
  Denver: { lat: 39.7392, lng: -104.9903 },
  Chicago: { lat: 41.8781, lng: -87.6298 },
  Miami: { lat: 25.7617, lng: -80.1918 },
  Atlanta: { lat: 33.749, lng: -84.388 },
  Boston: { lat: 42.3601, lng: -71.0589 },
  Phoenix: { lat: 33.4484, lng: -112.074 },
  'Las Vegas': { lat: 36.1699, lng: -115.1398 },
  Nashville: { lat: 36.1627, lng: -86.7816 },
};

// First 5 sites are clustered near Saratoga Springs, NY (43.338131, -73.695849)
const SARATOGA_COORDS: Array<{ lat: number; lng: number }> = [
  { lat: 43.3381, lng: -73.6958 }, // Saratoga Springs center
  { lat: 43.342, lng: -73.701 }, // 0.5 km north
  { lat: 43.335, lng: -73.69 }, // 0.5 km south-east
  { lat: 43.34, lng: -73.685 }, // 1 km east
  { lat: 43.33, lng: -73.7 }, // 1 km south-west
];

const SITE_NAMES = [
  'Main Campus',
  'Downtown Hub',
  'Airport Terminal',
  'Central Mall',
  'University Garage',
  'Tech Park',
  'Hospital Complex',
  'Convention Center',
  'Transit Station',
  'City Hall',
  'Sports Arena',
  'Shopping Center',
  'Office Tower',
  'Residential Complex',
  'Supermarket',
  'Hotel Plaza',
  'Community Center',
  'Library Square',
  'Beach Parking',
  'Mountain Lodge',
];

const VENDOR_NAMES = [
  'IoCharger',
  'EVtivity',
  'ABB',
  'ChargePoint',
  'Tritium',
  'EVBox',
  'Siemens',
  'Schneider Electric',
  'BTC Power',
  'Wallbox',
  'Enel X',
  'Blink Charging',
];

const FIRST_NAMES = [
  'James',
  'Mary',
  'Robert',
  'Patricia',
  'John',
  'Jennifer',
  'Michael',
  'Linda',
  'David',
  'Elizabeth',
  'William',
  'Barbara',
  'Richard',
  'Susan',
  'Joseph',
  'Jessica',
  'Thomas',
  'Sarah',
  'Charles',
  'Karen',
  'Daniel',
  'Lisa',
  'Matthew',
  'Nancy',
  'Anthony',
  'Betty',
  'Mark',
  'Margaret',
  'Donald',
  'Sandra',
  'Steven',
  'Ashley',
  'Paul',
  'Kimberly',
  'Andrew',
  'Emily',
  'Joshua',
  'Donna',
  'Kenneth',
  'Michelle',
  'Kevin',
  'Carol',
  'Brian',
  'Amanda',
  'George',
  'Melissa',
  'Timothy',
  'Deborah',
  'Ronald',
  'Stephanie',
];

const LAST_NAMES = [
  'Smith',
  'Johnson',
  'Williams',
  'Brown',
  'Jones',
  'Garcia',
  'Miller',
  'Davis',
  'Rodriguez',
  'Martinez',
  'Hernandez',
  'Lopez',
  'Gonzalez',
  'Wilson',
  'Anderson',
  'Thomas',
  'Taylor',
  'Moore',
  'Jackson',
  'Martin',
  'Lee',
  'Perez',
  'Thompson',
  'White',
  'Harris',
  'Sanchez',
  'Clark',
  'Ramirez',
  'Lewis',
  'Robinson',
  'Walker',
  'Young',
  'Allen',
  'King',
  'Wright',
  'Scott',
  'Torres',
  'Nguyen',
  'Hill',
  'Flores',
  'Green',
  'Adams',
  'Nelson',
  'Baker',
  'Hall',
  'Rivera',
  'Campbell',
  'Mitchell',
  'Carter',
  'Roberts',
];

const EV_MAKES: Array<{ make: string; models: string[] }> = [
  { make: 'Tesla', models: ['Model 3', 'Model Y', 'Model S', 'Model X'] },
  { make: 'Chevrolet', models: ['Bolt EV', 'Bolt EUV', 'Equinox EV', 'Silverado EV'] },
  { make: 'Ford', models: ['Mustang Mach-E', 'F-150 Lightning', 'E-Transit'] },
  { make: 'Hyundai', models: ['Ioniq 5', 'Ioniq 6', 'Kona Electric'] },
  { make: 'Kia', models: ['EV6', 'EV9', 'Niro EV'] },
  { make: 'BMW', models: ['iX', 'i4', 'i7'] },
  { make: 'Mercedes-Benz', models: ['EQS', 'EQE', 'EQB', 'eSprinter'] },
  { make: 'Volkswagen', models: ['ID.4', 'ID.Buzz'] },
  { make: 'Rivian', models: ['R1T', 'R1S'] },
  { make: 'Nissan', models: ['Leaf', 'Ariya'] },
];

const FLEET_NAMES = [
  'City Transit Fleet',
  'Corporate Commuter Pool',
  'Delivery Express',
  'Green Taxi Service',
  'Campus Shuttle Fleet',
  'Healthcare Mobile Units',
  'Municipal Services',
  'Rideshare Partners',
  'Logistics East',
  'Logistics West',
  'Airport Shuttle Service',
  'Hotel Guest Fleet',
  'School District Transport',
  'Emergency Response',
  'Executive Car Service',
];

const STATE_TIMEZONES: Record<string, string> = {
  CA: 'America/Los_Angeles',
  WA: 'America/Los_Angeles',
  OR: 'America/Los_Angeles',
  NV: 'America/Los_Angeles',
  TX: 'America/Chicago',
  IL: 'America/Chicago',
  TN: 'America/Chicago',
  CO: 'America/Denver',
  AZ: 'America/Phoenix',
};

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)] as T;
}

const DEMO_ACTIVE_SESSION_COUNT = 20;

function at<T>(arr: T[], index: number): T {
  return arr[index % arr.length] as T;
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomDate(daysAgo: number): Date {
  const now = Date.now();
  const past = now - daysAgo * 24 * 60 * 60 * 1000;
  return new Date(past + Math.random() * (now - past));
}

function padNum(n: number, digits: number): string {
  return String(n).padStart(digits, '0');
}

const seedDemo = process.env['SEED_DEMO'] === 'true';
// Opt-in: write the explicit configuration (seed.config.json, REGISTRATION_POLICY)
// over existing settings. Migrations insert every settings key before the seed
// runs, so without it a fresh database keeps the migration defaults.
// scripts/docker-build.sh passes it only when it has just wiped the database.
const applyConfig = process.argv.includes('--apply-config');
const configArgIndex = process.argv.indexOf('--config');
const configArg = configArgIndex === -1 ? undefined : process.argv[configArgIndex + 1];
if (configArgIndex !== -1 && configArg === undefined) {
  throw new Error('--config needs a path to a seed config JSON file.');
}
// Same env vars seed-admin.ts honors, so all entry points agree on the admin
// account. Defaults match the historical dev credentials.
const initialAdminEmail = process.env['INITIAL_ADMIN_EMAIL'] ?? 'admin@evtivity.local';
const initialAdminPassword = process.env['INITIAL_ADMIN_PASSWORD'] ?? 'admin123';

// Built-in roles are inserted when missing and never updated. RBAC reads
// user_permissions and the role defaults in @evtivity/lib by role name, not
// roles.permissions, so an existing row needs no refresh (migration 0001
// inserts the three roles with an empty list on every install).
async function ensureRole(
  name: string,
  description: string,
  permissions: readonly string[],
): Promise<string> {
  await db
    .insert(roles)
    .values({ name, description, permissions: [...permissions] })
    .onConflictDoNothing({ target: roles.name });
  const [row] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, name));
  if (row == null) throw new Error(`Role ${name} lookup failed after insert`);
  return row.id;
}

// Users are inserted when missing. An existing user keeps every column,
// including the password an operator may have changed.
async function ensureUser(values: typeof users.$inferInsert): Promise<string> {
  await db.insert(users).values(values).onConflictDoNothing({ target: users.email });
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, values.email));
  if (row == null) throw new Error(`User ${values.email} lookup failed after insert`);
  return row.id;
}

async function seed(): Promise<void> {
  console.log(`Seeding database...${seedDemo ? '' : ' (demo data disabled)'}`);

  // ------ Settings ------
  // EVtivity logo - green ring (two parallel-aligned gaps) with green lightning bolt
  const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120"><defs><mask id="ringgaps"><rect width="120" height="120" fill="white"/><polygon points="68.82,-8.24 76.70,-6.86 69.82,32.54 61.94,31.16" fill="black"/><polygon points="52.08,87.46 59.96,88.84 53.08,128.24 45.20,126.86" fill="black"/></mask></defs><circle cx="60" cy="60" r="50" fill="none" stroke="#22c55e" stroke-width="12" mask="url(#ringgaps)"/><g transform="translate(60 60) scale(0.95) translate(-60 -60)"><path d="M68 20L38 68h22l-6 32 30-48H62l6-32z" fill="#22c55e"/></g></svg>`;
  const logoDataUri = `data:image/svg+xml;base64,${Buffer.from(logoSvg).toString('base64')}`;
  // Animated variant: ring spins once every 10s, bolt pulses darker with a soft glow every 5s.
  // Used for company.logo only; the favicon stays static because most browsers do not animate SVG favicons.
  const animatedLogoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120"><defs><mask id="logoRingGaps"><rect width="120" height="120" fill="white"/><polygon points="68.82,-8.24 76.70,-6.86 69.82,32.54 61.94,31.16" fill="black"/><polygon points="52.08,87.46 59.96,88.84 53.08,128.24 45.20,126.86" fill="black"/></mask><style>@keyframes evtivity-logo-spin{0%{transform:rotate(0deg)}12%{transform:rotate(360deg)}100%{transform:rotate(360deg)}}@keyframes evtivity-logo-pulse{0%,100%{fill:#22c55e;transform:scale(0.95);filter:drop-shadow(0 0 0 rgba(34,197,94,0))}50%{fill:#16a34a;transform:scale(0.9);filter:drop-shadow(0 0 6px rgba(34,197,94,0.7))}}.evtivity-logo-ring{transform-origin:60px 60px;animation:evtivity-logo-spin 10s ease-in-out infinite}.evtivity-logo-bolt{transform-origin:60px 60px;transform:scale(0.95);fill:#22c55e;animation:evtivity-logo-pulse 5s ease-in-out infinite}@media (prefers-reduced-motion:reduce){.evtivity-logo-ring{animation:none}.evtivity-logo-bolt{animation:none}}</style></defs><g class="evtivity-logo-ring"><circle cx="60" cy="60" r="50" fill="none" stroke="#22c55e" stroke-width="12" mask="url(#logoRingGaps)"/></g><path class="evtivity-logo-bolt" d="M68 20L38 68h22l-6 32 30-48H62l6-32z"/></svg>`;
  const animatedLogoDataUri = `data:image/svg+xml;base64,${Buffer.from(animatedLogoSvg).toString('base64')}`;

  // Load overrides from seed.config.json (gitignored, not committed), or from
  // the file `--config <path>` names (tests).
  const seedConfigPath =
    configArg ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', 'seed.config.json');
  if (configArg !== undefined && !existsSync(configArg)) {
    throw new Error(`--config: ${configArg} does not exist.`);
  }
  let seedOverrides: Record<string, unknown> = {};
  if (existsSync(seedConfigPath)) {
    const raw = JSON.parse(readFileSync(seedConfigPath, 'utf-8')) as {
      settings?: Record<string, unknown>;
    };
    seedOverrides = raw.settings ?? {};
    console.log(
      `  Loaded ${String(Object.keys(seedOverrides).length)} setting overrides from seed.config.json`,
    );
  }

  // Explicit env override for the registration policy. It fills a missing key
  // and, with --apply-config, replaces the stored value. Otherwise the value
  // lives in the settings table and is edited via dashboard, API, or Helm
  // appSettings -- not via this env var.
  const envRegistrationPolicy = process.env['REGISTRATION_POLICY'];

  const defaultSettings: Record<string, unknown> = {
    'system.timezone': 'America/New_York',
    // Defaults of new drivers (Settings > Company), with system.timezone.
    'system.distanceUnit': 'miles',
    'system.driverLanguage': 'en',
    // The daily CSMS update check of the worker (Settings > Company).
    'system.updateCheckEnabled': true,
    // Rows per page of every CSMS and portal list by device class (Settings > System).
    'system.listPageSize.desktop': 10,
    'system.listPageSize.tablet': 10,
    'system.listPageSize.mobile': 10,
    // Data plans (features/station-data-plans.md): ocpp.* is Wi-Fi or wired
    // (AC for the charging keys), ocpp.dc.* its DC charging values, and
    // ocpp.cellular.* the Cellular plan.
    'ocpp.heartbeatInterval': 900,
    'ocpp.csmsPingInterval': 120,
    'ocpp.meterValueInterval': 60,
    'ocpp.sampledMeasurands': 'Energy.Active.Import.Register,Power.Active.Import,Current.Import',
    'ocpp.dc.meterValueInterval': 30,
    'ocpp.dc.sampledMeasurands':
      'Energy.Active.Import.Register,Power.Active.Import,Current.Import,SoC',
    'ocpp.clockAlignedInterval': 900,
    'ocpp.alignedMeasurands': 'Energy.Active.Import.Register',
    'ocpp.txEndedMeasurands': 'Energy.Active.Import.Register',
    'ocpp.cellular.heartbeatInterval': 3600,
    'ocpp.cellular.csmsPingInterval': 240,
    'ocpp.cellular.meterValueInterval': 300,
    'ocpp.cellular.sampledMeasurands': 'Energy.Active.Import.Register,Power.Active.Import',
    'ocpp.cellular.dc.meterValueInterval': 60,
    'ocpp.cellular.dc.sampledMeasurands': 'Energy.Active.Import.Register,Power.Active.Import,SoC',
    'ocpp.cellular.clockAlignedInterval': 0,
    'ocpp.cellular.alignedMeasurands': 'Energy.Active.Import.Register',
    'ocpp.cellular.txEndedMeasurands': 'Energy.Active.Import.Register',
    'ocpp.offlineCommandTtlHours': 24,
    'ocpp.registrationPolicy': 'approval-required',
    'security.autoDisableOnCritical': true,
    'pricing.splitBillingEnabled': true,
    'stationMessage.enabled': false,
    'stationMessage.pricingFormat': 'compact',
    'stationMessage.charging.refreshSeconds': 30,
    'stationMessage.eventMessageTtlSeconds': 30,
    'stationMessage.brandLine': '',
    'stationMessage.language': DEFAULT_STATION_MESSAGE_LANGUAGE,
    'maintenance.defaultMessageTemplate':
      'This site is temporarily unavailable for maintenance. {{reason}}',
    'notifications.webhookAllowedPrivateHosts': [],
    // Generated in the CSMS (Settings > Notifications > Webhooks); empty: unsigned.
    'notifications.webhookSigningSecretEnc': '',
    'ftp.host': 'ftp',
    'ftp.port': 21,
    'ftp.username': 'evtivity',
    'ftp.passwordEnc': 'evtivity',
    'ftp.path': '/logs',
    'smtp.host': 'mailpit',
    'smtp.port': 1025,
    'smtp.username': '',
    'smtp.passwordEnc': '',
    'smtp.from': 'noreply@evtivity.local',
    'twilio.accountSid': '',
    'twilio.authTokenEnc': '',
    'twilio.fromNumber': '',
    's3.bucket': '',
    's3.region': '',
    's3.accessKeyIdEnc': '',
    's3.secretAccessKeyEnc': '',
    // Storage provider (v0.1.49, migration 0480): s3 (AWS S3), s3-compatible
    // with its endpoint, or r2 (Cloudflare R2, v0.1.50) with its account S3 API
    // URL; written only through PUT /v1/settings/s3.
    's3.provider': 's3',
    's3.endpoint': '',
    's3.forcePathStyle': false,
    's3.allowedPrivateHosts': [],
    // Provider for new payments; 'none' turns payments off (migration 0116).
    'payments.provider': 'none',
    // Default hold amount and platform fee, any provider (migration 0125).
    'payments.preAuthAmountCents': 5000,
    'payments.platformFeePercent': 0,
    'stripe.secretKeyEnc': '',
    'stripe.publishableKey': '',
    'stripe.webhookSecretEnc': '',
    'stripe.connectWebhookSecretEnc': '',
    // Adyen payment provider (migration 0117).
    'adyen.apiKeyEnc': '',
    'adyen.merchantAccount': '',
    'adyen.clientKey': '',
    'adyen.environment': 'test',
    'adyen.liveUrlPrefix': '',
    'adyen.liveRegion': 'eu',
    'adyen.hmacKeyEnc': '',
    'adyen.hmacKeyPreviousEnc': '',
    'adyen.webhookUsername': '',
    'adyen.webhookPasswordEnc': '',
    'adyen.authorisationAdjustment': false,
    // Test (simulated) provider, where PAYMENTS_ALLOW_SIMULATED is true (migration 0125).
    'simulated.resultMode': 'sync',
    'simulated.asyncDelaySeconds': 3,
    'simulated.randomFailureRate': 0.2,
    'roaming.enabled': false,
    'pnc.enabled': false,
    'pnc.provider': 'manual',
    'pnc.hubject.baseUrl': '',
    'pnc.hubject.clientId': '',
    'pnc.hubject.clientSecretEnc': '',
    'pnc.hubject.tokenUrl': '',
    'pnc.expirationWarningDays': 30,
    'pnc.expirationCriticalDays': 7,
    'pnc.ocsp.allowedPrivateHosts': [],
    'pnc.local.emaidCountry': '',
    'pnc.local.emaidProviderId': '',
    'pnc.local.caEnc': '',
    'company.name': 'EVtivity',
    'company.currency': DEFAULT_CURRENCY,
    'company.priceDisplay': DEFAULT_PRICE_DISPLAY,
    'company.taxBasis': DEFAULT_TAX_BASIS,
    'company.weekStart': DEFAULT_WEEK_START,
    'company.contactEmail': 'contact@evtivity.local',
    'company.supportEmail': 'support@evtivity.local',
    'company.supportPhone': '+1 (555) 123-4567',
    'company.street': '100 Market Street',
    'company.city': 'San Francisco',
    'company.state': 'CA',
    'company.zip': '94105',
    'company.country': 'US',
    'company.vatId': '',
    'company.vatIdLabel': '',
    'company.taxNumber': '',
    'company.taxNumberLabel': '',
    'company.registrationNumber': '',
    'company.invoiceEmail': '',
    'company.invoicePhone': '',
    'company.einvoiceEndpointScheme': '',
    'company.einvoiceEndpointId': '',
    'company.bankAccountHolder': '',
    'company.iban': '',
    'company.bic': '',
    'company.bankName': '',
    'company.logo': animatedLogoDataUri,
    'company.favicon': logoDataUri,
    'company.qrCodeIcon': logoSvg,
    'company.metaDescription': 'EV charging station management',
    'company.metaKeywords': 'EV, charging, OCPP',
    'company.ogImage': '',
    'company.portalUrl': '',
    'company.themeColor': '#2563eb',
    'company.chargerColorAc': '',
    'company.chargerColorDc': '',
    'sustainability.gridEmissionFactor': '0.386',
    'sustainability.evEfficiency': '3.3',
    'sustainability.gasolineEmissionFactor': '8.887',
    'sustainability.avgMpg': '25.4',
    'idling.gracePeriodMinutes': 30,
    'prepaid.lowCreditThresholdCents': 500,
    // Dynamic QR codes: EVSE hold after a valid scan (on) and new setup defaults.
    'webPayments.holdEvse.enabled': true,
    'webPayments.holdEvse.seconds': 180,
    'webPayments.qr.validitySeconds': 60,
    'webPayments.qr.length': 8,
    'webPayments.qr.codeQuality': '',
    'invoice.paymentTermsDays': 30,
    'invoice.epcQrEnabled': true,
    'invoice.paymentQrFallback': '',
    'invoice.attachPdfToDriverEmail': false,
    'invoice.einvoiceDefaultFormat': '',
    'fleet.invoiceRunDay': 1,
    // Every generated PDF: '' is the default EVtivity logo; '' as a footer prints none.
    'pdf.logo': '',
    'pdf.footer': 'www.evtivity.com',
    'session.staleTimeoutHours': 24,
    // Connection timeout (s) assumed for a station that has not reported its own,
    // when the CSMS closes a remote start the driver never plugged in for.
    'session.evConnectionTimeoutSeconds': 180,
    'security.recaptcha.enabled': false,
    'security.recaptcha.siteKey': '',
    'security.recaptcha.secretKeyEnc': '',
    'security.recaptcha.threshold': 0.5,
    'security.mfa.emailEnabled': true,
    'security.mfa.totpEnabled': true,
    'security.mfa.smsEnabled': false,
    'security.mfa.required': 'off',
    'security.mfa.requiredRoles': [],
    'security.mfa.webauthnEnabled': true,
    'security.mfa.passkeyLoginEnabled': false,
    'security.mfa.requireDrivers': false,
    'security.password.minLength': 12,
    'security.password.requireUppercase': true,
    'security.password.requireLowercase': true,
    'security.password.requireNumber': true,
    'security.password.requireSymbol': false,
    'security.session.operatorAccessMinutes': 60,
    'security.session.operatorRefreshDays': 30,
    'security.session.driverAccessMinutes': 60,
    'security.session.driverRefreshDays': 30,
    // Payment terminals: the ID TECH provider (off by default).
    'paymentTerminals.idtech.enabled': false,
    'paymentTerminals.idtech.environment': 'sandbox',
    'paymentTerminals.idtech.merchantId': '',
    'paymentTerminals.idtech.apiKeyEnc': '',
    'paymentTerminals.idtech.apiSecretEnc': '',
    'paymentTerminals.idtech.webhookSecretEnc': '',
    // SIM providers (off by default) and station signal reads.
    'sim.hologram.enabled': false,
    'sim.hologram.orgId': '',
    'sim.hologram.apiKeyEnc': '',
    'sim.1nce.enabled': false,
    'sim.1nce.clientId': '',
    'sim.1nce.clientSecretEnc': '',
    'sim.sessions.retentionDays': 90,
    'sim.sessions.fetchDays': 7,
    'sim.stationSignal.enabled': false,
    'sim.signal.alertBelowDbm': '',
    'sim.ocpp16.signalKeys': [],
    'sim.signal.goodDbm': -65,
    'sim.signal.fairDbm': -85,
    // Driver self-registration via /v1/portal/auth/register. Operators of
    // closed/managed deployments (drivers admin-provisioned) can flip this
    // off so the portal Register page returns 403 PORTAL_REGISTRATION_DISABLED.
    'portal.registrationEnabled': true,
    'portal.rfidSelfServiceEnabled': true,
    'rfid.sessionsAtOncePerCard': 1,
    // Stations may group their EVSEs into physical units (a master box and its
    // extenders). Off until an operator turns it on.
    'stationUnits.enabled': false,
    'localController.enabled': false,
    'localController.installCertificates': true,
    'localController.operatorCaEnc': '',
    'localController.csmsRootCa': '',
    'chargerCertificates.renewAutomatically': true,
    // Mobile device attestation. When enabled, native portal clients prove
    // themselves with Apple App Attest (iOS) or Google Play Integrity (Android)
    // on the pre-auth endpoints instead of reCAPTCHA. Disabled by default so the
    // mobile path keeps relying on the endpoint rate limit until an operator
    // configures the platform credentials.
    'mobile.attestation.enabled': false,
    'mobile.attestation.ios.teamId': '',
    'mobile.attestation.ios.bundleId': '',
    'mobile.attestation.ios.environment': 'development',
    'mobile.attestation.android.cloudProjectNumber': '',
    'mobile.attestation.android.packageName': '',
    'mobile.attestation.android.serviceAccountEnc': '',
    // The operator's mobile app builds, so the API accepts a 3D Secure return
    // URL from the app only when it leads back to one of them. Defaults match
    // the default brand in the mobile repo (brands/index.js).
    'mobile.app.urlSchemes': ['evtivity'],
    'mobile.app.androidPackageNames': ['com.evtivity.driver'],
    // App builds that portal links (Universal Links, App Links) may open:
    // none until the operator lists its signed builds.
    'mobile.app.iosAppIds': [],
    'mobile.app.androidAppLinks': [],
    'audit.retentionDays': 1095,
    'refreshTokens.retentionDays': 30,
    // Per-log retention. Worker prunes each table on the daily cron; set 0 to
    // disable an individual table. Defaults are tuned for fleet size of 200+
    // stations: high-volume tables (access, ocpp message, port status, worker
    // job) at 30 days; medium-volume (connection, notifications) at 90;
    // security events at 365 because they're operator/security-relevant and
    // low volume.
    'logs.access.retentionDays': 30,
    'logs.ocppMessage.retentionDays': 30,
    'logs.domainEvents.retentionDays': 30,
    'logs.meterValues.retentionDays': 90,
    'logs.connection.retentionDays': 90,
    'logs.notifications.retentionDays': 90,
    'logs.securityEvents.retentionDays': 365,
    'logs.portStatus.retentionDays': 30,
    'logs.workerJob.retentionDays': 30,
    'logs.loadAllocation.retentionDays': 90,
    'logs.departures.retentionDays': 365,
    'logs.loginAudit.retentionDays': 90,
    'reservation.enabled': true,
    'reservation.bufferMinutes': 0,
    'reservation.cancellationWindowMinutes': 0,
    'reservation.cancellationFeeCents': 0,
    'reservation.maxHours': 3,
    'reservation.activeSessionCheckHours': 3,
    'fleet.enabled': true,
    'fleet.creditReservationCents': 5000,
    'fleetCharging.enabled': false,
    'vdv463.enabled': false,
    'support.enabled': true,
    'guest.enabled': true,
    'guest.startsPerIpPerHour': 30,
    'guest.declinesPerIpPerHour': 5,
    'autocharge.enabled': false,
    'smartCharging.iso15118Enabled': true,
    'smartCharging.defaultMaxPowerW': 22000,
    'sentry.enabled': false,
    'sentry.dsn': '',
    'sentry.environment': 'production',
    'googleMaps.apiKeyEnc': '',
    'googleMaps.defaultLat': '39.8283',
    'googleMaps.defaultLng': '-98.5795',
    'googleMaps.defaultZoom': '4',
    'ai.anthropic.apiKeyEnc': '',
    'ai.anthropic.baseUrl': '',
    'ai.openai.apiKeyEnc': '',
    'ai.openai.baseUrl': '',
    'ai.gemini.apiKeyEnc': '',
    'ai.gemini.baseUrl': '',
    'ai.deepseek.apiKeyEnc': '',
    'ai.deepseek.baseUrl': '',
    'ai.rateLimit.userPerMinute': 10,
    'ai.rateLimit.sitePerMinute': 60,
    'ai.budget.userDailyTokens': 2000000,
    'ai.maxToolCallsPerTurn': 20,
    'ai.conversationRetentionDays': 30,
    'ai.attachments.maxBytes': 10485760,
    'ai.attachments.maxPerMessage': 5,
    'ai.budget.companyMonthlyTokens': 0,
    'ai.budget.siteMonthlyTokens': 0,
    'ai.budget.siteDailyTokens': 300000,
    'ai.budget.warnPercent': 80,
    'ai.mcp.enabled': false,
    'ai.mcp.rateLimitPerMinute': 60,
    'ai.mcp.dailyCallsPerKey': 5000,
    'ai.mcp.allowWrites': false,
    'ai.mcp.allowedOrigins': [],
    'chatbotAi.enabled': false,
    'chatbotAi.provider': 'anthropic',
    'chatbotAi.model': '',
    'chatbotAi.effort': 'medium',
    'chatbotAi.systemPrompt': '',
    'supportAi.enabled': true,
    'supportAi.provider': '',
    'supportAi.model': '',
    'supportAi.effort': 'medium',
    'supportAi.systemPrompt': '',
    'supportAi.tone': 'professional',
    'opsAi.enabled': false,
    'opsAi.provider': 'anthropic',
    'opsAi.model': '',
    'opsAi.effort': 'low',
    'opsAi.systemPrompt': '',
    'driverAi.enabled': false,
    'driverAi.provider': 'anthropic',
    'driverAi.model': '',
    'driverAi.effort': 'low',
    'driverAi.systemPrompt': '',
    'driverAi.maxCasesPerDriverPerDay': 3,
    'driverAi.feedbackTimeoutHours': 24,
    'ai.budget.driverDailyTokens': 40000,
    'ai.rateLimit.driverPerMinute': 2,
    'aiInsights.station.enabled': true,
    'aiInsights.session.enabled': true,
    'aiInsights.authorization.enabled': true,
    'aiInsights.reservation.enabled': true,
    'aiInsights.debounceSeconds': 120,
    'aiInsights.cooldownMinutes': 60,
    'aiInsights.siteIncidentThreshold': 3,
    'aiInsights.maxPerSitePerDay': 50,
    'aiInsights.primaryLanguage': 'en',
    'aiInsights.retentionDays': 90,
    'aiInsights.expireAfterDays': 7,
    'aiInsights.scope': 'all',
    'aiWorkers.networkSummary.enabled': false,
    'aiWorkers.stuckSessions.enabled': false,
    'aiWorkers.stuckSessions.idleMinutes': 90,
    'aiWorkers.stuckSessions.useModel': false,
    'aiWorkers.stuckSessions.offlineEndAfterHours': 24,
    'aiWorkers.tariffAnomalies.enabled': false,
    'aiWorkers.proposalTtlHours': 24,
    'sso.enabled': false,
    'sso.provider': '',
    'sso.entryPoint': '',
    'sso.issuer': 'evtivity-csms',
    'sso.certEnc': '',
    'sso.autoProvision': false,
    'sso.defaultRoleId': '',
    'sso.attributeMapping': '{"email":"email","firstName":"firstName","lastName":"lastName"}',
  };

  // Remap config file keys to their Enc DB counterparts (seed-settings.ts).
  // The explicit configuration is the env registration policy (when set) plus
  // the config file, which wins. A removed key and a secret-looking key with
  // no Enc mapping are skipped, so no secret lands as a plaintext row.
  const explicitSettings: Record<string, unknown> = {};
  if (envRegistrationPolicy === 'open' || envRegistrationPolicy === 'approval-required') {
    explicitSettings['ocpp.registrationPolicy'] = envRegistrationPolicy;
  }
  const mappedSeedSettings = mapSeedSettings(seedOverrides);
  for (const warning of mappedSeedSettings.warnings) console.warn(`  ${warning}`);
  Object.assign(explicitSettings, mappedSeedSettings.settings);

  // Merge: explicit configuration wins over built-in defaults for missing keys
  const mergedSettings = { ...defaultSettings, ...explicitSettings };

  // Encrypts every non-empty Enc value with SETTINGS_ENCRYPTION_KEY and fails
  // loud without the key: persisting credentials as plaintext would break the
  // "Enc suffix == encrypted at rest" contract (P12).
  const settingsRows = seedSettingRows(
    mergedSettings,
    process.env['SETTINGS_ENCRYPTION_KEY'] ?? '',
  );

  // Only missing keys are added. An existing value is the operator's (or the
  // migration default) and a rerun must not reset it (P7).
  const addedSettings = await db
    .insert(settings)
    .values(settingsRows)
    .onConflictDoNothing({ target: settings.key })
    .returning({ key: settings.key });
  console.log(
    `  ${String(addedSettings.length)} settings added, ${String(settingsRows.length - addedSettings.length)} existing kept.`,
  );
  // Enable Station Units goes through its writer: off is refused while a
  // station uses units, as on the settings route.
  const stationUnitsRow = settingsRows.find(
    (row) => row.key === SEED_STATION_UNITS_KEY && row.key in explicitSettings,
  );
  const explicitRows = settingsRows.filter(
    (row) => row.key in explicitSettings && row.key !== SEED_STATION_UNITS_KEY,
  );
  if (applyConfig && stationUnitsRow != null) {
    console.log(
      await applySeedStationUnitsSetting(stationUnitsRow.value, (value) =>
        writeStationUnitsSetting(value, 'upsert'),
      ),
    );
  }
  if (applyConfig && explicitRows.length > 0) {
    await db
      .insert(settings)
      .values(explicitRows)
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: sql`EXCLUDED.value`, updatedAt: new Date() },
      });
    console.log(`  ${String(explicitRows.length)} settings applied from seed.config.json and env.`);
  } else if (explicitRows.length > 0) {
    console.log(
      '  seed.config.json and env values only filled missing settings; pass --apply-config to overwrite existing ones.',
    );
  }
  if (applyConfig) {
    // Migrations insert some connection settings as blank placeholders
    // (smtp.host, smtp.port, smtp.from, ftp.*). On the freshly wiped database
    // the built-in defaults fill those, so a checkout without seed.config.json
    // still sends mail to Mailpit and uploads logs to the compose FTP server.
    // A non-blank value (migration or operator) is never replaced here.
    let filled = 0;
    for (const row of settingsRows) {
      if (row.key in explicitSettings || row.value === '' || row.value == null) continue;
      const updated = await db
        .update(settings)
        .set({ value: row.value, updatedAt: new Date() })
        .where(and(eq(settings.key, row.key), sql`${settings.value} = '""'::jsonb`))
        .returning({ key: settings.key });
      filled += updated.length;
    }
    console.log(`  ${String(filled)} blank settings filled with built-in defaults.`);
  }
  // Demo money uses the operator's currency, whatever the config set it to.
  clearSystemSettingsCache();
  const companyCurrency = await getCompanyCurrency();

  // ------ Pricing Holidays + Groups + Tariffs (always seeded) ------
  // Operators expect a working pricing schedule even in minimal mode so that
  // newly created stations resolve a tariff and the pricing UI is non-empty.

  // ------ Pricing Holidays ------
  const holidayRows = [
    { name: "New Year's Day", date: '2026-01-01' },
    { name: 'Martin Luther King Jr. Day', date: '2026-01-19' },
    { name: "Presidents' Day", date: '2026-02-16' },
    { name: 'Memorial Day', date: '2026-05-25' },
    { name: 'Independence Day', date: '2026-07-04' },
    { name: 'Labor Day', date: '2026-09-07' },
    { name: 'Thanksgiving', date: '2026-11-26' },
    { name: 'Christmas Day', date: '2026-12-25' },
  ];
  await db.insert(pricingHolidays).values(holidayRows).onConflictDoNothing();
  console.log(`  ${String(holidayRows.length)} pricing holidays created.`);

  // ------ Pricing Groups (seeded by migration) ------
  // Migration 0001_seed_defaults.sql seeds the six demo pricing groups
  // (pgr_seed*) and all their tariffs on every install. Look them up by name
  // for the demo assignments below instead of re-seeding them here.
  const PRICING_GROUP_NAMES = [
    'Time-of-Day Standard',
    'Premium DC Fast',
    'Fleet Discount',
    'Employee Benefit',
    'Seasonal Resort',
    'VIP',
  ];
  const existingGroups = await db
    .select({ id: pricingGroups.id, name: pricingGroups.name })
    .from(pricingGroups);
  const groupIdByName = new Map(existingGroups.map((g) => [g.name, g.id]));
  const createdPricingGroups = PRICING_GROUP_NAMES.map((name) => {
    const id = groupIdByName.get(name);
    if (id == null) {
      throw new Error(`Pricing group "${name}" not found. Run db:migrate before db:seed.`);
    }
    return { id };
  });
  console.log(
    `  ${String(createdPricingGroups.length)} pricing groups resolved from migration seed.`,
  );

  // ------ Station Message Templates (always seeded) ------
  // One row per state and display language. ON CONFLICT DO NOTHING so re-runs
  // don't overwrite operator edits. Defaults sourced from @evtivity/lib so
  // the API "Reset to default" handler can re-insert the same content.
  const stationMessageTemplateRows = STATION_MESSAGE_LANGUAGES.flatMap((language) =>
    Object.entries(STATION_MESSAGE_DEFAULTS[language]).map(([state, body]) => ({
      state,
      language,
      body,
    })),
  );
  await db
    .insert(stationMessageTemplates)
    .values(stationMessageTemplateRows)
    .onConflictDoNothing({
      target: [stationMessageTemplates.state, stationMessageTemplates.language],
    });
  console.log(`  ${String(stationMessageTemplateRows.length)} station message templates seeded.`);

  // The migration 0001 Main Office site gets the seeded electricity rates when
  // it has none (an operator's rates stay), with and without demo data.
  const mainOfficeRates = await ensureSiteElectricityRates(db, 'sit_000000000001');
  if (mainOfficeRates > 0) {
    console.log(`  ${String(mainOfficeRates)} electricity rate periods added to Main Office.`);
  }

  if (!seedDemo) {
    // When SEED_DEMO=false, only create roles, admin user, and permissions, then exit
    const argon2 = await import('argon2');
    const passwordHash = await argon2.hash(initialAdminPassword);

    const adminRoleId = await ensureRole('admin', 'Full system access', ['*']);
    await ensureRole('operator', 'Operational access', permissionCatalog.defaultsFor('operator'));
    await ensureRole(
      FLEET_MANAGER_ROLE_NAME,
      'Fleet access',
      permissionCatalog.defaultsFor(FLEET_MANAGER_ROLE_NAME),
    );
    await ensureRole(
      FINANCE_ROLE_NAME,
      'Finance access',
      permissionCatalog.defaultsFor(FINANCE_ROLE_NAME),
    );
    console.log('  4 roles ensured.');

    // An existing admin keeps its password: a rerun must never reset it.
    const adminUserId = await ensureUser({
      email: initialAdminEmail,
      passwordHash,
      firstName: 'Admin',
      lastName: 'User',
      roleId: adminRoleId,
      hasAllSiteAccess: true,
    });
    console.log(`  Admin user ensured (${initialAdminEmail}).`);

    const permRows = permissionCatalog.defaultsFor('admin').map((perm) => ({
      userId: adminUserId,
      permission: perm,
    }));
    await db.insert(userPermissions).values(permRows).onConflictDoNothing();
    console.log(`  ${String(permRows.length)} admin permissions created.`);

    console.log('Seed complete (SEED_DEMO=false).');
    await client.end();
    return;
  }

  // Demo installs run the CS-0001/CS-0002 simulators (fixtures of migration
  // 0001, inserted pending) like the compose dev fixture does. Before the demo
  // marker check, so a rerun also fixes a demo install seeded before this.
  const acceptedFixtures = await acceptPendingFixtureStations();
  if (acceptedFixtures.length > 0) {
    console.log(`  Accepted pending fixture stations: ${acceptedFixtures.join(', ')}.`);
  }

  // Before the demo marker check, so a demo seeded earlier also gets it on a rerun, and before the
  // demo invoices, which keep the seller details they were issued with.
  const { seedDemoSellerTax } = await import('./seed-demo-seller-tax.js');
  if ((await seedDemoSellerTax(client)) > 0) console.log('  Set the demo company tax ID.');
  // Before the demo marker check too, so a demo seeded earlier gets its documents on a rerun.
  const { seedDemoLegalDocuments } = await import('./seed-demo-legal-documents.js');
  const legalPublished = await seedDemoLegalDocuments();
  if (legalPublished.length > 0) {
    console.log(`  Published version 1 of the demo legal documents: ${legalPublished.join(', ')}.`);
  }
  const { seedDemoLegalRequirements } = await import('./seed-demo-legal-documents.js');
  const legalRequired = await seedDemoLegalRequirements();
  if (legalRequired.length > 0) {
    console.log(`  Set the demo legal document requirements: ${legalRequired.join(', ')}.`);
  }

  // The demo rows have no natural keys (random sessions, generated IDs), so
  // a second demo run would duplicate them instead of converging. CS-0003 is
  // the first demo station id; its presence marks an already-seeded demo.
  const [demoMarker] = await db
    .select({ id: chargingStations.id })
    .from(chargingStations)
    .where(eq(chargingStations.stationId, 'CS-0003'))
    .limit(1);
  if (demoMarker != null) {
    console.log('  Demo dataset already present (CS-0003 exists); skipping demo generation.');
    // Demo rows added after an install was seeded, each created only while missing.
    const { seedFleetAccountHistory, seedFleetUsersDemo } = await import('./seed-fleet-billing.js');
    const fleetUsers = await seedFleetUsersDemo(client);
    console.log(
      `  Demo fleet user: ${fleetUsers.fleetUser}, ${String(fleetUsers.fleetCards)} demo fleet RFID cards created.`,
    );
    const fleetHistory = await seedFleetAccountHistory(client, {
      now: new Date(),
      currency: companyCurrency,
    });
    console.log(
      `  Demo fleet history: ${String(fleetHistory.sessions)} account sessions added, ${String(fleetHistory.skippedBudget)} left out under the credit cap.`,
    );
    await seedDemoLegalAcceptancesStep();
    await seedFinanceDemoStep(new Date(), companyCurrency);
    // Seeded invoices get the snapshot an upgraded install's invoices get.
    await backfillInvoiceSnapshots(client);
    console.log('Seed complete (demo data skipped).');
    await client.end();
    return;
  }

  // The demo belongs in an empty inventory only: 2,000 stations beside real ones cannot be told
  // apart or removed again. The sites an install starts with do not count.
  const [ownSite] = await db
    .select({ name: sites.name })
    .from(sites)
    .where(notInArray(sites.name, STARTER_SITE_NAMES))
    .limit(1);
  if (ownSite != null) {
    console.log(
      `  This database already holds sites (${ownSite.name}): demo data is not added. For the demo, use an empty database.`,
    );
    console.log('Seed complete (demo data skipped).');
    await client.end();
    return;
  }

  // ------ Sites (20) ------
  // First 5 sites override to Saratoga Springs, NY area; rest use city-based coords
  const siteJitter = () => (Math.random() - 0.5) * 0.02; // ~1km offset
  const siteRows = SITE_NAMES.map((name, i) => {
    const loc = at(US_CITIES, i);
    const isSaratoga = i < 5;
    let lat: number;
    let lng: number;
    if (isSaratoga) {
      const coords = at(SARATOGA_COORDS, i);
      lat = coords.lat;
      lng = coords.lng;
    } else {
      const cityCoords = CITY_COORDS[loc.city];
      lat = cityCoords != null ? cityCoords.lat + siteJitter() : 43.338 + siteJitter();
      lng = cityCoords != null ? cityCoords.lng + siteJitter() : -73.696 + siteJitter();
    }
    const HOURS_OPTIONS = [
      'Mon-Fri 6:00 AM - 10:00 PM, Sat-Sun 8:00 AM - 8:00 PM',
      '24/7',
      'Mon-Sun 5:00 AM - 11:00 PM',
      'Mon-Fri 7:00 AM - 9:00 PM',
      'Mon-Sat 6:00 AM - 12:00 AM, Sun 8:00 AM - 10:00 PM',
      null,
    ];
    return {
      name,
      address: `${String(randomInt(100, 9999))} ${pick(['Main St', 'Oak Ave', 'Park Blvd', 'Market St', 'Broadway', 'First Ave', 'Elm Dr', 'Cedar Ln'])}`,
      city: isSaratoga ? 'Saratoga Springs' : loc.city,
      state: isSaratoga ? 'NY' : loc.state,
      postalCode: isSaratoga ? '12866' : loc.zip,
      country: 'US',
      latitude: lat.toFixed(6),
      longitude: lng.toFixed(6),
      timezone: isSaratoga
        ? 'America/New_York'
        : (STATE_TIMEZONES[loc.state] ?? 'America/New_York'),
      hoursOfOperation: at(HOURS_OPTIONS, i % HOURS_OPTIONS.length),
    };
  });
  const createdSites = await db.insert(sites).values(siteRows).returning({ id: sites.id });
  console.log(`  ${String(createdSites.length)} sites created.`);

  // ------ Vendors ------
  // vendors.name has no unique constraint; reuse existing rows by name so the
  // migration-seeded EVtivity vendor is not duplicated.
  const existingVendors = await db.select({ id: vendors.id, name: vendors.name }).from(vendors);
  const vendorIdByName = new Map(existingVendors.map((v) => [v.name, v.id]));
  const missingVendorRows = VENDOR_NAMES.filter((name) => !vendorIdByName.has(name)).map(
    (name) => ({ name }),
  );
  const insertedVendors =
    missingVendorRows.length > 0
      ? await db
          .insert(vendors)
          .values(missingVendorRows)
          .returning({ id: vendors.id, name: vendors.name })
      : [];
  const createdVendors = VENDOR_NAMES.map((name) => {
    const id = vendorIdByName.get(name) ?? insertedVendors.find((v) => v.name === name)?.id;
    if (id == null) throw new Error(`Vendor ${name} not created`);
    return { id, name };
  });
  console.log(
    `  ${String(createdVendors.length)} vendors ready (${String(insertedVendors.length)} created).`,
  );
  const evtivityVendorId = createdVendors.find((v) => v.name === 'EVtivity')?.id;
  if (evtivityVendorId == null) {
    throw new Error('Required vendor (EVtivity) not created');
  }

  // ------ Charging Stations (2000) ------
  // Stations 1-1000 (indices 0-999): OCPP 2.1
  // Stations 1001-2000 (indices 1000-1999): OCPP 1.6
  // About 1 in 5 demo stations is switched off by an operator. Availability is
  // computed from that and the connectors, so it is not seeded directly.
  const disabledReasons: Array<'operator' | null> = [null, null, null, null, 'operator'];
  // Hash default password for SP1/SP2 stations (matches simulator default STATION_PASSWORD=password)
  const stationPasswordHash = await argon2.hash('password', { ...STATION_PASSWORD_HASH_OPTIONS });
  // Track Saratoga Springs site IDs for station-level coordinate assignment
  const saratogaSiteIds = new Set(createdSites.slice(0, 5).map((s) => s.id));
  const saratogaSiteCoords = new Map<string, { lat: number; lng: number }>();
  for (let si = 0; si < 5; si++) {
    const site = at(createdSites, si);
    const coords = at(SARATOGA_COORDS, si);
    saratogaSiteCoords.set(site.id, coords);
  }

  const stationModels: Array<{
    model: string;
    power: number;
    type: string;
    amps: number;
    outputs?: number;
  }> = [];
  const stationJitter = () => (Math.random() - 0.5) * 0.004; // ~200m offset
  const stationRows = Array.from({ length: 2000 }, (_, i) => {
    const ocppProtocol = demoStationProtocol(i);
    const is16 = !isOcpp2x(ocppProtocol);
    const siteRef = pick(createdSites);
    const modelInfo = is16 ? pick(STATION_MODELS_16) : pick(STATION_MODELS);
    stationModels.push(modelInfo);
    const disabledReason = pick(disabledReasons);
    // Simulator stations start offline; the CSS process sets them online when it connects.
    const isOnline = false;
    // Vary load priority: ~15% high (8-10), ~15% low (1-3), rest default (5)
    let loadPriority = 5;
    if (i % 7 === 0) loadPriority = randomInt(8, 10);
    else if (i % 7 === 1) loadPriority = randomInt(1, 3);
    // 2.x stations (every third 2.0.1, the rest 2.1): SP0 (1-200), SP1 (201-900), SP2 (901-950), SP3 (951-1000)
    // 1.6 stations: SP0 (1001-1500), SP1 (1501-2000)
    let securityProfile = 1;
    let passwordHash: string | null = stationPasswordHash;
    if (is16) {
      // 1.6 stations: SP0 for indices 1000-1499, SP1 for indices 1500-1999
      if (i < 1500) {
        securityProfile = 0;
        passwordHash = null;
      } else {
        securityProfile = 1;
      }
    } else {
      // 2.x stations: SP0 for indices 0-199, SP1 for 200-899, SP2 for 900-949, SP3 for 950-999
      if (i < 200) {
        securityProfile = 0;
        passwordHash = null;
      } else if (i >= 900 && i < 950) {
        securityProfile = 2;
      } else if (i >= 950) {
        securityProfile = 3;
        passwordHash = null;
      }
    }
    // Add station-level coords for stations at Saratoga Springs sites (~200m jitter)
    const isSaratogaSite = saratogaSiteIds.has(siteRef.id);
    const siteCoords = saratogaSiteCoords.get(siteRef.id);
    return {
      // CS numbering starts at CS-0003: CS-0001/CS-0002 are the baseline
      // fixtures seeded by migration 0001 and station_id is globally unique.
      // IOCHARGER-* ids are reserved for the real-hardware dev fixtures
      // created by seed-dev-stations.ts and are never part of the demo set.
      stationId: `CS-${padNum(i + 3, 4)}`,
      siteId: siteRef.id,
      vendorId: evtivityVendorId,
      model: modelInfo.model,
      serialNumber: `SN-${String(2024 + Math.floor(i / 100))}-${padNum(i + 1, 4)}`,
      firmwareVersion: `${String(randomInt(1, 3))}.${String(randomInt(0, 9))}.${String(randomInt(0, 20))}`,
      iccid: `8901${padNum(randomInt(10, 99), 2)}${padNum(i + 1, 13)}`.slice(0, 20),
      imsi: `${String(randomInt(310, 316))}${padNum(randomInt(10, 99), 2)}${padNum(i + 1, 10)}`.slice(
        0,
        15,
      ),
      disabledReason,
      availability: disabledReason == null ? ('available' as const) : ('unavailable' as const),
      onboardingStatus: 'accepted' as const,
      isOnline,
      lastHeartbeat: null,
      loadPriority,
      securityProfile,
      ocppProtocol,
      basicAuthPasswordHash: passwordHash,
      isSimulator: true,
      latitude:
        isSaratogaSite && siteCoords != null
          ? (siteCoords.lat + stationJitter()).toFixed(6)
          : undefined,
      longitude:
        isSaratogaSite && siteCoords != null
          ? (siteCoords.lng + stationJitter()).toFixed(6)
          : undefined,
    };
  });
  const createdStations = await db
    .insert(chargingStations)
    .values(stationRows)
    .returning({ id: chargingStations.id });
  console.log(`  ${String(createdStations.length)} charging stations created.`);

  // Pair every is_simulator=true row with a css_stations row so
  // SimulatorManager boots them on its 5s poll. target_url must be reachable
  // from the CSS container, not from where this seed runs, so it cannot
  // reuse OCPP_SERVER_URL (the host .env points that at localhost). SP3 rows
  // are inserted disabled because client cert PEMs aren't available here.
  const ocppWsUrl = process.env['SEED_CSS_TARGET_URL'] ?? 'ws://ocpp:7103';
  const ocppTlsUrl = process.env['SEED_CSS_TLS_TARGET_URL'] ?? 'wss://ocpp:8443';
  const simulatorRows = stationRows.filter((s) => s.isSimulator);
  // css_evses (the simulator's hardware spec) is seeded after the EVSE and
  // connector inventory is built below, so the simulator mirrors the exact
  // same hardware. A mismatch leaves CSMS connectors permanently unavailable:
  // the simulator never sends StatusNotification for EVSEs it does not have.
  const cssStationIdByOcppId = new Map<string, string>();
  if (simulatorRows.length > 0) {
    const cssStationRows = simulatorRows.map((s) => ({
      stationId: s.stationId,
      targetUrl: s.securityProfile >= 2 ? ocppTlsUrl : ocppWsUrl,
      password: s.securityProfile === 3 ? null : 'password',
      sourceType: 'seed',
      enabled: s.securityProfile !== 3,
    }));
    const createdCssStations = await db
      .insert(cssStations)
      .values(cssStationRows)
      .returning({ id: cssStations.id, stationId: cssStations.stationId });
    for (const row of createdCssStations) {
      cssStationIdByOcppId.set(row.stationId, row.id);
    }
    console.log(`  ${String(createdCssStations.length)} css_stations rows seeded for simulators.`);
  }

  // ------ Site Load Management (hierarchical model) ------
  const loadMgmtRows = createdSites.slice(0, 8).map((site, i) => ({
    siteId: site.id,
    strategy: DEMO_LOAD_STRATEGIES[i % DEMO_LOAD_STRATEGIES.length] ?? 'equal_share',
    isEnabled: i < 5,
  }));
  await db.insert(siteLoadManagement).values(loadMgmtRows);
  console.log(`  ${String(loadMgmtRows.length)} site load management configs created.`);

  // ------ Panels and Circuits ------
  // Every site's transformers, switchboards and panelboards are sized to its
  // stations' connected load after the connectors exist (seedSitePower, run
  // by seedDemoFeatures below, seed-site-power.ts).

  // ------ EVSEs (400 - 2 per station) and Connectors (400) ------
  // All connectors start unavailable. The CSS simulator sets them available via StatusNotification after connecting.
  const connectorStatuses: Array<
    'available' | 'occupied' | 'reserved' | 'unavailable' | 'faulted'
  > = ['unavailable'];
  const evseRows: Array<{
    stationId: string;
    evseId: number;
    status: 'available' | 'occupied' | 'reserved' | 'unavailable' | 'faulted';
  }> = [];
  const evseStationIdx: number[] = [];
  let autoCreateGapCount = 0;
  // EVSEs deliberately absent from the CSMS inventory but present on the
  // simulator hardware, so the simulator reports them and CSMS auto-creates.
  const autoCreateGapEvses: Array<{ stationIdx: number; evseId: number }> = [];
  for (let i = 0; i < createdStations.length; i++) {
    const is16 = !isOcpp2x(at(stationRows, i).ocppProtocol);
    // 1.6 stations get 1-2 connectors, each with its own EVSE (EVSE N / connector N).
    // 2.x stations get 2 EVSEs, a DC split system one per satellite
    // (`STATION_MODELS` outputs): no single dispenser gets three or more.
    const numEvses = is16 ? randomInt(1, 2) : (at(stationModels, i).outputs ?? 2);
    // For every 10th 2.x station, skip the last EVSE so the simulator triggers auto-creation
    const maxEvse = !is16 && i % 10 === 0 ? numEvses - 1 : numEvses;
    if (!is16 && i % 10 === 0) {
      autoCreateGapCount++;
      autoCreateGapEvses.push({ stationIdx: i, evseId: numEvses });
    }
    for (let e = 1; e <= maxEvse; e++) {
      evseRows.push({
        stationId: at(createdStations, i).id,
        evseId: e,
        status: pick(connectorStatuses),
      });
      evseStationIdx.push(i);
    }
  }
  console.log(
    `  ${String(autoCreateGapCount)} stations have missing EVSEs for auto-creation testing.`,
  );
  const createdEvses = await db
    .insert(evses)
    .values(evseRows)
    .returning({ id: evses.id, stationId: evses.stationId });
  console.log(`  ${String(createdEvses.length)} EVSEs created.`);

  // Create connectors - some EVSEs get multiple connectors
  // DC fast chargers (CCS1 >= 50kW): a small share (~1 in 17) get a second,
  // legacy CHAdeMO connector. AC Type1 (J1772) stations: ~33% get a second Type1.
  const connectorRows: Array<{
    evseId: string;
    connectorId: number;
    status: 'available' | 'occupied' | 'reserved' | 'unavailable' | 'faulted';
    connectorType: string;
    maxPowerKw: string;
    maxCurrentAmps: number;
  }> = [];
  for (let i = 0; i < createdEvses.length; i++) {
    const stationIdx = at(evseStationIdx, i);
    const is16 = !isOcpp2x(at(stationRows, stationIdx).ocppProtocol);
    const modelInfo = at(stationModels, stationIdx);
    const evse = at(createdEvses, i);

    // Primary connector. OCPP 1.6 connector N is EVSE N / connector N, the
    // numbering the 1.6 StatusNotification handler and the simulator use.
    // 2.x connectors start at 1 per EVSE.
    connectorRows.push({
      evseId: evse.id,
      connectorId: is16 ? at(evseRows, i).evseId : 1,
      status: pick(connectorStatuses),
      connectorType: modelInfo.type,
      maxPowerKw: String(modelInfo.power),
      maxCurrentAmps: modelInfo.amps,
    });

    // 1.6 stations: 1 connector per EVSE (1:1 mapping), no secondary connectors
    if (is16) continue;

    // Secondary connector for multi-connector EVSEs (2.x only). CHAdeMO is rare
    // in the US and being phased out, so only a small share of DC fast chargers
    // carry one as a legacy second plug.
    if (modelInfo.type === 'CCS1' && modelInfo.power >= 50 && i % 17 === 0) {
      connectorRows.push({
        evseId: evse.id,
        connectorId: 2,
        status: pick(connectorStatuses),
        connectorType: 'CHAdeMO',
        maxPowerKw: String(Math.min(modelInfo.power, 50)),
        maxCurrentAmps: Math.min(modelInfo.amps, 125),
      });
    } else if (modelInfo.type === 'Type1' && i % 3 === 0) {
      connectorRows.push({
        evseId: evse.id,
        connectorId: 2,
        status: pick(connectorStatuses),
        connectorType: 'Type1',
        maxPowerKw: String(demoAcConnectorKw(32)),
        maxCurrentAmps: 32,
      });
    }
  }
  await db.insert(connectors).values(connectorRows);
  console.log(`  ${String(connectorRows.length)} connectors created.`);

  // ------ CSS EVSEs (simulator hardware spec) ------
  // Mirror the CSMS EVSE/connector inventory onto each simulator, plus the
  // deliberately-skipped auto-creation EVSEs (the simulator must have those
  // so it reports them and CSMS auto-creates the missing rows).
  if (cssStationIdByOcppId.size > 0) {
    const evseMetaByUuid = new Map(
      createdEvses.map((evse, i) => [
        evse.id,
        { stationIdx: at(evseStationIdx, i), evseId: at(evseRows, i).evseId },
      ]),
    );
    const cssEvseSpecs: Array<{
      stationIdx: number;
      evseId: number;
      connectorId: number;
      connectorType: string;
      maxPowerKw: number;
    }> = [];
    for (const conn of connectorRows) {
      const meta = evseMetaByUuid.get(conn.evseId);
      if (meta == null) continue;
      cssEvseSpecs.push({
        stationIdx: meta.stationIdx,
        evseId: meta.evseId,
        connectorId: conn.connectorId,
        connectorType: conn.connectorType,
        maxPowerKw: Number(conn.maxPowerKw),
      });
    }
    for (const gap of autoCreateGapEvses) {
      const modelInfo = at(stationModels, gap.stationIdx);
      cssEvseSpecs.push({
        stationIdx: gap.stationIdx,
        evseId: gap.evseId,
        connectorId: 1,
        connectorType: modelInfo.type,
        maxPowerKw: modelInfo.power,
      });
    }
    const cssEvseRows = cssEvseSpecs.flatMap((spec) => {
      const ocppStationId = at(stationRows, spec.stationIdx).stationId;
      const cssStationId = cssStationIdByOcppId.get(ocppStationId);
      if (cssStationId == null) return [];
      const connectorType = mapConnectorTypeToCss(spec.connectorType);
      // Every base demo site is in the US: AC on a 2-pole 208 V circuit, DC on 480Y/277 V.
      const supply = cssEvseSupply(connectorType, 'US');
      return [
        {
          cssStationId,
          evseId: spec.evseId,
          connectorId: spec.connectorId,
          connectorType,
          maxPowerW: Math.round(spec.maxPowerKw * 1000),
          phases: supply.phases,
          voltage: supply.voltage,
        },
      ];
    });
    if (cssEvseRows.length > 0) {
      await db.insert(cssEvses).values(cssEvseRows);
      console.log(
        `  ${String(cssEvseRows.length)} css_evses rows seeded (mirroring station hardware).`,
      );
    }
  }

  // ------ Roles ------
  // Insert when missing: migration 0001 and the migrate container's
  // seed:admin step create these roles before this script runs.
  const operatorPermissions = [
    'stations:*',
    'sessions:*',
    'drivers:*',
    'sites:*',
    'pricing:*',
    'fleets:*',
    'tokens:*',
    'dashboard:*',
    'reservations:*',
    'notifications:*',
    'support:*',
    'ocpi:*',
    'pnc:*',
    'payments:*',
    'load-management:*',
    'logs:*',
  ];
  const adminRoleId = await ensureRole('admin', 'Full system access', ['*']);
  const operatorRoleId = await ensureRole(
    'operator',
    'Day-to-day operations access',
    operatorPermissions,
  );
  await ensureRole('viewer', 'Read-only access', []);
  await ensureRole(
    FLEET_MANAGER_ROLE_NAME,
    'Fleet access',
    permissionCatalog.defaultsFor(FLEET_MANAGER_ROLE_NAME),
  );
  await ensureRole(
    FINANCE_ROLE_NAME,
    'Finance access',
    permissionCatalog.defaultsFor(FINANCE_ROLE_NAME),
  );
  console.log('  5 roles ensured.');

  // ------ Users (20) ------
  const passwordHash = await argon2.hash('admin123');
  const adminPasswordHash = await argon2.hash(initialAdminPassword);
  const userRows = [
    {
      email: initialAdminEmail,
      passwordHash: adminPasswordHash,
      firstName: 'Admin',
      lastName: 'User',
      roleId: adminRoleId,
      hasAllSiteAccess: true,
    },
    // Operators 1-3: all-site access
    ...Array.from({ length: 3 }, (_, i) => ({
      email: `operator${String(i + 1)}@evtivity.local`,
      passwordHash,
      firstName: at(FIRST_NAMES, i),
      lastName: at(LAST_NAMES, i),
      roleId: operatorRoleId,
      hasAllSiteAccess: true,
    })),
    // Operators 4-9: specific site assignments (added below)
    ...Array.from({ length: 6 }, (_, i) => ({
      email: `operator${String(i + 4)}@evtivity.local`,
      passwordHash,
      firstName: at(FIRST_NAMES, i + 3),
      lastName: at(LAST_NAMES, i + 3),
      roleId: operatorRoleId,
    })),
  ];
  // Existing users (the admin from seed:admin) keep their password.
  const createdUserRows = await db
    .insert(users)
    .values(userRows)
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  console.log(`  ${String(createdUserRows.length)} users created.`);

  // ------ User Permissions ------
  const createdUsers = await db.select({ id: users.id, roleId: users.roleId }).from(users);

  const permRows: { userId: string; permission: string }[] = [];
  // Only the admin and operator rows above: a rerun must not give a user of
  // another role (the demo fleet user) the operator defaults.
  for (const u of createdUsers) {
    if (u.roleId !== adminRoleId && u.roleId !== operatorRoleId) continue;
    const defaults = permissionCatalog.defaultsFor(u.roleId === adminRoleId ? 'admin' : 'operator');
    for (const perm of defaults) {
      permRows.push({ userId: u.id, permission: perm });
    }
  }
  if (permRows.length > 0) {
    await db.insert(userPermissions).values(permRows).onConflictDoNothing();
  }
  console.log(`  ${String(permRows.length)} user permission rows created.`);

  // ------ User Site Assignments ------
  // Operators 4-9 (indices 3-8 in the operator list) get specific site assignments
  // Distribute 20 sites across 6 operators so each has 3-5 sites with some overlap
  const operatorUsers = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(
      sql`${users.email} IN ('operator4@evtivity.local','operator5@evtivity.local','operator6@evtivity.local','operator7@evtivity.local','operator8@evtivity.local','operator9@evtivity.local')`,
    );

  // Site distribution: each operator gets a slice of sites with some overlap
  const siteSlices: number[][] = [
    [0, 1, 2, 3, 4], // operator4: 5 sites (Main Campus through University Garage)
    [3, 4, 5, 6], // operator5: 4 sites (Central Mall through Hospital Complex)
    [6, 7, 8, 9, 10], // operator6: 5 sites (Hospital Complex through Sports Arena)
    [10, 11, 12], // operator7: 3 sites (Sports Arena through Office Tower)
    [12, 13, 14, 15, 16], // operator8: 5 sites (Office Tower through Community Center)
    [16, 17, 18, 19], // operator9: 4 sites (Community Center through Mountain Lodge)
  ];

  const siteAssignmentRows: { userId: string; siteId: string }[] = [];
  for (const opUser of operatorUsers) {
    const opIndex = Number(opUser.email.replace('operator', '').replace('@evtivity.local', '')) - 4;
    const siteIndices = siteSlices[opIndex];
    if (siteIndices == null) continue;
    for (const si of siteIndices) {
      const site = createdSites[si];
      if (site == null) continue;
      siteAssignmentRows.push({ userId: opUser.id, siteId: site.id });
    }
  }

  if (siteAssignmentRows.length > 0) {
    await db.insert(userSiteAssignments).values(siteAssignmentRows).onConflictDoNothing();
  }
  console.log(`  ${String(siteAssignmentRows.length)} user site assignments created.`);

  // ------ Drivers (150) ------
  const driverRows = Array.from({ length: 150 }, (_, i) => ({
    firstName: at(FIRST_NAMES, i),
    lastName: at(LAST_NAMES, i),
    email: `driver${String(i + 1)}@example.com`,
    phone: `+1${String(randomInt(200, 999))}${String(randomInt(1000000, 9999999))}`,
    isActive: Math.random() > 0.05,
    emailVerified: true,
  }));
  const createdDrivers = await db.insert(drivers).values(driverRows).returning({ id: drivers.id });
  console.log(`  ${String(createdDrivers.length)} drivers created.`);

  // ------ Portal Test Driver (1) ------
  // drivers.email has no unique constraint, so select-then-insert: the migrate
  // container's seed:driver step may have already created this driver.
  const driverPasswordHash = await argon2.hash('driver123');
  let [portalTestDriver] = await db
    .select({ id: drivers.id })
    .from(drivers)
    .where(eq(drivers.email, 'driver@evtivity.local'))
    .limit(1);
  if (portalTestDriver == null) {
    [portalTestDriver] = await db
      .insert(drivers)
      .values({
        firstName: 'Test',
        lastName: 'Driver',
        email: 'driver@evtivity.local',
        phone: '+15551234567',
        passwordHash: driverPasswordHash,
        registrationSource: 'portal',
        isActive: true,
        emailVerified: true,
      })
      .returning({ id: drivers.id });
  }
  if (portalTestDriver == null) throw new Error('Failed to create portal test driver');
  console.log('  Portal test driver created.');

  // ------ Driver Tokens (200) ------
  const tokenTypes = ['ISO14443', 'ISO15693'];
  const tokenRows = createdDrivers.slice(0, 150).flatMap((driver, i) => {
    const tokens = [
      {
        driverId: driver.id,
        idToken: `RFID-${padNum(i + 1, 6)}`,
        tokenType: 'ISO14443',
        isActive: true,
      },
    ];
    if (i < 50) {
      const tt = pick(tokenTypes);
      tokens.push({
        driverId: driver.id,
        idToken: `${tt}-${padNum(i + 1000, 6)}`,
        tokenType: tt,
        isActive: Math.random() > 0.1,
      });
    }
    return tokens;
  });
  await db.insert(driverTokens).values(tokenRows);
  console.log(`  ${String(tokenRows.length)} driver tokens created.`);

  // ------ Driver Payment Methods (all drivers) ------
  const cardBrands = ['visa', 'mastercard', 'amex'];
  const paymentMethodRows = createdDrivers.map((driver, i) => ({
    driverId: driver.id,
    provider: 'simulated',
    providerCustomerId: `cus_sim_${padNum(i + 1, 6)}`,
    providerPaymentMethodId: i === 0 ? REBILL_DEMO_METHOD_ID : `pm_sim_${padNum(i + 1, 6)}`,
    cardBrand: cardBrands[i % cardBrands.length] ?? 'visa',
    cardLast4: '4242',
    isDefault: true,
  }));
  await db.insert(driverPaymentMethods).values(paymentMethodRows);
  await db
    .insert(driverPaymentCustomers)
    .values(
      paymentMethodRows.map((row) => ({
        driverId: row.driverId,
        provider: row.provider,
        providerCustomerId: row.providerCustomerId,
      })),
    )
    .onConflictDoNothing();
  console.log(`  ${String(paymentMethodRows.length)} driver payment methods created.`);

  // ------ Vehicles (120) ------
  const vehicleRows = createdDrivers.slice(0, 120).map((driver, i) => {
    const evMake = pick(EV_MAKES);
    const model = pick(evMake.models);
    return {
      driverId: driver.id,
      make: evMake.make,
      model,
      ...demoVehicleLook(model, driver.id),
      year: String(randomInt(2020, 2025)),
      vin: `${String(i + 1).padStart(4, '0')}ABCDEF${String(randomInt(10000, 99999))}`.slice(0, 17),
      licensePlate: `${String.fromCharCode(65 + randomInt(0, 25))}${String.fromCharCode(65 + randomInt(0, 25))}${String.fromCharCode(65 + randomInt(0, 25))}-${padNum(randomInt(1000, 9999), 4)}`,
    };
  });
  await db.insert(vehicles).values(vehicleRows);
  console.log(`  ${String(vehicleRows.length)} vehicles created.`);

  // ------ Fleets (15) ------
  const fleetRows = FLEET_NAMES.map((name) => ({
    name,
    description: `${name} - managed EV fleet`,
  }));
  const createdFleets = await db.insert(fleets).values(fleetRows).returning({ id: fleets.id });
  console.log(`  ${String(createdFleets.length)} fleets created.`);

  // ------ Fleet-Driver assignments (5-15 per fleet) ------
  // Members since before the oldest demo session, so the fleet totals hold their sessions.
  const memberSince = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
  const fleetDriverRows: Array<{ fleetId: string; driverId: string; createdAt: Date }> = [];
  const assignedPairs = new Set<string>();
  for (const fleet of createdFleets) {
    const count = randomInt(5, 15);
    for (let j = 0; j < count; j++) {
      const driver = pick(createdDrivers);
      const key = `${fleet.id}-${driver.id}`;
      if (!assignedPairs.has(key)) {
        assignedPairs.add(key);
        fleetDriverRows.push({ fleetId: fleet.id, driverId: driver.id, createdAt: memberSince });
      }
    }
  }
  if (fleetDriverRows.length > 0) {
    await db.insert(fleetDrivers).values(fleetDriverRows);
  }
  console.log(`  ${String(fleetDriverRows.length)} fleet-driver assignments created.`);

  // ------ Fleet-Station assignments (3-6 per fleet) ------
  const fleetStationRows: Array<{ fleetId: string; stationId: string }> = [];
  const fleetStationPairs = new Set<string>();
  for (const fleet of createdFleets) {
    const count = randomInt(3, 6);
    for (let j = 0; j < count; j++) {
      const station = pick(createdStations);
      const key = `${fleet.id}-${station.id}`;
      if (!fleetStationPairs.has(key)) {
        fleetStationPairs.add(key);
        fleetStationRows.push({ fleetId: fleet.id, stationId: station.id });
      }
    }
  }
  if (fleetStationRows.length > 0) {
    await db.insert(fleetStations).values(fleetStationRows);
  }
  console.log(`  ${String(fleetStationRows.length)} fleet-station assignments created.`);

  // ------ Pricing Group Station assignments (100) ------
  const pgStationRows: Array<{ pricingGroupId: string; stationId: string }> = [];
  const pgStationPairs = new Set<string>();
  for (let i = 0; i < createdStations.length; i++) {
    const pg = at(createdPricingGroups, i);
    const station = at(createdStations, i);
    const key = `${pg.id}-${station.id}`;
    if (!pgStationPairs.has(key)) {
      pgStationPairs.add(key);
      pgStationRows.push({ pricingGroupId: pg.id, stationId: station.id });
    }
  }
  await db.insert(pricingGroupStations).values(pgStationRows);
  console.log(`  ${String(pgStationRows.length)} pricing-group-station assignments created.`);

  // ------ Pricing Group Fleet assignments (one per fleet, roughly half the fleets) ------
  const pgFleetRows: Array<{ pricingGroupId: string; fleetId: string }> = [];
  const pgFleetIds = new Set<string>();
  for (let i = 0; i < createdFleets.length; i++) {
    if (i % 2 !== 0) continue;
    const pg = pick(createdPricingGroups);
    const fleet = at(createdFleets, i);
    if (!pgFleetIds.has(fleet.id)) {
      pgFleetIds.add(fleet.id);
      pgFleetRows.push({ pricingGroupId: pg.id, fleetId: fleet.id });
    }
  }
  if (pgFleetRows.length > 0) {
    await db.insert(pricingGroupFleets).values(pgFleetRows);
  }
  console.log(`  ${String(pgFleetRows.length)} pricing-group-fleet assignments created.`);

  // ------ Pricing Group Site assignments (one per site, roughly half the sites) ------
  const pgSiteRows: Array<{ pricingGroupId: string; siteId: string }> = [];
  const pgSiteIds = new Set<string>();
  for (let i = 0; i < createdSites.length; i++) {
    if (i % 2 !== 0) continue;
    const pg = pick(createdPricingGroups);
    const site = at(createdSites, i);
    if (!pgSiteIds.has(site.id)) {
      pgSiteIds.add(site.id);
      pgSiteRows.push({ pricingGroupId: pg.id, siteId: site.id });
    }
  }
  if (pgSiteRows.length > 0) {
    await db.insert(pricingGroupSites).values(pgSiteRows);
  }
  console.log(`  ${String(pgSiteRows.length)} pricing-group-site assignments created.`);

  // ------ Electricity rate periods (one default + one weekday peak per site) ------
  const electricityRateRows = createdSites.flatMap((site) => seedElectricityRateRows(site.id));
  const siteRatePeriods = new Map<string, ElectricityRatePeriod[]>();
  for (let i = 0; i < electricityRateRows.length; i += 500) {
    const inserted = await db
      .insert(siteElectricityRatePeriods)
      .values(electricityRateRows.slice(i, i + 500))
      .returning();
    for (const row of inserted) {
      const list = siteRatePeriods.get(row.siteId) ?? [];
      list.push({
        id: row.id,
        siteId: row.siteId,
        name: row.name,
        ratePerKwh: row.ratePerKwh,
        restrictions: row.restrictions as ElectricityRatePeriodRestrictions | null,
        priority: row.priority,
        isDefault: row.isDefault,
      });
      siteRatePeriods.set(row.siteId, list);
    }
  }
  const siteTimezones = new Map(
    createdSites.map((site, i) => [site.id, at(siteRows, i).timezone] as const),
  );
  console.log(
    `  ${String(electricityRateRows.length)} electricity rate periods created across ${String(createdSites.length)} sites.`,
  );

  // ------ VIP Pricing Group Driver assignment ------
  await db.insert(pricingGroupDrivers).values({
    pricingGroupId: at(createdPricingGroups, 5).id,
    driverId: portalTestDriver.id,
  });
  console.log('  VIP pricing group assigned to driver@evtivity.local.');

  // ------ Charging Sessions (DEMO_SESSION_HISTORY ended, plus a few active) ------
  const sessionStatuses: Array<'completed' | 'faulted'> = [
    'completed',
    'completed',
    'completed',
    'completed',
    'completed',
    'completed',
    'completed',
    'completed',
    'completed',
    'faulted',
  ];
  // Active sessions go only on security profile 3 stations: their simulators are disabled,
  // so a seeded session never holds an EVSE that a simulator or a portal driver starts on.
  const activeSessionStationIdxs = stationRows
    .flatMap((s, idx) => (s.securityProfile === 3 ? [idx] : []))
    .slice(0, DEMO_ACTIVE_SESSION_COUNT);
  // Sessions per site follow its ports, so Top Utilization by Site comes out even.
  const siteEvseIdxs = new Map<string, number[]>(createdSites.map((site) => [site.id, []]));
  evseStationIdx.forEach((stationIdx, evseIdx) => {
    siteEvseIdxs.get(at(stationRows, stationIdx).siteId)?.push(evseIdx);
  });
  // The fleet's rolling account history (seedFleetAccountHistory) charges on the
  // first demo station; its site's base sessions make room for those hours and
  // stay off that station, so no fleet session is left out for a base session.
  const historyNow = new Date();
  const accountEvseIds = new Set(
    createdEvses.filter((e) => e.stationId === at(createdStations, 0).id).map((e) => e.id),
  );
  const baseEvseIdxs = new Map(
    [...siteEvseIdxs].map(([siteId, idxs]) => {
      const free = idxs.filter((idx) => !accountEvseIds.has(at(createdEvses, idx).id));
      return [siteId, free.length > 0 ? free : idxs] as const;
    }),
  );
  const accountStationKw = Math.max(
    0,
    ...connectorRows.filter((c) => accountEvseIds.has(c.evseId)).map((c) => Number(c.maxPowerKw)),
  );
  const historyPlans = planDemoSessionHistory(
    [...siteEvseIdxs].map(([key, idxs]) => ({ key, ports: idxs.length })),
    {
      total: DEMO_SESSION_HISTORY.sessions,
      days: DEMO_SESSION_HISTORY.days,
      now: historyNow,
      others: new Map([
        [
          at(stationRows, 0).siteId,
          // The sessions the fleet seed keeps: one EVSE never holds two at once.
          selectFleetHistory({
            candidates: fleetHistoryCandidates(historyNow, accountStationKw),
            existingIds: new Set(),
            evseIds: [...accountEvseIds],
            busy: [],
            budgetCents: null,
          }).sessions,
        ],
      ]),
      portHoursPerDay: DEMO_SESSION_HISTORY.portHoursPerDay,
      siteVariation: DEMO_SESSION_HISTORY.siteVariation,
      durationSpread: DEMO_SESSION_HISTORY.durationSpread,
      rand: Math.random,
    },
  );
  const sessionPlans: Array<{
    status: 'active' | 'completed' | 'faulted';
    stationIdx: number;
    evseIdx: number | null;
    startedAt: Date;
    endedAt: Date | null;
  }> = [
    ...historyPlans.map((plan) => {
      const idxs = baseEvseIdxs.get(plan.siteKey) ?? [];
      const evseIdx = at(idxs, plan.portIndex % idxs.length);
      return {
        status: pick(sessionStatuses),
        stationIdx: at(evseStationIdx, evseIdx),
        evseIdx,
        startedAt: plan.startedAt,
        endedAt: plan.endedAt,
      };
    }),
    ...activeSessionStationIdxs.map((stationIdx) => ({
      status: 'active' as const,
      stationIdx,
      evseIdx: null,
      startedAt: new Date(Date.now() - randomInt(5, 60) * 60 * 1000),
      endedAt: null,
    })),
  ];
  const stopReasons = [
    'EVDisconnected',
    'Local',
    'Remote',
    'PowerLoss',
    'EmergencyStop',
    'DeAuthorized',
  ];

  const sessionRows: Array<{
    currency: string;
    stationId: string;
    siteId: SQL<string | null>;
    evseId: string;
    connectorId: string;
    driverId: string;
    transactionId: string;
    status: 'active' | 'completed' | 'faulted';
    startedAt: Date;
    endedAt: Date | null;
    meterStart: number;
    meterStop: number | null;
    energyDeliveredWh: string | null;
    stoppedReason: string | null;
    currentCostCents: number | null;
    finalCostCents: number | null;
    netCents: number;
    taxCents: number;
    costBreakdown: SessionCostBreakdown;
    electricityCostCents: number | null;
  }> = [];

  for (let i = 0; i < sessionPlans.length; i++) {
    const { status, stationIdx, evseIdx, startedAt, endedAt } = at(sessionPlans, i);
    const stationEvses =
      evseIdx == null
        ? createdEvses.filter((e) => e.stationId === at(createdStations, stationIdx).id)
        : [];
    const evse =
      evseIdx != null
        ? at(createdEvses, evseIdx)
        : stationEvses.length > 0
          ? pick(stationEvses)
          : at(createdEvses, i);
    const driver = pick(createdDrivers);
    const meterStart = randomInt(0, 500000);
    const energyWh = randomInt(500, 80000);
    const meterStop = status !== 'active' ? meterStart + energyWh : null;
    // Cost: ~$0.15-0.30/kWh, so cents = energyWh / 1000 * 15-30
    const costCents = Math.round((energyWh / 1000) * randomInt(15, 30));
    // A faulted session is not billed: it costs nothing, as the payment gate
    // and the stale-session cleanup leave a real one.
    const billedCents = status === 'faulted' ? 0 : costCents;
    // Operator electricity cost from the site's rate periods, as the session
    // end projection computes it (the period in force at the end time).
    const stationSiteId = at(stationRows, stationIdx).siteId;
    const electricityCostCents =
      endedAt != null
        ? seedSessionElectricityCostCents(
            siteRatePeriods.get(stationSiteId) ?? [],
            energyWh,
            endedAt,
            siteTimezones.get(stationSiteId),
          )
        : null;

    sessionRows.push({
      currency: companyCurrency,
      stationId: at(createdStations, stationIdx).id,
      siteId: sessionSiteIdSql(sql, at(createdStations, stationIdx).id),
      evseId: evse.id,
      connectorId: at(connectorRows, createdEvses.indexOf(evse)).evseId,
      driverId: driver.id,
      // What a real station sends: an integer on OCPP 1.6, a UUID on 2.x.
      transactionId: isOcpp2x(at(stationRows, stationIdx).ocppProtocol)
        ? randomUUID()
        : String(100000 + i),
      status,
      startedAt,
      endedAt,
      meterStart,
      meterStop,
      energyDeliveredWh: status !== 'active' ? String(energyWh) : null,
      stoppedReason: status === 'completed' ? pick(stopReasons) : null,
      currentCostCents: status === 'active' ? costCents : null,
      finalCostCents: status !== 'active' ? billedCents : null,
      // Demo sessions have no tariff snapshot, so no tax rate.
      ...demoCostSplit(billedCents, 0),
      electricityCostCents,
    });
  }

  // Insert sessions without connectorId (it is optional anyway per schema)
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const sessionInsertRows = sessionRows.map(({ connectorId, ...rest }) => rest);
  const createdSessions: Array<{
    id: string;
    stationId: string;
    status: string | null;
    startedAt: Date | null;
    endedAt: Date | null;
  }> = [];
  for (let i = 0; i < sessionInsertRows.length; i += 500) {
    const batch = await db
      .insert(chargingSessions)
      .values(sessionInsertRows.slice(i, i + 500))
      .returning({
        id: chargingSessions.id,
        stationId: chargingSessions.stationId,
        status: chargingSessions.status,
        startedAt: chargingSessions.startedAt,
        endedAt: chargingSessions.endedAt,
      });
    createdSessions.push(...batch);
  }
  console.log(`  ${String(createdSessions.length)} charging sessions created.`);

  // ------ Payment Records for seeded sessions ------
  const driverIdToIndex = new Map<string, number>();
  for (let di = 0; di < createdDrivers.length; di++) {
    driverIdToIndex.set(at(createdDrivers, di).id, di);
  }

  const paymentRecordRows = createdSessions
    .map((session, i) => {
      const sessionRow = sessionRows[i];
      if (sessionRow == null) return null;
      const driverId = sessionRow.driverId;
      const intentId = `pi_sim_${padNum(i + 1, 10)}`;
      const driverIdx = driverIdToIndex.get(driverId) ?? 0;
      const customerId = `cus_sim_${padNum(driverIdx + 1, 6)}`;

      if (sessionRow.status === 'completed') {
        const capturedCents = sessionRow.finalCostCents ?? 0;
        const isPartialRefund = i % 5 === 4;
        const refundedCents = isPartialRefund
          ? randomInt(100, Math.max(101, Math.floor(capturedCents / 2)))
          : 0;
        return {
          sessionId: session.id,
          driverId,
          provider: 'simulated',
          providerPaymentId: intentId,
          providerCustomerId: customerId,
          paymentSource: 'web_portal' as const,
          currency: companyCurrency,
          preAuthAmountCents: 5000,
          capturedAmountCents: capturedCents,
          refundedAmountCents: refundedCents,
          status: isPartialRefund ? ('partially_refunded' as const) : ('captured' as const),
        };
      } else if (sessionRow.status === 'active') {
        // Skip active sessions -- the simulator's Started handler creates their payment records
        return null;
      } else {
        return {
          sessionId: session.id,
          driverId,
          provider: 'simulated',
          providerPaymentId: intentId,
          providerCustomerId: customerId,
          paymentSource: 'web_portal' as const,
          currency: companyCurrency,
          preAuthAmountCents: 5000,
          capturedAmountCents: 0,
          status: 'cancelled' as const,
        };
      }
    })
    .filter((r): r is NonNullable<typeof r> => r != null);

  for (let i = 0; i < paymentRecordRows.length; i += 500) {
    await db.insert(paymentRecords).values(paymentRecordRows.slice(i, i + 500));
  }
  console.log(`  ${String(paymentRecordRows.length)} payment records created.`);

  // ------ Transaction Events (~3 per session) ------
  const triggerReasons = [
    'Authorized',
    'CablePluggedIn',
    'ChargingStateChanged',
    'EVCommunicationLost',
    'MeterValuePeriodic',
    'StopAuthorized',
  ];
  const eventRows: Array<{
    sessionId: string;
    eventType: 'started' | 'updated' | 'ended';
    seqNo: number;
    timestamp: Date;
    triggerReason: string;
  }> = [];

  for (const session of createdSessions) {
    const start = session.startedAt ?? new Date();

    eventRows.push({
      sessionId: session.id,
      eventType: 'started',
      seqNo: 0,
      timestamp: start,
      triggerReason: 'Authorized',
    });

    const updateCount = randomInt(1, 3);
    for (let u = 0; u < updateCount; u++) {
      eventRows.push({
        sessionId: session.id,
        eventType: 'updated',
        seqNo: u + 1,
        timestamp: new Date(start.getTime() + (u + 1) * randomInt(60000, 600000)),
        triggerReason: pick(triggerReasons),
      });
    }

    if (session.status !== 'active') {
      const end = session.endedAt ?? new Date();
      eventRows.push({
        sessionId: session.id,
        eventType: 'ended',
        seqNo: updateCount + 1,
        timestamp: end,
        triggerReason: 'StopAuthorized',
      });
    }
  }

  // Batch insert to avoid query size limits
  for (let i = 0; i < eventRows.length; i += 500) {
    await db.insert(transactionEvents).values(eventRows.slice(i, i + 500));
  }
  console.log(`  ${String(eventRows.length)} transaction events created.`);

  // ------ Meter Values ------
  const measurands = [
    'Energy.Active.Import.Register',
    'Power.Active.Import',
    'Current.Import',
    'Voltage',
    'SoC',
  ];
  const meterValueRows: DemoMeterValueRow[] = [];

  for (const session of createdSessions.slice(0, 8000)) {
    const start = session.startedAt ?? new Date();
    const meterCount = randomInt(3, 8);
    for (let m = 0; m < meterCount; m++) {
      const measurand = pick(measurands);
      let value: number;
      let unit: string;
      switch (measurand) {
        case 'Energy.Active.Import.Register':
          value = randomInt(100, 80000);
          unit = 'Wh';
          break;
        case 'Power.Active.Import':
          value = randomInt(1000, 150000);
          unit = 'W';
          break;
        case 'Current.Import':
          value = randomInt(1, 400);
          unit = 'A';
          break;
        case 'Voltage':
          value = randomInt(200, 480);
          unit = 'V';
          break;
        case 'SoC':
          value = randomInt(10, 100);
          unit = 'Percent';
          break;
        default:
          value = 0;
          unit = 'Wh';
      }
      meterValueRows.push({
        stationId: session.stationId,
        sessionId: session.id,
        timestamp: new Date(start.getTime() + m * randomInt(30000, 120000)),
        measurand,
        unit,
        value: String(value),
        context: 'Sample.Periodic',
        location: 'Outlet',
      });
    }
  }

  const meterValueCount = await insertDemoMeterValues(client, meterValueRows);
  console.log(`  ${String(meterValueCount)} meter values created.`);

  // ------ Reservations (30) ------
  const reservationStatuses: Array<'active' | 'used' | 'cancelled' | 'expired'> = [
    'active',
    'used',
    'cancelled',
    'expired',
  ];
  const reservationRows = Array.from({ length: 30 }, (_, i) => {
    const stationIdx = i % createdStations.length;
    const stationEvses = createdEvses.filter(
      (e) => e.stationId === at(createdStations, stationIdx).id,
    );
    const evse = stationEvses.length > 0 ? pick(stationEvses) : at(createdEvses, i);
    const status = pick(reservationStatuses);
    return {
      reservationId: i + 1,
      stationId: at(createdStations, stationIdx).id,
      evseId: evse.id,
      driverId: pick(createdDrivers).id,
      status,
      expiresAt: new Date(
        Date.now() +
          (status === 'active' ? randomInt(1, 24) * 3600 * 1000 : -randomInt(1, 48) * 3600 * 1000),
      ),
    };
  });
  await db.insert(reservations).values(reservationRows);

  // Link "used" reservations to completed sessions at the same station
  const insertedReservations = await db
    .select({ id: reservations.id, stationId: reservations.stationId, status: reservations.status })
    .from(reservations);
  const usedReservations = insertedReservations.filter((r) => r.status === 'used');
  let linkedCount = 0;
  for (const res of usedReservations) {
    const matchingSession = createdSessions.find(
      (s) => s.stationId === res.stationId && s.status === 'completed',
    );
    if (matchingSession != null) {
      await db
        .update(chargingSessions)
        .set({ reservationId: res.id })
        .where(eq(chargingSessions.id, matchingSession.id));
      linkedCount++;
    }
  }
  console.log(
    `  ${String(reservationRows.length)} reservations created (${String(linkedCount)} linked to sessions).`,
  );

  // ------ Support Cases (10) with linked sessions and messages ------
  // Reset the sequence so case numbers start fresh
  await db.execute(sql`SELECT setval('support_case_number_seq', 1, false)`);

  const caseCategories: Array<
    | 'billing_dispute'
    | 'charging_failure'
    | 'connector_damage'
    | 'account_issue'
    | 'payment_problem'
    | 'reservation_issue'
    | 'general_inquiry'
  > = [
    'billing_dispute',
    'charging_failure',
    'payment_problem',
    'connector_damage',
    'account_issue',
    'billing_dispute',
    'general_inquiry',
    'charging_failure',
    'reservation_issue',
    'payment_problem',
  ];
  const casePriorities: Array<'low' | 'medium' | 'high' | 'urgent'> = [
    'high',
    'urgent',
    'medium',
    'low',
    'high',
    'medium',
    'urgent',
    'low',
    'medium',
    'high',
  ];
  const caseStatuses: Array<'open' | 'in_progress' | 'waiting_on_driver' | 'resolved'> = [
    'open',
    'in_progress',
    'waiting_on_driver',
    'open',
    'in_progress',
    'resolved',
    'open',
    'in_progress',
    'open',
    'waiting_on_driver',
  ];
  const caseSubjects = [
    'Overcharged for session on Jan 15',
    'Charger stopped mid-session',
    'Payment not processed correctly',
    'Connector cable damaged at station CS-0042',
    'Cannot log into my account',
    'Double charge on credit card',
    'Question about pricing tiers',
    'Error code displayed during charging',
    'Reservation disappeared',
    'Refund not received after failed session',
  ];
  const caseDescriptions = [
    'I was charged $45 but only used 12 kWh of energy. The rate should have been much lower.',
    'The charger stopped after 10 minutes and displayed an error. My car was only at 30%.',
    'My payment shows as pending for over a week. The session completed successfully.',
    'The CCS1 connector has visible damage to the pins. Please inspect and repair.',
    'I reset my password but still cannot log in. Getting "invalid credentials" error.',
    'I see two charges on my statement for the same session. Please refund the duplicate.',
    'Can you explain the difference between Standard AC and Premium DC pricing?',
    'The station showed error F-0042 and would not start. I tried multiple times.',
    'I made a reservation for 3 PM but when I arrived it said no reservation found.',
    'My session failed after 2 minutes but I was still charged the full pre-auth amount.',
  ];

  const caseRows = Array.from({ length: 10 }, (_, i) => {
    const caseDate = randomDate(30);
    return {
      caseNumber: `CASE-${padNum(1000 + i, 5)}`,
      subject: caseSubjects[i] as string,
      description: caseDescriptions[i] as string,
      status: caseStatuses[i] as 'open' | 'in_progress' | 'waiting_on_driver' | 'resolved',
      category: caseCategories[i] as
        | 'billing_dispute'
        | 'charging_failure'
        | 'connector_damage'
        | 'account_issue'
        | 'payment_problem'
        | 'reservation_issue'
        | 'general_inquiry',
      priority: casePriorities[i] as 'low' | 'medium' | 'high' | 'urgent',
      driverId: at(createdDrivers, i).id,
      createdByDriver: i % 2 === 0,
      createdAt: caseDate,
      updatedAt: caseDate,
      resolvedAt:
        caseStatuses[i] === 'resolved'
          ? new Date(caseDate.getTime() + randomInt(1, 5) * 24 * 60 * 60 * 1000)
          : null,
    };
  });

  const createdCases = await db
    .insert(supportCases)
    .values(caseRows)
    .returning({ id: supportCases.id });
  // Update the sequence to match
  await db.execute(sql`SELECT setval('support_case_number_seq', 11, false)`);
  console.log(`  ${String(createdCases.length)} support cases created.`);

  // Link each case to 1-3 sessions that have payment records (so refund UI shows)
  const sessionsWithPayments = paymentRecordRows.map((p, idx) => ({
    sessionId: p.sessionId,
    index: idx,
  }));
  const caseSessionRows: Array<{ caseId: string; sessionId: string }> = [];
  for (let i = 0; i < createdCases.length; i++) {
    const numSessions = randomInt(1, 3);
    const startIdx = (i * 3) % sessionsWithPayments.length;
    for (let j = 0; j < numSessions; j++) {
      const entry = at(sessionsWithPayments, startIdx + j);
      caseSessionRows.push({
        caseId: at(createdCases, i).id,
        sessionId: entry.sessionId,
      });
    }
  }
  await db.insert(supportCaseSessions).values(caseSessionRows);
  console.log(`  ${String(caseSessionRows.length)} support case session links created.`);

  // Add messages to each case
  const messageRows: Array<{
    caseId: string;
    senderType: 'driver' | 'operator' | 'system';
    body: string;
    isInternal: boolean;
    createdAt: Date;
  }> = [];
  const driverMessages = [
    'Please look into this issue. I have been waiting for a resolution.',
    'Any update on my case?',
    'I attached a screenshot of the error I received.',
    'This is the third time this has happened.',
    'Thank you for looking into this.',
  ];
  const operatorMessages = [
    'Thank you for reporting this issue. We are investigating.',
    'We have identified the problem and are working on a fix.',
    'Could you provide your transaction ID for reference?',
    'We have processed your refund. It should appear within 3-5 business days.',
    'I have escalated this to our technical team.',
  ];

  for (let i = 0; i < createdCases.length; i++) {
    const caseDate = caseRows[i]?.createdAt ?? new Date();
    const caseId = at(createdCases, i).id;
    const numMessages = randomInt(2, 4);

    for (let m = 0; m < numMessages; m++) {
      const isDriver = m % 2 === 0;
      messageRows.push({
        caseId,
        senderType: isDriver ? 'driver' : 'operator',
        body: isDriver ? pick(driverMessages) : pick(operatorMessages),
        isInternal: false,
        createdAt: new Date(caseDate.getTime() + (m + 1) * randomInt(3600000, 86400000)),
      });
    }

    // Add a system message for status change on some cases
    if (i % 3 === 0) {
      messageRows.push({
        caseId,
        senderType: 'system',
        body: `Status changed to ${caseStatuses[i] ?? 'open'}`,
        isInternal: false,
        createdAt: new Date(caseDate.getTime() + 2 * 86400000),
      });
    }
  }
  await db.insert(supportCaseMessages).values(messageRows);
  console.log(`  ${String(messageRows.length)} support case messages created.`);

  // ------ OCPI Simulator Partner ------
  // Pre-seeds a partner record for the ocpi-simulator (NL/SIM, eMSP role).
  // Its registration token is generated here, bound to the partner, and
  // printed once: pass it to the simulator (OCPI_REGISTRATION_TOKEN or POST
  // /sim/register). Roaming > Partners issues a new one at any time.
  const [simPartner] = await db
    .insert(ocpiPartners)
    .values({
      name: 'OCPI Simulator (eMSP)',
      countryCode: 'NL',
      partyId: 'SIM',
      roles: ['EMSP'],
      // The seed is the operator here: it approves the role the simulator
      // registers with, which every OCPI module checks (deny by default).
      approvedRoles: ['EMSP'],
      rolesApprovedAt: new Date(),
      ourRoles: ['CPO'],
      status: 'pending',
      version: '2.2.1',
      versionUrl: 'http://localhost:7105/ocpi/versions',
      // Local simulator on localhost or a Docker name: a private address.
      allowPrivateNetwork: true,
    })
    .returning({ id: ocpiPartners.id });

  if (simPartner == null) throw new Error('Failed to create OCPI simulator partner');

  const simRegToken = await issueOcpiRegistrationToken(simPartner.id, db);

  // Pre-seed the endpoints the simulator will advertise once registered
  const simBase = 'http://localhost:7105/ocpi/2.2.1';
  await db.insert(ocpiPartnerEndpoints).values([
    {
      partnerId: simPartner.id,
      module: 'tokens',
      interfaceRole: 'SENDER',
      url: `${simBase}/emsp/tokens`,
    },
    {
      partnerId: simPartner.id,
      module: 'sessions',
      interfaceRole: 'RECEIVER',
      url: `${simBase}/emsp/sessions`,
    },
    {
      partnerId: simPartner.id,
      module: 'cdrs',
      interfaceRole: 'RECEIVER',
      url: `${simBase}/emsp/cdrs`,
    },
    {
      partnerId: simPartner.id,
      module: 'commands',
      interfaceRole: 'SENDER',
      url: `${simBase}/emsp/commands`,
    },
    {
      partnerId: simPartner.id,
      module: 'credentials',
      interfaceRole: 'SENDER',
      url: `${simBase}/credentials`,
    },
    {
      partnerId: simPartner.id,
      module: 'credentials',
      interfaceRole: 'RECEIVER',
      url: `${simBase}/credentials`,
    },
  ]);
  console.log(`  OCPI simulator partner seeded (NL/SIM). Registration token: ${simRegToken}`);

  // ------ OCPI CPO Simulator Partner ------
  // Pre-seeds a partner record for the CPO simulator (DE/CPO, CPO role).
  // Run with: npm run dev:ocpi-sim-cpo
  // OCPI_SIM_AUTO_SESSION=true triggers the auto-session loop after registration.
  const [cpoSimPartner] = await db
    .insert(ocpiPartners)
    .values({
      name: 'OCPI CPO Simulator',
      countryCode: 'DE',
      partyId: 'CPO',
      roles: ['CPO'],
      approvedRoles: ['CPO'],
      rolesApprovedAt: new Date(),
      ourRoles: ['EMSP'],
      status: 'pending',
      version: '2.2.1',
      versionUrl: 'http://localhost:7106/ocpi/versions',
      // Local simulator on localhost or a Docker name: a private address.
      allowPrivateNetwork: true,
    })
    .returning({ id: ocpiPartners.id });

  if (cpoSimPartner == null) throw new Error('Failed to create OCPI CPO simulator partner');

  const cpoSimRegToken = await issueOcpiRegistrationToken(cpoSimPartner.id, db);

  const cpoSimBase = 'http://localhost:7106/ocpi/2.2.1';
  await db.insert(ocpiPartnerEndpoints).values([
    {
      partnerId: cpoSimPartner.id,
      module: 'locations',
      interfaceRole: 'SENDER',
      url: `${cpoSimBase}/cpo/locations`,
    },
    {
      partnerId: cpoSimPartner.id,
      module: 'sessions',
      interfaceRole: 'SENDER',
      url: `${cpoSimBase}/cpo/sessions`,
    },
    {
      partnerId: cpoSimPartner.id,
      module: 'cdrs',
      interfaceRole: 'SENDER',
      url: `${cpoSimBase}/cpo/cdrs`,
    },
    {
      partnerId: cpoSimPartner.id,
      module: 'tokens',
      interfaceRole: 'RECEIVER',
      url: `${cpoSimBase}/cpo/tokens`,
    },
    {
      partnerId: cpoSimPartner.id,
      module: 'credentials',
      interfaceRole: 'SENDER',
      url: `${cpoSimBase}/credentials`,
    },
    {
      partnerId: cpoSimPartner.id,
      module: 'credentials',
      interfaceRole: 'RECEIVER',
      url: `${cpoSimBase}/credentials`,
    },
  ]);
  console.log(
    `  OCPI CPO simulator partner seeded (DE/CPO). Registration token: ${cpoSimRegToken}`,
  );

  // ------ SP3 Test CA Certificate ------
  const seedDir = dirname(fileURLToPath(import.meta.url));
  const testCertsDir = resolve(seedDir, '../../css/test-certs');
  let caCertPem: string;
  try {
    caCertPem = readFileSync(resolve(testCertsDir, 'ca.pem'), 'utf-8');
  } catch (err) {
    console.log(`  Skipping SP3 cert seeding: cannot read test-certs/ca.pem (${String(err)}).`);
    caCertPem = '';
  }

  if (caCertPem.length > 0) {
    const [caCert] = await db
      .insert(pkiCaCertificates)
      .values({
        certificateType: 'CSMSRootCertificate',
        certificate: caCertPem,
        subject: 'CN=EVtivity Test CA,O=EVtivity Test,C=US',
        issuer: 'CN=EVtivity Test CA,O=EVtivity Test,C=US',
        hashAlgorithm: 'SHA256',
        source: 'seed',
        status: 'active',
      })
      .returning({ id: pkiCaCertificates.id });

    // Insert station certificates for SP3 stations (indices 950-999)
    let clientCertPem: string;
    try {
      clientCertPem = readFileSync(resolve(testCertsDir, 'client.pem'), 'utf-8');
    } catch (err) {
      console.log(
        `  Skipping SP3 station certificates: cannot read test-certs/client.pem (${String(err)}).`,
      );
      clientCertPem = '';
    }

    if (clientCertPem.length > 0 && caCert != null) {
      const sp3Stations = createdStations.slice(950, 1000);
      const { fingerprint256: fingerprint } = new X509Certificate(clientCertPem);
      const certRows = sp3Stations.map((station) => ({
        stationId: station.id,
        certificateType: 'ChargingStationCertificate',
        certificate: clientCertPem,
        fingerprint,
        subject: 'CN=SP3 Test Client,O=EVtivity Test,C=US',
        issuer: 'CN=EVtivity Test CA,O=EVtivity Test,C=US',
        hashAlgorithm: 'SHA256',
        parentCaId: caCert.id,
        source: 'seed',
        status: 'active' as const,
      }));
      await db.insert(stationCertificates).values(certRows);
      console.log(`  ${String(sp3Stations.length)} SP3 station certificates created.`);
    }

    console.log('  SP3 test CA certificate seeded.');
  }

  // ------ Portal Test Driver Data ------
  // Sessions, payments, notifications, vehicle, and RFID tokens for the portal test driver
  const portalDriverId = portalTestDriver.id;
  const portalSessionRows: Array<{
    stationId: string;
    siteId: SQL<string | null>;
    evseId: string;
    driverId: string;
    transactionId: string;
    status: 'completed';
    startedAt: Date;
    endedAt: Date;
    meterStart: number;
    meterStop: number;
    energyDeliveredWh: string;
    finalCostCents: number;
    tariffTaxRate: string;
    netCents: number;
    taxCents: number;
    costBreakdown: SessionCostBreakdown;
    currency: string;
    stoppedReason: string;
    electricityCostCents: number | null;
  }> = [];

  // Dates are relative to the seed run so the portal Activity page (which
  // defaults to the current month) always has sessions to show: 7 sessions
  // two months ago, 7 last month, 8 spread across the current month.
  const seedNow = new Date();
  const curYear = seedNow.getUTCFullYear();
  const curMonth = seedNow.getUTCMonth();
  for (let i = 0; i < 22; i++) {
    let startedAt: Date;
    if (i < 7) {
      startedAt = new Date(Date.UTC(curYear, curMonth - 2, i * 4 + 1, 18 + (i % 6)));
    } else if (i < 14) {
      startedAt = new Date(Date.UTC(curYear, curMonth - 1, (i - 7) * 4 + 1, 18 + (i % 6)));
    } else {
      const day = Math.max(1, Math.ceil(((i - 13) / 8) * seedNow.getUTCDate()));
      startedAt = new Date(Date.UTC(curYear, curMonth, day, 18 + (i % 6)));
    }
    // Never seed a session in the future relative to the seed run.
    if (startedAt.getTime() > seedNow.getTime() - 2 * 3600_000) {
      startedAt = new Date(seedNow.getTime() - (23 - i) * 2 * 3600_000);
    }
    const endedAt = new Date(startedAt.getTime() + (30 + ((i * 7) % 90)) * 60 * 1000);
    const energyWh = 5000 + i * 1500;
    const costCents = 200 + i * 150;
    const stationIdx = i % createdStations.length;
    const station = at(createdStations, stationIdx);
    const stationEvses = createdEvses.filter((e) => e.stationId === station.id);
    const evse = stationEvses.length > 0 ? at(stationEvses, 0) : at(createdEvses, 0);
    // Operator electricity cost from the station's site rates, as the session
    // end projection computes it (the period in force at the end time).
    const stationSiteId = at(stationRows, stationIdx).siteId;

    portalSessionRows.push({
      stationId: station.id,
      siteId: sessionSiteIdSql(sql, station.id),
      evseId: evse.id,
      driverId: portalDriverId,
      transactionId: `txn_portal_${String(i + 1).padStart(3, '0')}`,
      status: 'completed',
      startedAt,
      endedAt,
      meterStart: i * 10000,
      meterStop: i * 10000 + energyWh,
      energyDeliveredWh: String(energyWh),
      finalCostCents: costCents,
      // The demo invoices below bill these sessions at 8%.
      tariffTaxRate: '0.08',
      ...demoCostSplit(costCents, 0.08),
      currency: companyCurrency,
      stoppedReason: 'EVDisconnected',
      electricityCostCents: seedSessionElectricityCostCents(
        siteRatePeriods.get(stationSiteId) ?? [],
        energyWh,
        endedAt,
        siteTimezones.get(stationSiteId),
      ),
    });
  }

  const portalCreatedSessions = await db
    .insert(chargingSessions)
    .values(portalSessionRows)
    .returning({ id: chargingSessions.id });

  // Portal driver payments
  const portalPaymentRows = portalCreatedSessions.map((session, i) => ({
    sessionId: session.id,
    driverId: portalDriverId,
    provider: 'stripe',
    providerPaymentId: `pi_portal_${padNum(i + 1, 4)}`,
    providerCustomerId: 'cus_U443UCZOsb72EL',
    paymentSource: 'web_portal' as const,
    currency: companyCurrency,
    preAuthAmountCents: 5000,
    capturedAmountCents: portalSessionRows[i]?.finalCostCents ?? 200,
    refundedAmountCents: 0,
    status: 'captured' as const,
  }));
  await db.insert(paymentRecords).values(portalPaymentRows);

  // Portal driver payment method
  await db.insert(driverPaymentMethods).values({
    driverId: portalDriverId,
    provider: 'stripe',
    providerCustomerId: 'cus_U443UCZOsb72EL',
    providerPaymentMethodId: 'pm_portal_test',
    cardBrand: 'visa',
    cardLast4: '4242',
    isDefault: true,
  });
  await db
    .insert(driverPaymentCustomers)
    .values({
      driverId: portalDriverId,
      provider: 'stripe',
      providerCustomerId: 'cus_U443UCZOsb72EL',
    })
    .onConflictDoNothing();
  console.log('  Portal test driver payment method created.');

  // ------ Re-bill sessions (session detail Billing card) ------
  // One session the CSMS gave up ending (an operator can bill it) and one left
  // to manual billing after a declined re-bill, for the first demo driver
  // (simulated saved card REBILL_DEMO_METHOD_ID, always approved) on the first
  // demo station.
  const [rebillTariff] = await db
    .select({
      id: tariffs.id,
      pricePerKwh: tariffs.pricePerKwh,
      pricePerMinute: tariffs.pricePerMinute,
      pricePerSession: tariffs.pricePerSession,
      idleFeePricePerMinute: tariffs.idleFeePricePerMinute,
      reservationFeePerMinute: tariffs.reservationFeePerMinute,
      taxRate: tariffs.taxRate,
      maxCurrentA: sql<string | null>`${tariffs.maxCurrentA}::text`,
      loadPriority: tariffs.loadPriority,
    })
    .from(tariffs)
    .where(isNotNull(tariffs.pricePerKwh))
    .orderBy(tariffs.name)
    .limit(1);
  const rebillStation = at(createdStations, 0);
  const rebillEvse = createdEvses.find((e) => e.stationId === rebillStation.id);
  if (rebillTariff != null && rebillEvse != null) {
    const [rebillActor] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, initialAdminEmail));
    const { seedRebillSessions } = await import('./seed-rebill-sessions.js');
    const rebillSessionIds = await seedRebillSessions(client, {
      stationId: rebillStation.id,
      evseId: rebillEvse.id,
      driverId: at(createdDrivers, 0).id,
      customerId: `cus_sim_${padNum(1, 6)}`,
      methodId: REBILL_DEMO_METHOD_ID,
      currency: companyCurrency,
      tariff: rebillTariff,
      actorUserId: rebillActor?.id ?? null,
      now: seedNow,
    });
    console.log(`  ${String(rebillSessionIds.length)} re-bill sessions created.`);
  }

  // ------ Fleet account billing (charge on account) ------
  // One fleet billed on account with a billing profile and a credit limit, its
  // unbilled sessions this month, last month's issued fleet invoice, and a
  // credited earlier invoice with its credit note (seed-fleet-billing.ts).
  {
    const accountStation = at(createdStations, 0);
    const accountEvse = createdEvses.find((e) => e.stationId === accountStation.id);
    const { seedFleetBillingDemo } = await import('./seed-fleet-billing.js');
    const accountSessions = await seedFleetBillingDemo(client, {
      stationId: accountStation.id,
      evseId: accountEvse?.id ?? null,
      currency: companyCurrency,
      now: seedNow,
    });
    console.log(`  Fleet billing demo created (${String(accountSessions)} account sessions).`);
    // A second fleet that invoices each member: a German driver with a billing
    // address and her member invoice, an English driver without one whose
    // member invoice was credited, and unbilled member sessions of both
    // (seed-member-invoices.ts).
    const { seedMemberInvoiceDemo } = await import('./seed-member-invoices.js');
    const memberSessions = await seedMemberInvoiceDemo(client, {
      stationId: accountStation.id,
      evseId: accountEvse?.id ?? null,
      currency: companyCurrency,
      now: seedNow,
    });
    console.log(`  Member invoice demo created (${String(memberSessions)} member sessions).`);
    // A Finance Manager user and a fleet whose invoices show every payment state
    // (seed-demo-finance.ts).
    await seedFinanceDemoStep(seedNow, companyCurrency);
  }

  // ------ Reservation insights ------
  // One reservation audit trigger of each kind and its stored rule insight
  // (seed-reservation-insights.ts), so the insight lists show reservation
  // insights without a model call. On an SP3 station past the ones holding
  // the seeded active sessions: its simulator is disabled, so the station
  // never comes online and the station fault insight stays open.
  {
    const insightStation = at(createdStations, 990);
    const insightEvse = createdEvses.find((e) => e.stationId === insightStation.id);
    const { seedReservationInsightsDemo } = await import('./seed-reservation-insights.js');
    const reservationInsights = await seedReservationInsightsDemo(client, {
      stationId: insightStation.id,
      evseId: insightEvse?.id ?? null,
      driverId: at(createdDrivers, 1).id,
      currency: companyCurrency,
      now: seedNow,
    });
    console.log(`  ${String(reservationInsights)} reservation insights created.`);
  }

  // ------ AI insights ------
  // At least one insight of every other kind and every shown status, with
  // their trigger rows, demo sessions and actions (seed-ai-insights.ts), so
  // the AI Insights page shows data without a model call.
  {
    const [insightActor] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, initialAdminEmail));
    const { seedAiInsightsDemo } = await import('./seed-ai-insights.js');
    const aiInsights = await seedAiInsightsDemo(client, {
      now: seedNow,
      currency: companyCurrency,
      driverId: at(createdDrivers, 2).id,
      actorUserId: insightActor?.id ?? null,
      subjectSecret: process.env['SETTINGS_ENCRYPTION_KEY'] ?? '',
    });
    console.log(`  ${String(aiInsights)} AI insights created.`);
  }

  // ------ Plug and Charge, free vend and SIM providers ------
  // Contracts and the sessions their eMAID tokens started on two SP3 stations,
  // a free vend site with two stations and its sessions, and SIMs confirmed on
  // four SP3 stations with the history a Refresh stores (seed-demo-features.ts).
  // Turns pnc.enabled and sim.hologram.enabled on (no provider credential).
  {
    const [featureActor] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, initialAdminEmail));
    const { seedDemoFeatures } = await import('./seed-demo-features.js');
    const features = await seedDemoFeatures(client, {
      now: seedNow,
      currency: companyCurrency,
      taxBasis: await getCompanyTaxBasis(),
      actorUserId: featureActor?.id ?? null,
    });
    console.log(
      `  Demo features created (${String(features.powerSites)} sites with sized power equipment, ${String(features.pncSessions)} Plug and Charge sessions, ${String(features.freeVendSessions)} free vend sessions, ${String(features.sims)} SIMs, ${String(features.terminalPayments)} terminal payments, ${String(features.layoutStations)} site layout demo stations, ${String(features.stationUnits)} station units, ${String(features.driverAvatars)} demo driver avatars, ${String(features.vehicleLooks)} demo vehicle looks, ${String(features.vehicleAcPhases)} demo vehicle AC phases, ${String(features.vehicleSessions)} sessions linked to their vehicle, ${String(features.departureSchedules)} depot departure schedules, ${String(features.securityEvents)} station security events, ${String(features.localControllers.controllers)} local controllers, ${String(features.chargerCertificates)} charger certificates).`,
    );
  }

  // Portal driver support cases (the portal Support page should show data)
  const portalCaseRows = [
    {
      caseNumber: `CASE-${padNum(1010, 5)}`,
      subject: 'Charging stopped at 80%',
      description:
        'My session ended early before reaching full charge. The connector showed a fault light afterwards.',
      status: 'in_progress' as const,
      category: 'charging_failure' as const,
      priority: 'medium' as const,
      driverId: portalDriverId,
      createdByDriver: true,
      createdAt: new Date(seedNow.getTime() - 2 * 86400000),
      updatedAt: new Date(seedNow.getTime() - 4 * 3600000),
    },
    {
      caseNumber: `CASE-${padNum(1011, 5)}`,
      subject: 'Question about idle fee on my receipt',
      description:
        'I was charged an idle fee but I unplugged within a few minutes of the session ending.',
      status: 'resolved' as const,
      category: 'billing_dispute' as const,
      priority: 'low' as const,
      driverId: portalDriverId,
      createdByDriver: true,
      createdAt: new Date(seedNow.getTime() - 8 * 86400000),
      updatedAt: new Date(seedNow.getTime() - 5 * 86400000),
      resolvedAt: new Date(seedNow.getTime() - 5 * 86400000),
    },
  ];
  const portalCreatedCases = await db
    .insert(supportCases)
    .values(portalCaseRows)
    .returning({ id: supportCases.id });
  const latestPortalSession = portalCreatedSessions[portalCreatedSessions.length - 1];
  const firstPortalCase = portalCreatedCases[0];
  if (firstPortalCase != null && latestPortalSession != null) {
    await db.insert(supportCaseSessions).values({
      caseId: firstPortalCase.id,
      sessionId: latestPortalSession.id,
    });
  }
  const portalCaseMessages = [
    {
      caseIdx: 0,
      senderType: 'driver' as const,
      body: 'The session stopped after about 40 minutes and the screen showed an error. Can you check what happened?',
      offsetMs: -2 * 86400000,
    },
    {
      caseIdx: 0,
      senderType: 'operator' as const,
      body: 'Thanks for the report. We are reviewing the station logs for that session and will follow up shortly.',
      offsetMs: -4 * 3600000,
    },
    {
      caseIdx: 1,
      senderType: 'driver' as const,
      body: 'Could you take a look at the idle fee on my last receipt? I left within the grace period.',
      offsetMs: -8 * 86400000,
    },
    {
      caseIdx: 1,
      senderType: 'operator' as const,
      body: 'We reviewed the session timeline and refunded the idle fee. The credit will appear in 3-5 business days.',
      offsetMs: -5 * 86400000,
    },
  ];
  await db.insert(supportCaseMessages).values(
    portalCaseMessages.flatMap((m) => {
      const caseRow = portalCreatedCases[m.caseIdx];
      if (caseRow == null) return [];
      return [
        {
          caseId: caseRow.id,
          senderType: m.senderType,
          body: m.body,
          isInternal: false,
          createdAt: new Date(seedNow.getTime() + m.offsetMs),
        },
      ];
    }),
  );
  console.log('  Portal test driver support cases created.');

  // Invoices for the portal test driver (the driver detail Invoices tab and
  // the invoice detail page should show data). They take numbers from the
  // default series, as the Standard revision their backfilled snapshots name.
  const invoiceSessions = portalCreatedSessions.slice(0, 3);
  // Session costs include tax: each line holds the net amount and the tax
  // contained in the charged amount, at the demo rate of 8%.
  const invoiceTaxLines = portalSessionRows
    .slice(0, invoiceSessions.length)
    .map((row) => splitGrossByTaxRate(row.finalCostCents, 0.08));
  const invoiceTotals = taxTotals(invoiceTaxLines);
  // An issued invoice's lines can only be written in the transaction that writes it
  // (the invoice_line_items_frozen trigger), so the invoice and its lines go in together.
  const issuedInvoice = await db.transaction(async (tx) => {
    const numberOn = async (issuedAt: Date): Promise<string> =>
      (
        await allocateInvoiceNumber(tx, {
          kind: 'invoice',
          numbering: DEFAULT_INVOICE_NUMBERING,
          issuedAt,
        })
      ).number;
    // Issue order: last month's paid invoice first.
    const paidNumber = await numberOn(new Date(Date.UTC(curYear, curMonth - 1, 1)));
    const issuedNumber = await numberOn(new Date(Date.UTC(curYear, curMonth, 1)));
    const createdRows = await tx
      .insert(invoices)
      .values([
        {
          invoiceNumber: issuedNumber,
          driverId: portalDriverId,
          status: 'issued' as const,
          issuedAt: new Date(Date.UTC(curYear, curMonth, 1)),
          dueAt: new Date(Date.UTC(curYear, curMonth, 1) + 30 * 86400000),
          currency: companyCurrency,
          subtotalCents: invoiceTotals.netCents,
          taxCents: invoiceTotals.taxCents,
          totalCents: invoiceTotals.grossCents,
        },
        {
          invoiceNumber: paidNumber,
          driverId: portalDriverId,
          status: 'paid' as const,
          issuedAt: new Date(Date.UTC(curYear, curMonth - 1, 1)),
          dueAt: new Date(Date.UTC(curYear, curMonth - 1, 1) + 30 * 86400000),
          paidAt: new Date(Date.UTC(curYear, curMonth - 1, 1)),
          currency: companyCurrency,
          subtotalCents: 3185,
          taxCents: 255,
          totalCents: 3440,
          // Paid through the payment ledger: its provider payment and allocation below.
          amountPaidCents: 3440,
        },
      ])
      .returning({ id: invoices.id });
    const created = createdRows[0];
    const paidInvoice = createdRows[1];
    if (paidInvoice != null) {
      const [payment] = await tx
        .insert(receivedPayments)
        .values({
          currency: companyCurrency,
          amountCents: 3440,
          receivedAt: new Date(Date.UTC(curYear, curMonth - 1, 1)),
          method: 'provider',
          payerDriverId: portalDriverId,
        })
        .returning({ id: receivedPayments.id });
      if (payment != null) {
        await tx
          .insert(receivedPaymentAllocations)
          .values({ paymentId: payment.id, invoiceId: paidInvoice.id, amountCents: 3440 });
      }
    }
    if (created != null && invoiceSessions.length > 0) {
      await tx.insert(invoiceLineItems).values(
        invoiceSessions.map((session, i) => {
          const row = at(portalSessionRows, i);
          const line = at(invoiceTaxLines, i);
          return {
            invoiceId: created.id,
            sessionId: session.id,
            description: `Charging session ${row.transactionId}`,
            quantity: '1',
            unitPriceCents: line.netCents,
            totalCents: line.netCents,
            taxCents: line.taxCents,
            taxRate: '0.08',
          };
        }),
      );
    }
    return created;
  });
  if (issuedInvoice != null && invoiceSessions.length > 0) {
    // Claim the billed sessions, as the invoice service does.
    await db
      .update(chargingSessions)
      .set({ invoiceId: issuedInvoice.id })
      .where(
        and(
          inArray(
            chargingSessions.id,
            invoiceSessions.map((session) => session.id),
          ),
          isNull(chargingSessions.invoiceId),
        ),
      );
  }
  console.log('  Portal test driver invoices created.');

  // ------ Operational demo data (station tabs and roaming pages) ------
  // Local auth lists: curate tokens onto the first five 2.x stations so the
  // station Local Auth List tab has entries. One station keeps unpushed
  // changes (lastModifiedAt > lastSyncAt) so the banner state is visible.
  const seededTokens = await db
    .select({
      id: driverTokens.id,
      idToken: driverTokens.idToken,
      tokenType: driverTokens.tokenType,
    })
    .from(driverTokens)
    .limit(25);
  if (seededTokens.length >= 5) {
    const localAuthStations = createdStations.slice(0, 5);
    const versionRows = localAuthStations.map((station, i) => ({
      stationId: station.id,
      localVersion: i + 1,
      reportedVersion: i === 0 ? i : i + 1,
      lastSyncAt: new Date(seedNow.getTime() - (i + 1) * 86400000),
      lastModifiedAt:
        i === 0
          ? new Date(seedNow.getTime() - 3600000)
          : new Date(seedNow.getTime() - (i + 1) * 86400000),
    }));
    await db.insert(stationLocalAuthVersions).values(versionRows);
    const entryRows = localAuthStations.flatMap((station, i) =>
      seededTokens.slice(i * 5, i * 5 + 5).map((token, j) => ({
        stationId: station.id,
        driverTokenId: token.id,
        idToken: token.idToken,
        tokenType: token.tokenType,
        authStatus: 'Accepted',
        addedAt: new Date(seedNow.getTime() - (i + 2) * 86400000),
        // Last entry on the first station is pending (not yet pushed).
        pushedAt: i === 0 && j === 4 ? null : new Date(seedNow.getTime() - (i + 1) * 86400000),
      })),
    );
    await db.insert(stationLocalAuthEntries).values(entryRows);
    console.log(`  ${String(entryRows.length)} local auth list entries created.`);
  }

  // Firmware update history for the first eight stations (Firmware History tab).
  const firmwareStatuses = [
    'Installed',
    'Installed',
    'Installed',
    'InstallationFailed',
    'Installed',
    'Downloading',
    'Installed',
    'DownloadFailed',
  ] as const;
  const firmwareRows = createdStations.slice(0, 8).map((station, i) => {
    const initiatedAt = new Date(seedNow.getTime() - (i + 1) * 7 * 86400000);
    return {
      stationId: station.id,
      requestId: 9000 + i,
      firmwareUrl: `https://firmware.evtivity.example/ev-fw/1.${String(4 - (i % 3))}.${String(i % 10)}.bin`,
      retrieveDateTime: initiatedAt,
      status: firmwareStatuses[i % firmwareStatuses.length],
      campaignId: null,
      initiatedAt,
      lastStatusAt: new Date(initiatedAt.getTime() + 45 * 60000),
    };
  });
  await db.insert(firmwareUpdates).values(firmwareRows);
  console.log(`  ${String(firmwareRows.length)} firmware update history rows created.`);

  // Display messages on the first two 2.x stations (Messages tab).
  const displayMessageRows = createdStations.slice(0, 2).flatMap((station, i) => [
    {
      stationId: station.id,
      ocppMessageId: 100 + i * 10,
      priority: 'NormalCycle' as const,
      status: 'accepted' as const,
      state: 'Idle' as const,
      format: 'UTF8' as const,
      language: 'en',
      content: 'Welcome to EVtivity. Plug in to start charging.',
      createdAt: new Date(seedNow.getTime() - 3 * 86400000),
    },
    {
      stationId: station.id,
      ocppMessageId: 101 + i * 10,
      priority: 'InFront' as const,
      status: 'accepted' as const,
      state: 'Charging' as const,
      format: 'UTF8' as const,
      language: 'en',
      content: 'Charging in progress. Track your session in the EVtivity app.',
      createdAt: new Date(seedNow.getTime() - 2 * 86400000),
    },
    {
      stationId: station.id,
      ocppMessageId: 102 + i * 10,
      priority: 'NormalCycle' as const,
      status: 'cleared' as const,
      state: 'Idle' as const,
      format: 'UTF8' as const,
      language: 'en',
      content: 'Holiday promotion: 10% off charging this weekend.',
      createdAt: new Date(seedNow.getTime() - 10 * 86400000),
    },
  ]);
  await db.insert(displayMessages).values(displayMessageRows);
  console.log(`  ${String(displayMessageRows.length)} display messages created.`);

  // Roaming demo data so the OCPI sessions, CDRs, and tariff-mapping pages
  // have rows. Linked to the simulator partners seeded above. The demo
  // dataset ships roaming rows, so enable the feature toggle for demo
  // installs (the production default stays false). The one setting the seed
  // writes over an existing value: migration 0001 always inserts it as false,
  // and this demo block runs once per inventory (CS-0003 marker above).
  await db
    .insert(settings)
    .values({ key: 'roaming.enabled', value: true })
    .onConflictDoUpdate({ target: settings.key, set: { value: true, updatedAt: new Date() } });
  const roamingSessionRows = Array.from({ length: 5 }, (_, i) => {
    const kwh = 8 + i * 4.5;
    return {
      partnerId: i % 2 === 0 ? simPartner.id : cpoSimPartner.id,
      ocpiSessionId: `ocpi-ses-${padNum(i + 1, 4)}`,
      tokenUid: `NL-SIM-TOKEN-${padNum(i + 1, 3)}`,
      status: i === 0 ? 'ACTIVE' : 'COMPLETED',
      kwh: kwh.toFixed(4),
      totalCost: (kwh * 0.32).toFixed(2),
      currency: 'USD',
      sessionData: {
        country_code: 'NL',
        party_id: 'SIM',
        start_date_time: new Date(seedNow.getTime() - (i + 1) * 86400000).toISOString(),
      },
      createdAt: new Date(seedNow.getTime() - (i + 1) * 86400000),
    };
  });
  await db.insert(ocpiRoamingSessions).values(roamingSessionRows);

  const cdrRows = Array.from({ length: 4 }, (_, i) => {
    const energy = 12 + i * 6;
    return {
      partnerId: i % 2 === 0 ? simPartner.id : cpoSimPartner.id,
      ocpiCdrId: `ocpi-cdr-${padNum(i + 1, 4)}`,
      totalEnergy: energy.toFixed(4),
      totalCost: (energy * 0.32).toFixed(2),
      currency: 'USD',
      cdrData: {
        country_code: 'NL',
        party_id: 'SIM',
        start_date_time: new Date(seedNow.getTime() - (i + 2) * 86400000).toISOString(),
        end_date_time: new Date(seedNow.getTime() - (i + 2) * 86400000 + 90 * 60000).toISOString(),
      },
      isCredit: false,
      pushStatus: i % 2 === 0 ? ('confirmed' as const) : ('pending' as const),
      createdAt: new Date(seedNow.getTime() - (i + 2) * 86400000),
    };
  });
  await db.insert(ocpiCdrs).values(cdrRows);

  // Published OCPI tariffs are generated from internal pricing: one partner
  // gets a single tariff, the other a pricing group with its restrictions.
  const [mappableTariff] = await db
    .select({ id: tariffs.id, pricingGroupId: tariffs.pricingGroupId })
    .from(tariffs)
    .limit(1);
  if (mappableTariff != null) {
    await db
      .insert(ocpiTariffMappings)
      .values([
        { tariffId: mappableTariff.id, partnerId: simPartner.id, ocpiTariffId: 'EVT-TARIFF-001' },
        {
          pricingGroupId: mappableTariff.pricingGroupId,
          partnerId: cpoSimPartner.id,
          ocpiTariffId: 'EVT-TARIFF-002',
        },
      ])
      .onConflictDoNothing();
  }
  console.log('  Roaming demo data created (sessions, CDRs, tariff mappings).');

  // Audit history rows so the station and site History tabs have entries.
  const [seedAdmin] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, initialAdminEmail));
  const auditActorId = seedAdmin?.id ?? null;
  const auditStations = createdStations.slice(0, 3);
  await db.insert(stationAuditLog).values(
    auditStations.flatMap((station, i) => {
      const input = at(stationRows, i);
      return [
        {
          stationId: station.id,
          stationIdSnapshot: station.id,
          action: 'created' as const,
          actor: 'operator' as const,
          actorUserId: auditActorId,
          before: null,
          after: { stationId: input.stationId, model: input.model, siteId: input.siteId },
          auditSiteId: input.siteId,
          createdAt: new Date(seedNow.getTime() - (10 - i) * 86400000),
        },
        {
          stationId: station.id,
          stationIdSnapshot: station.id,
          action: 'updated' as const,
          actor: 'operator' as const,
          actorUserId: auditActorId,
          before: { loadPriority: 5 },
          after: { loadPriority: input.loadPriority },
          notes: 'Adjusted load priority',
          auditSiteId: input.siteId,
          createdAt: new Date(seedNow.getTime() - (4 - i) * 86400000),
        },
      ];
    }),
  );
  const auditSites = createdSites.slice(0, 3);
  await db.insert(siteAuditLog).values(
    auditSites.flatMap((site, i) => [
      {
        siteId: site.id,
        siteIdSnapshot: site.id,
        action: 'created' as const,
        actor: 'operator' as const,
        actorUserId: auditActorId,
        before: null,
        after: { name: at(siteRows, i).name },
        createdAt: new Date(seedNow.getTime() - (12 - i) * 86400000),
      },
      {
        siteId: site.id,
        siteIdSnapshot: site.id,
        action: 'updated' as const,
        actor: 'operator' as const,
        actorUserId: auditActorId,
        before: { hoursOfOperation: null },
        after: { hoursOfOperation: 'Mon-Sun 5:00 AM - 11:00 PM' },
        notes: 'Set hours of operation',
        createdAt: new Date(seedNow.getTime() - (5 - i) * 86400000),
      },
    ]),
  );
  console.log('  Station and site audit history created.');

  // Charging profiles so the station Charging Profiles tab has entries.
  const profileStations = createdStations.slice(0, 2);
  await db.insert(chargingProfiles).values(
    profileStations.flatMap((station, i) => [
      {
        stationId: station.id,
        source: 'csms_set' as const,
        evseId: 0,
        chargingLimitSource: 'CSO',
        profileData: {
          id: 9100 + i * 10,
          stackLevel: 0,
          chargingProfilePurpose: 'ChargingStationMaxProfile',
          chargingProfileKind: 'Recurring',
          recurrencyKind: 'Daily',
          chargingSchedule: [
            {
              id: 1,
              chargingRateUnit: 'W',
              chargingSchedulePeriod: [
                { startPeriod: 0, limit: 22000 },
                { startPeriod: 28800, limit: 11000 },
                { startPeriod: 72000, limit: 22000 },
              ],
            },
          ],
        },
        sentAt: new Date(seedNow.getTime() - (6 - i) * 86400000),
      },
      {
        stationId: station.id,
        source: 'csms_set' as const,
        evseId: 0,
        chargingLimitSource: 'CSO',
        profileData: {
          id: 9101 + i * 10,
          stackLevel: 1,
          chargingProfilePurpose: 'TxDefaultProfile',
          chargingProfileKind: 'Absolute',
          chargingSchedule: [
            {
              id: 1,
              chargingRateUnit: 'W',
              chargingSchedulePeriod: [{ startPeriod: 0, limit: 11000 }],
            },
          ],
        },
        sentAt: new Date(seedNow.getTime() - (3 - i) * 86400000),
      },
    ]),
  );
  console.log('  Charging profiles created.');

  // Security events so the station Events tab shows a realistic log.
  const securityStations = createdStations.slice(0, 3);
  const securityEventTypes = [
    { type: 'StartupOfTheDevice', severity: 'info', ageHours: 240 },
    { type: 'SettingSystemTime', severity: 'info', ageHours: 168 },
    { type: 'ReconfigurationOfSecurityParameters', severity: 'warning', ageHours: 96 },
    { type: 'FirmwareUpdated', severity: 'info', ageHours: 48 },
    { type: 'InvalidCredentials', severity: 'critical', ageHours: 12 },
  ];
  await db.insert(securityEvents).values(
    securityStations.flatMap((station) =>
      securityEventTypes.map((e) => ({
        stationId: station.id,
        type: e.type,
        severity: e.severity,
        timestamp: new Date(seedNow.getTime() - e.ageHours * 3600000),
      })),
    ),
  );
  console.log('  Security events created.');

  // Bulk fleet reservations so the fleet Bulk Reservations tab has batches.
  const [bulkFleet] = createdFleets;
  if (bulkFleet != null) {
    const bulkFleetStations = await db
      .select({ stationId: fleetStations.stationId })
      .from(fleetStations)
      .where(eq(fleetStations.fleetId, bulkFleet.id))
      .limit(3);
    if (bulkFleetStations.length > 0) {
      const morningStart = new Date(seedNow.getTime() + 86400000);
      morningStart.setHours(6, 0, 0, 0);
      const morningEnd = new Date(morningStart.getTime() + 4 * 3600000);
      const pastStart = new Date(seedNow.getTime() - 3 * 86400000);
      pastStart.setHours(6, 0, 0, 0);
      const [activeBatch] = await db
        .insert(fleetReservations)
        .values([
          {
            fleetId: bulkFleet.id,
            name: 'Morning shift pre-charge',
            status: 'active',
            startsAt: morningStart,
            expiresAt: morningEnd,
          },
          {
            fleetId: bulkFleet.id,
            name: 'Weekend depot top-up',
            status: 'completed',
            startsAt: pastStart,
            expiresAt: new Date(pastStart.getTime() + 4 * 3600000),
          },
        ])
        .returning({ id: fleetReservations.id });
      if (activeBatch != null) {
        await db.insert(reservations).values(
          bulkFleetStations.map((row, i) => {
            const stationEvses = createdEvses.filter((e) => e.stationId === row.stationId);
            return {
              reservationId: 200 + i,
              stationId: row.stationId,
              evseId: stationEvses[0]?.id ?? null,
              driverId: pick(createdDrivers).id,
              status: 'scheduled' as const,
              startsAt: morningStart,
              expiresAt: morningEnd,
              fleetReservationId: activeBatch.id,
            };
          }),
        );
      }
      console.log('  Bulk fleet reservations created.');
    }
  }

  // The rows above have fixed numbers: the next reservation goes on after them.
  await db.execute(
    sql`SELECT setval('reservation_id_seq', (SELECT max(reservation_id) FROM reservations))`,
  );

  // Portal driver notifications
  const now = new Date();
  await db.insert(notifications).values([
    {
      eventType: 'session.Completed',
      channel: 'email',
      recipient: 'driver@evtivity.local',
      subject: 'Charging session complete',
      body: 'Your session has ended.',
      status: 'sent',
      metadata: { driverId: portalDriverId },
      createdAt: new Date(now.getTime() - 1 * 3600000),
    },
    {
      eventType: 'session.Started',
      channel: 'email',
      recipient: 'driver@evtivity.local',
      subject: 'Charging started',
      body: 'Your vehicle is now charging.',
      status: 'sent',
      metadata: { driverId: portalDriverId },
      createdAt: new Date(now.getTime() - 2 * 3600000),
    },
    {
      eventType: 'payment.Complete',
      channel: 'email',
      recipient: 'driver@evtivity.local',
      subject: 'Payment received',
      body: 'Payment of $5.00 captured.',
      status: 'sent',
      metadata: { driverId: portalDriverId },
      createdAt: new Date(now.getTime() - 3 * 3600000),
    },
    {
      eventType: 'session.Completed',
      channel: 'email',
      recipient: 'driver@evtivity.local',
      subject: 'Session complete',
      body: 'Charged 12.5 kWh.',
      status: 'sent',
      metadata: { driverId: portalDriverId },
      createdAt: new Date(now.getTime() - 24 * 3600000),
    },
    {
      eventType: 'session.Receipt',
      channel: 'email',
      recipient: 'driver@evtivity.local',
      subject: 'Receipt available',
      body: 'Your receipt is ready.',
      status: 'sent',
      metadata: { driverId: portalDriverId },
      createdAt: new Date(now.getTime() - 24 * 3600000),
    },
    {
      eventType: 'session.Started',
      channel: 'email',
      recipient: 'driver@evtivity.local',
      subject: 'Charging started',
      body: 'Session started at Station A.',
      status: 'sent',
      metadata: { driverId: portalDriverId },
      createdAt: new Date(now.getTime() - 72 * 3600000),
    },
    {
      eventType: 'payment.Complete',
      channel: 'email',
      recipient: 'driver@evtivity.local',
      subject: 'Payment processed',
      body: 'Payment of $8.25 captured.',
      status: 'sent',
      metadata: { driverId: portalDriverId },
      createdAt: new Date(now.getTime() - 96 * 3600000),
    },
    {
      eventType: 'driver.Welcome',
      channel: 'email',
      recipient: 'driver@evtivity.local',
      subject: 'Welcome to EVtivity',
      body: 'Thanks for signing up!',
      status: 'sent',
      metadata: { driverId: portalDriverId },
      createdAt: new Date(now.getTime() - 30 * 24 * 3600000),
    },
    {
      eventType: 'session.Completed',
      channel: 'email',
      recipient: 'driver@evtivity.local',
      subject: 'Session ended',
      body: 'Your session is complete.',
      status: 'sent',
      metadata: { driverId: portalDriverId },
      createdAt: new Date(now.getTime() - 120 * 3600000),
    },
  ]);

  // Portal driver vehicle
  await db.insert(vehicles).values({
    driverId: portalDriverId,
    make: 'Tesla',
    model: 'Model 3',
    year: '2024',
    color: 'white',
    bodyType: 'sedan',
    acPhases: 1,
  });

  // Portal driver RFID tokens
  await db.insert(driverTokens).values([
    {
      driverId: portalDriverId,
      idToken: 'RFID1234ABCD',
      tokenType: 'ISO14443',
      isActive: true,
    },
    {
      driverId: portalDriverId,
      idToken: 'RFID5678EFGH',
      tokenType: 'ISO14443',
      isActive: false,
    },
  ]);

  // Portal driver favorite stations (first 3 stations)
  const favoriteStations = createdStations.slice(0, 3);
  if (favoriteStations.length > 0) {
    await db
      .insert(driverFavoriteStations)
      .values(favoriteStations.map((s) => ({ driverId: portalDriverId, stationId: s.id })))
      .onConflictDoNothing();
  }

  console.log(
    `  Portal test driver data: ${String(portalCreatedSessions.length)} sessions, ${String(portalPaymentRows.length)} payments, 10 notifications, 1 vehicle, 2 RFID tokens, ${String(favoriteStations.length)} favorites.`,
  );

  // ------ Firmware Campaigns (4) ------
  const fwCampaignDefs: Array<{
    name: string;
    firmwareUrl: string;
    version: string;
    status: 'draft' | 'active' | 'completed' | 'cancelled';
    siteId?: string;
    stationCount: number;
  }> = [
    {
      name: 'v2.5.0 Security Patch',
      firmwareUrl: 'https://firmware.evtivity.com/v2.5.0.bin',
      version: '2.5.0',
      status: 'draft',
      stationCount: 0,
    },
    {
      name: 'v2.4.1 Hotfix',
      firmwareUrl: 'https://firmware.evtivity.com/v2.4.1.bin',
      version: '2.4.1',
      status: 'active',
      siteId: at(createdSites, 0).id,
      stationCount: 50,
    },
    {
      name: 'v2.3.0 Rollout',
      firmwareUrl: 'https://firmware.evtivity.com/v2.3.0.bin',
      version: '2.3.0',
      status: 'completed',
      stationCount: 80,
    },
    {
      name: 'v2.2.0 Beta',
      firmwareUrl: 'https://firmware.evtivity.com/v2.2.0-beta.bin',
      version: '2.2.0-beta',
      status: 'cancelled',
      stationCount: 30,
    },
  ];

  const createdCampaigns = await db
    .insert(firmwareCampaigns)
    .values(
      fwCampaignDefs.map((c) => ({
        name: c.name,
        firmwareUrl: c.firmwareUrl,
        version: c.version,
        status: c.status,
        targetFilter: c.siteId != null ? { siteId: c.siteId } : null,
      })),
    )
    .returning({ id: firmwareCampaigns.id });

  const fwStationStatuses: Array<
    'pending' | 'downloading' | 'downloaded' | 'installing' | 'installed' | 'failed'
  > = ['pending', 'downloading', 'downloaded', 'installing', 'installed', 'failed'];

  const fwStationRows: Array<{
    campaignId: string;
    stationId: string;
    status: 'pending' | 'downloading' | 'downloaded' | 'installing' | 'installed' | 'failed';
    errorInfo: string | null;
  }> = [];

  for (let ci = 0; ci < createdCampaigns.length; ci++) {
    const campaign = createdCampaigns[ci];
    const def = fwCampaignDefs[ci];
    if (campaign == null || def == null || def.stationCount === 0) continue;
    const stationPool = createdStations.slice(0, def.stationCount);
    for (const station of stationPool) {
      const status =
        def.status === 'completed'
          ? Math.random() > 0.1
            ? 'installed'
            : 'failed'
          : def.status === 'active'
            ? pick(fwStationStatuses)
            : 'pending';
      fwStationRows.push({
        campaignId: campaign.id,
        stationId: station.id,
        status,
        errorInfo: status === 'failed' ? 'Firmware verification failed' : null,
      });
    }
  }

  if (fwStationRows.length > 0) {
    await db.insert(firmwareCampaignStations).values(fwStationRows);
  }
  console.log(
    `  ${String(createdCampaigns.length)} firmware campaigns created (${String(fwStationRows.length)} station assignments).`,
  );

  // ------ Config Templates (3) with Pushes ------
  // Look up one OCPP 1.6 demo station's filter fields so its per-station
  // template can carry a fully-populated targetFilter (site, vendor, model,
  // station).
  const qrStationIdx = stationRows.findIndex((r) => !isOcpp2x(r.ocppProtocol));
  const qrStationId = qrStationIdx >= 0 ? at(stationRows, qrStationIdx).stationId : '';
  const qrStationDbId = qrStationIdx >= 0 ? (createdStations[qrStationIdx]?.id ?? null) : null;
  const [qrStationDetails] =
    qrStationDbId != null
      ? await db
          .select({
            id: chargingStations.id,
            siteId: chargingStations.siteId,
            vendorId: chargingStations.vendorId,
            model: chargingStations.model,
          })
          .from(chargingStations)
          .where(eq(chargingStations.id, qrStationDbId))
          .limit(1)
      : [null];

  // The boot push owns the heartbeat and meter value settings (station data
  // plans), so the demo templates hold none of them.
  const configTemplateDefs = [
    {
      name: 'Standard OCPP 2.1 Config',
      description: 'Default configuration for all OCPP 2.1 stations',
      ocppVersion: '2.1' as const,
      variables: [{ component: 'AuthCtrlr', variable: 'LocalPreAuthorize', value: 'true' }],
      pushCount: 2,
      stationsPerPush: 40,
    },
    {
      name: 'High-Traffic Site Config',
      description: 'Optimized settings for busy locations',
      ocppVersion: '2.1' as const,
      variables: [{ component: 'TxCtrlr', variable: 'StopTxOnInvalidId', value: 'true' }],
      targetFilter: { siteId: at(createdSites, 1).id },
      pushCount: 1,
      stationsPerPush: 25,
    },
    {
      name: 'OCPP 1.6 Legacy Config',
      description: 'Configuration for OCPP 1.6 stations',
      ocppVersion: '1.6' as const,
      variables: [{ component: '', variable: 'LocalPreAuthorize', value: 'true' }],
      pushCount: 1,
      stationsPerPush: 30,
    },
    {
      name: `${qrStationId} - Configurations`,
      description: `Auto generated. ${qrStationId} configurations (OCPP 1.6)`,
      ocppVersion: '1.6' as const,
      variables: [
        {
          component: '',
          variable: 'QR0',
          value: `http://localhost:7101/charge/${qrStationId}/1`,
        },
        {
          component: '',
          variable: 'QR1',
          value: `http://localhost:7101/charge/${qrStationId}/1`,
        },
        { component: '', variable: 'connCode0', value: qrStationId },
        { component: '', variable: 'connCode1', value: qrStationId },
        { component: '', variable: 'TariffCostCtrlr.Enabled', value: 'false' },
        {
          component: '',
          variable: 'TariffCostCtrlr.TariffFallbackMessage',
          value: 'Welcome to EVtivity Charging. Scan barcode to start.',
        },
      ],
      stationId: qrStationDetails?.id ?? null,
      targetFilter:
        qrStationDetails != null
          ? {
              stationId: qrStationDetails.id,
              ...(qrStationDetails.siteId != null ? { siteId: qrStationDetails.siteId } : {}),
              ...(qrStationDetails.vendorId != null ? { vendorId: qrStationDetails.vendorId } : {}),
              ...(qrStationDetails.model != null ? { model: qrStationDetails.model } : {}),
            }
          : null,
      pushCount: 0,
      stationsPerPush: 0,
    },
  ];

  const createdConfigTemplates = await db
    .insert(configTemplates)
    .values(
      configTemplateDefs.map((t) => ({
        name: t.name,
        description: t.description,
        ocppVersion: t.ocppVersion,
        variables: t.variables,
        targetFilter: t.targetFilter ?? null,
        ...('stationId' in t && t.stationId != null ? { stationId: t.stationId } : {}),
      })),
    )
    .returning({ id: configTemplates.id });

  let totalPushes = 0;
  let totalPushStations = 0;

  for (let ti = 0; ti < createdConfigTemplates.length; ti++) {
    const template = createdConfigTemplates[ti];
    const def = configTemplateDefs[ti];
    if (template == null || def == null) continue;

    for (let pi = 0; pi < def.pushCount; pi++) {
      const stationPool = createdStations.slice(
        pi * def.stationsPerPush,
        (pi + 1) * def.stationsPerPush,
      );
      const plan = demoConfigPush(
        stationPool.map((station) => station.id),
        pick,
      );

      const [push] = await db
        .insert(configTemplatePushes)
        .values({
          templateId: template.id,
          status: plan.status,
          stationCount: stationPool.length,
        })
        .returning({ id: configTemplatePushes.id });

      if (push != null && plan.stations.length > 0) {
        const pushStationRows = plan.stations.map((row) => ({ pushId: push.id, ...row }));
        await db.insert(configTemplatePushStations).values(pushStationRows);
        totalPushStations += pushStationRows.length;
      }
      totalPushes++;
    }
  }

  console.log(
    `  ${String(createdConfigTemplates.length)} config templates created (${String(totalPushes)} pushes, ${String(totalPushStations)} push station records).`,
  );

  // ------ Smart Charging Profile Templates ------
  const chargingProfileTemplateDefs = [
    {
      name: 'Off-Peak Charging Schedule',
      ocppVersion: '2.1',
      profilePurpose: 'ChargingStationMaxProfile',
      profileKind: 'Recurring',
      recurrencyKind: 'Daily',
      profileId: 100,
      stackLevel: 0,
      evseId: 0,
      chargingRateUnit: 'W',
      schedulePeriods: [
        { startPeriod: 0, limit: 22000 },
        { startPeriod: 21600, limit: 7400 },
        { startPeriod: 32400, limit: 11000 },
        { startPeriod: 61200, limit: 7400 },
        { startPeriod: 75600, limit: 22000 },
      ],
      duration: 86400,
      startSchedule: new Date('2026-01-01T00:00:00Z'),
    },
    {
      name: 'Weekend Full Power',
      ocppVersion: '2.1',
      profilePurpose: 'ChargingStationMaxProfile',
      profileKind: 'Recurring',
      recurrencyKind: 'Weekly',
      profileId: 101,
      stackLevel: 1,
      evseId: 0,
      chargingRateUnit: 'W',
      schedulePeriods: [
        { startPeriod: 0, limit: 11000 },
        { startPeriod: 432000, limit: 50000 },
      ],
      duration: 604800,
      startSchedule: new Date('2026-01-05T00:00:00Z'),
    },
    {
      name: 'Fleet Default 7kW',
      ocppVersion: '1.6',
      profilePurpose: 'TxDefaultProfile',
      profileKind: 'Absolute',
      recurrencyKind: null,
      profileId: 102,
      stackLevel: 0,
      evseId: 0,
      chargingRateUnit: 'W',
      schedulePeriods: [{ startPeriod: 0, limit: 7400 }],
      duration: null,
      startSchedule: null,
    },
    // Block-all test profile (2.1). Useful for verifying that pushing a 0W
    // TxDefaultProfile suspends charging on any active session. Generic — no
    // target filter so it applies to any station the operator selects.
    // stackLevel 7 ensures it wins against any other seeded profile (which
    // use stack 0/1) without exceeding the typical station max (8).
    {
      name: 'Test: Block All Charging (2.1)',
      ocppVersion: '2.1',
      profilePurpose: 'TxDefaultProfile',
      profileKind: 'Recurring',
      recurrencyKind: 'Daily',
      profileId: 998,
      stackLevel: 7,
      evseId: 0,
      chargingRateUnit: 'W',
      schedulePeriods: [{ startPeriod: 0, limit: 0 }],
      duration: 86400,
      startSchedule: new Date('2026-01-01T00:00:00Z'),
    },
    // Block-all test profile (1.6). Same semantics, OCPP 1.6 protocol.
    {
      name: 'Test: Block All Charging (1.6)',
      ocppVersion: '1.6',
      profilePurpose: 'TxDefaultProfile',
      profileKind: 'Recurring',
      recurrencyKind: 'Daily',
      profileId: 999,
      stackLevel: 7,
      evseId: 0,
      chargingRateUnit: 'W',
      schedulePeriods: [{ startPeriod: 0, limit: 0 }],
      duration: 86400,
      startSchedule: new Date('2026-01-01T00:00:00Z'),
    },
  ];

  const existingProfileTemplates = await db
    .select({ id: chargingProfileTemplates.id })
    .from(chargingProfileTemplates);

  if (existingProfileTemplates.length === 0) {
    await db.insert(chargingProfileTemplates).values(
      chargingProfileTemplateDefs.map((t) => ({
        name: t.name,
        ocppVersion: t.ocppVersion,
        profilePurpose: t.profilePurpose,
        profileKind: t.profileKind,
        recurrencyKind: t.recurrencyKind,
        profileId: t.profileId,
        stackLevel: t.stackLevel,
        evseId: t.evseId,
        chargingRateUnit: t.chargingRateUnit,
        schedulePeriods: t.schedulePeriods,
        duration: t.duration,
        startSchedule: t.startSchedule,
      })),
    );
    console.log(
      `  ${String(chargingProfileTemplateDefs.length)} smart charging profile templates created.`,
    );
  } else {
    console.log('  Smart charging profile templates already exist, skipping.');
  }

  // ------ Dashboard Snapshots ------
  // Delegate to the shared snapshot seeder so the inline and standalone
  // paths can't drift (the inline copy previously omitted ping columns and
  // had no ON CONFLICT). seedDashboardSnapshots handles every site that
  // exists in the DB at call time, including the ones we just created.
  const { seedDashboardSnapshots } = await import('./seed-snapshots.js');
  await seedDashboardSnapshots();

  // ------ Carbon Intensity Factors ------
  const { seedCarbonIntensityFactors } = await import('./seed-carbon.js');
  const carbonCount = await seedCarbonIntensityFactors();
  console.log(`  ${String(carbonCount)} carbon intensity factors seeded.`);

  // Assign a US carbon region to all sites that don't have one
  const usRegions = await db
    .select({ regionCode: carbonIntensityFactors.regionCode })
    .from(carbonIntensityFactors)
    .where(eq(carbonIntensityFactors.countryCode, 'US'));
  if (usRegions.length > 0) {
    for (let i = 0; i < createdSites.length; i++) {
      const region = usRegions[i % usRegions.length];
      if (region != null) {
        await db
          .update(sites)
          .set({ carbonRegionCode: region.regionCode })
          .where(eq(sites.id, createdSites[i]?.id ?? ''));
      }
    }
    console.log(`  ${String(createdSites.length)} sites assigned carbon regions.`);
  }

  // Backfill CO2 avoided on completed sessions with energy data
  const sessionsToBackfill = await db
    .select({
      id: chargingSessions.id,
      energyDeliveredWh: chargingSessions.energyDeliveredWh,
      carbonIntensityKgPerKwh: carbonIntensityFactors.carbonIntensityKgPerKwh,
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
    .innerJoin(sites, eq(chargingStations.siteId, sites.id))
    .innerJoin(
      carbonIntensityFactors,
      eq(sites.carbonRegionCode, carbonIntensityFactors.regionCode),
    )
    .where(
      and(isNotNull(chargingSessions.energyDeliveredWh), isNull(chargingSessions.co2AvoidedKg)),
    );

  let co2BackfillCount = 0;
  for (const session of sessionsToBackfill) {
    {
      const co2 = calculateCo2AvoidedKg(
        Number(session.energyDeliveredWh),
        Number(session.carbonIntensityKgPerKwh),
      );
      await db
        .update(chargingSessions)
        .set({ co2AvoidedKg: String(co2) })
        .where(eq(chargingSessions.id, session.id));
      co2BackfillCount++;
    }
  }
  console.log(`  ${String(co2BackfillCount)} sessions backfilled with CO2 avoided.`);

  // ------ Summary ------
  console.log('\nSeed complete. Summary:');
  console.log('  45 settings');
  console.log(`  ${String(createdSites.length)} sites`);
  console.log(`  ${String(createdVendors.length)} vendors`);
  console.log(`  ${String(createdStations.length)} charging stations`);
  console.log(`  ${String(createdEvses.length)} EVSEs`);
  console.log(`  ${String(connectorRows.length)} connectors`);
  console.log('  3 roles');
  console.log(`  ${String(userRows.length)} users`);
  console.log(`  ${String(createdDrivers.length)} drivers`);
  console.log(`  ${String(tokenRows.length)} driver tokens`);
  console.log(`  ${String(vehicleRows.length)} vehicles`);
  console.log(`  ${String(createdFleets.length)} fleets`);
  console.log(`  ${String(fleetDriverRows.length)} fleet-driver assignments`);
  console.log(`  ${String(fleetStationRows.length)} fleet-station assignments`);
  console.log(`  ${String(holidayRows.length)} pricing holidays`);
  console.log(
    `  ${String(createdPricingGroups.length)} pricing groups (tariffs seeded by migration)`,
  );
  console.log(`  ${String(pgStationRows.length)} pricing-station assignments`);
  console.log(`  ${String(pgFleetRows.length)} pricing-fleet assignments`);
  console.log(`  ${String(createdSessions.length)} charging sessions`);
  console.log(`  ${String(eventRows.length)} transaction events`);
  console.log(`  ${String(meterValueRows.length)} meter values`);
  console.log(`  ${String(reservationRows.length)} reservations`);
  console.log(`  ${String(paymentRecordRows.length)} payment records`);
  console.log(`  ${String(createdCases.length)} support cases`);
  console.log(`  ${String(caseSessionRows.length)} support case session links`);
  console.log(`  ${String(messageRows.length)} support case messages`);
  console.log(
    `  ${String(createdCampaigns.length)} firmware campaigns (${String(fwStationRows.length)} station assignments)`,
  );
  console.log(
    `  ${String(createdConfigTemplates.length)} config templates (${String(totalPushes)} pushes, ${String(totalPushStations)} push stations)`,
  );
  console.log('  2 OCPI simulator partners (NL/SIM, DE/CPO; registration tokens printed above)');
  console.log('  Dashboard snapshots seeded for the last 14 days (see seedDashboardSnapshots).');

  await seedDemoLegalAcceptancesStep();
  // Seeded invoices get the snapshot an upgraded install's invoices get.
  await backfillInvoiceSnapshots(client);

  await client.end();
}

/**
 * The finance demo on the station of the fleet billing demo's sessions: on every demo seed
 * and rerun, so a demo seeded earlier gets it. Fixed ids: a rerun adds nothing.
 */
async function seedFinanceDemoStep(now: Date, currency: string): Promise<void> {
  const { financeDemoStation, seedFinanceDemo } = await import('./seed-demo-finance.js');
  const station = await financeDemoStation(client);
  if (station == null) {
    console.log('  Finance demo skipped: the fleet billing demo sessions are missing.');
    return;
  }
  const finance = await seedFinanceDemo(client, { now, currency, ...station });
  console.log(
    `  Finance demo: finance user ${finance.financeUser}, ${String(finance.sessions)} sessions, ${String(finance.payments.created)} payments recorded (${String(finance.payments.present)} present, ${String(finance.payments.skipped)} left out).`,
  );
}

/** Demo drivers answer version 1 of each legal document, so the demo portal is not blocked. */
async function seedDemoLegalAcceptancesStep(): Promise<void> {
  const { seedDemoDriverLegalAcceptances } = await import('./lib/legal-acceptances.js');
  const written = await seedDemoDriverLegalAcceptances();
  if (written > 0) {
    console.log(`  ${String(written)} demo driver legal acceptances of version 1 recorded.`);
  }
}

seed().catch((err: unknown) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
