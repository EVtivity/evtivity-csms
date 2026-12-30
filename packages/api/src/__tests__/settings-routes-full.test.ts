// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

process.env['JWT_SECRET'] = process.env['JWT_SECRET'] || 'test-secret';

// DB mock helpers
let dbResults: unknown[][] = [];
let dbCallIndex = 0;
function setupDbResults(...results: unknown[][]) {
  dbResults = results;
  dbCallIndex = 0;
}
function makeChain() {
  const chain: Record<string, unknown> = {};
  const methods = [
    'select',
    'from',
    'where',
    'orderBy',
    'limit',
    'offset',
    'innerJoin',
    'leftJoin',
    'groupBy',
    'values',
    'returning',
    'set',
    'onConflictDoUpdate',
    'delete',
    'insert',
    'update',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  let awaited = false;
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const r = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(r).then(resolve, reject);
    }
    return Promise.resolve([]).then(resolve, reject);
  };
  chain['catch'] = (reject?: (r: unknown) => unknown) => Promise.resolve([]).catch(reject);
  return chain;
}

vi.mock('../lib/site-access.js', async () =>
  (await import('./helpers/site-access-mock.js')).siteAccessMock(),
);

const { legalVersions } = vi.hoisted(() => ({
  legalVersions: { get: vi.fn() },
}));

vi.mock('../lib/checked-settings.js', async () =>
  (await import('./helpers/checked-settings-mock.js')).checkedSettingsMock(),
);

vi.mock('@evtivity/database', () => ({
  // OCPI tariff push after a pricing setting change: roaming off in these tests.
  isRoamingEnabled: vi.fn().mockResolvedValue(false),
  getCurrentLegalVersions: () => legalVersions.get(),
  isDriverRfidSelfServiceEnabled: vi.fn(() => Promise.resolve(true)),
  clearDriverRfidSelfServiceCache: vi.fn(),
  RFID_SELF_SERVICE_SETTING_KEY: 'portal.rfidSelfServiceEnabled',
  SESSIONS_AT_ONCE_SETTING_KEY: 'rfid.sessionsAtOncePerCard',
  clearSessionsAtOnceCache: vi.fn(),
  getListPageSizes: vi.fn(() => Promise.resolve({ desktop: 10, tablet: 10, mobile: 10 })),
  clearListPageSizeCache: vi.fn(),
  STATION_UNITS_SETTING_KEY: 'stationUnits.enabled',
  isStationUnitsFeatureEnabled: vi.fn(() => Promise.resolve(true)),
  clearStationUnitsFeatureCache: vi.fn(),
  writeStationUnitsSetting: vi.fn(),
  getCompanyCurrency: vi.fn(() => Promise.resolve('USD')),
  getCompanyTaxBasis: vi.fn(() => Promise.resolve('net')),
  getSystemTimezone: () => Promise.resolve('Europe/Berlin'),
  getCompanyPriceDisplay: vi.fn(() => Promise.resolve('net')),
  clearSystemSettingsCache: vi.fn(),
  clearGuestChargingCache: vi.fn(),
  clearGuestVelocityCache: vi.fn(),
  GUEST_STARTS_PER_IP_PER_HOUR_KEY: 'guest.startsPerIpPerHour',
  GUEST_DECLINES_PER_IP_PER_HOUR_KEY: 'guest.declinesPerIpPerHour',
  MAX_GUEST_VELOCITY_LIMIT: 10_000,
  parseGuestVelocityLimit: vi.fn((value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000
      ? value
      : null,
  ),
  clearMobileAppConfigCache: vi.fn(),
  clearStationMessageSettingsCache: vi.fn(),
  clearWebhookSettingsCache: vi.fn(),
  clearRoamingCache: vi.fn(),
  clearSupportCache: vi.fn(),
  clearFleetCache: vi.fn(),
  clearFleetChargingSettingCache: vi.fn(),
  clearVdv463SettingCache: vi.fn(),
  WEBHOOK_ALLOWED_PRIVATE_HOSTS_KEY: 'notifications.webhookAllowedPrivateHosts',
  PREPAID_LOW_CREDIT_THRESHOLD_KEY: 'prepaid.lowCreditThresholdCents',
  MAX_PREPAID_LOW_CREDIT_THRESHOLD_CENTS: 100_000_000,
  parsePrepaidLowCreditThresholdCents: (value: unknown) =>
    typeof value === 'number' ? value : null,
  clearPrepaidSettingsCache: vi.fn(),
  INVOICE_PAYMENT_TERMS_DAYS_KEY: 'invoice.paymentTermsDays',
  MAX_INVOICE_PAYMENT_TERMS_DAYS: 365,
  parseInvoicePaymentTermsDays: (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 365
      ? value
      : null,
  FLEET_INVOICE_RUN_DAY_KEY: 'fleet.invoiceRunDay',
  MAX_FLEET_INVOICE_RUN_DAY: 28,
  parseFleetInvoiceRunDay: () => null,
  clearInvoiceSettingsCache: vi.fn(),
  FLEET_CREDIT_RESERVATION_KEY: 'fleet.creditReservationCents',
  MAX_FLEET_CREDIT_RESERVATION_CENTS: 100_000_000,
  parseFleetCreditReservationCents: (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100_000_000
      ? value
      : null,
  clearFleetCreditSettingsCache: vi.fn(),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        select: vi.fn(() => makeChain()),
        insert: vi.fn(() => makeChain()),
        update: vi.fn(() => makeChain()),
        delete: vi.fn(() => makeChain()),
      };
      return fn(tx);
    }),
  },
  settings: {},
  writeAudit: vi.fn().mockResolvedValue(undefined),
  siteAuditLog: {},
  stationAuditLog: {},
  driverAuditLog: {},
  fleetAuditLog: {},
  userAuditLog: {},
  vehicleAuditLog: {},
  supportCaseAuditLog: {},
  ocpiPartnerAuditLog: {},
  certificateAuditLog: {},
  roleAuditLog: {},
  apiKeyAuditLog: {},
  settingAuditLog: {},
  smartChargingTemplateAuditLog: {},
  configTemplateAuditLog: {},
  firmwareCampaignAuditLog: {},
  stationImageAuditLog: {},
  localAuthListAuditLog: {},
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  like: vi.fn(),
  ilike: vi.fn(),
  inArray: vi.fn(),
  sql: vi.fn(),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
}));

vi.mock('@evtivity/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/lib')>();
  return {
    typedSettingValue: actual.typedSettingValue,
    DEFAULT_SMTP_PORT: 587,
    OCTT_PENDING_RESTORE_SETTING_KEY: actual.OCTT_PENDING_RESTORE_SETTING_KEY,
    WEBHOOK_SIGNING_SECRET_KEY: actual.WEBHOOK_SIGNING_SECRET_KEY,
    isChargerPlateColorKey: actual.isChargerPlateColorKey,
    normalizeChargerPlateColor: actual.normalizeChargerPlateColor,
    resolveChargerPlateColor: actual.resolveChargerPlateColor,
    assertTemplateAllowed: actual.assertTemplateAllowed,
    EmailLayoutContentMissingError: actual.EmailLayoutContentMissingError,
    EMAIL_LAYOUT_TEMPLATE: actual.EMAIL_LAYOUT_TEMPLATE,
    isDataRetentionSettingKey: actual.isDataRetentionSettingKey,
    isDataPlanSettingKey: actual.isDataPlanSettingKey,
    validateDataPlanSetting: actual.validateDataPlanSetting,
    normalizeMeasurandList: actual.normalizeMeasurandList,
    UPDATE_CHECK_SETTING_KEY: actual.UPDATE_CHECK_SETTING_KEY,
    encryptString: vi.fn((_val: string, _key: string) => 'encrypted-value'),
    decryptString: actual.decryptString,
    clearNotificationSettingsCache: vi.fn(),
    createLogger: actual.createLogger,
    isSupportedCurrency: actual.isSupportedCurrency,
    SUPPORTED_CURRENCIES: actual.SUPPORTED_CURRENCIES,
    isPriceDisplay: actual.isPriceDisplay,
    PRICE_DISPLAYS: actual.PRICE_DISPLAYS,
    isStationMessageLanguage: actual.isStationMessageLanguage,
    STATION_MESSAGE_LANGUAGES: actual.STATION_MESSAGE_LANGUAGES,
    isTaxBasis: actual.isTaxBasis,
    isDistanceUnit: actual.isDistanceUnit,
    isUiLanguage: actual.isUiLanguage,
    isValidTimezone: actual.isValidTimezone,
    SYSTEM_DISTANCE_UNIT_KEY: actual.SYSTEM_DISTANCE_UNIT_KEY,
    SYSTEM_DRIVER_LANGUAGE_KEY: actual.SYSTEM_DRIVER_LANGUAGE_KEY,
    SYSTEM_TIMEZONE_KEY: actual.SYSTEM_TIMEZONE_KEY,
    OCPI_TARIFF_SETTING_KEYS: actual.OCPI_TARIFF_SETTING_KEYS,
    TAX_BASES: actual.TAX_BASES,
    UI_LANGUAGES: actual.UI_LANGUAGES,
    isMobileAppSettingKey: actual.isMobileAppSettingKey,
    parseMobileAppList: actual.parseMobileAppList,
    parseMobileAppSetting: actual.parseMobileAppSetting,
    MOBILE_APP_URL_SCHEMES_KEY: actual.MOBILE_APP_URL_SCHEMES_KEY,
    MOBILE_APP_ANDROID_PACKAGES_KEY: actual.MOBILE_APP_ANDROID_PACKAGES_KEY,
    MOBILE_APP_IOS_APP_IDS_KEY: actual.MOBILE_APP_IOS_APP_IDS_KEY,
    MOBILE_APP_ANDROID_APP_LINKS_KEY: actual.MOBILE_APP_ANDROID_APP_LINKS_KEY,
    parseAllowedPrivateHosts: actual.parseAllowedPrivateHosts,
    isPrivateUrl: actual.isPrivateUrl,
    isUnroutableAddress: actual.isUnroutableAddress,
    MAX_ALLOWED_PRIVATE_HOSTS: actual.MAX_ALLOWED_PRIVATE_HOSTS,
    validateAiBaseUrl: actual.validateAiBaseUrl,
    isAiBaseUrlSettingKey: actual.isAiBaseUrlSettingKey,
    isAiSettingKey: actual.isAiSettingKey,
    isAiNumberSettingKey: actual.isAiNumberSettingKey,
    isAiFlagSettingKey: actual.isAiFlagSettingKey,
    AI_MCP_MAX_ALLOWED_ORIGINS: actual.AI_MCP_MAX_ALLOWED_ORIGINS,
    normalizeAiSettingValue: actual.normalizeAiSettingValue,
    AI_NUMBER_SETTINGS: actual.AI_NUMBER_SETTINGS,
    AI_PROVIDER_IDS: actual.AI_PROVIDER_IDS,
    AI_EFFORTS: actual.AI_EFFORTS,
    AI_SUPPORT_TONES: actual.AI_SUPPORT_TONES,
    REMOVED_AI_SETTING_KEYS: actual.REMOVED_AI_SETTING_KEYS,
    PDF_LOGO_KEY: actual.PDF_LOGO_KEY,
    PDF_FOOTER_KEY: actual.PDF_FOOTER_KEY,
    MAX_PDF_LOGO_BYTES: actual.MAX_PDF_LOGO_BYTES,
    MAX_PDF_FOOTER_LENGTH: actual.MAX_PDF_FOOTER_LENGTH,
    MAX_PDF_FOOTER_LINES: actual.MAX_PDF_FOOTER_LINES,
    normalizePdfLogo: actual.normalizePdfLogo,
    normalizePdfFooter: actual.normalizePdfFooter,
    INVOICE_SELLER_MAX_LENGTHS: actual.INVOICE_SELLER_MAX_LENGTHS,
    COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY: actual.COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
    COMPANY_EINVOICE_ENDPOINT_ID_KEY: actual.COMPANY_EINVOICE_ENDPOINT_ID_KEY,
    COMPANY_INVOICE_EMAIL_KEY: actual.COMPANY_INVOICE_EMAIL_KEY,
    isInvoiceSellerSettingKey: actual.isInvoiceSellerSettingKey,
    normalizeInvoiceSellerSetting: actual.normalizeInvoiceSellerSetting,
    REMOVED_INVOICE_SELLER_SETTING_KEYS: actual.REMOVED_INVOICE_SELLER_SETTING_KEYS,
    COMPANY_VAT_ID_KEY: actual.COMPANY_VAT_ID_KEY,
    COMPANY_BIC_KEY: actual.COMPANY_BIC_KEY,
    COMPANY_IBAN_KEY: actual.COMPANY_IBAN_KEY,
    INVOICE_EPC_QR_ENABLED_KEY: actual.INVOICE_EPC_QR_ENABLED_KEY,
    INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY: actual.INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY,
    INVOICE_PAYMENT_QR_FALLBACK_KEY: actual.INVOICE_PAYMENT_QR_FALLBACK_KEY,
    PAYMENT_QR_FALLBACK_MAX_LENGTH: actual.PAYMENT_QR_FALLBACK_MAX_LENGTH,
    normalizePaymentQrFallback: actual.normalizePaymentQrFallback,
    INVOICE_PAYMENT_MAX_LENGTHS: actual.INVOICE_PAYMENT_MAX_LENGTHS,
    isInvoicePaymentSettingKey: actual.isInvoicePaymentSettingKey,
    normalizeInvoicePaymentSetting: actual.normalizeInvoicePaymentSetting,
  };
});

const mockConfig = vi.hoisted(() => ({
  SETTINGS_ENCRYPTION_KEY: 'test-encryption-key-32chars!!!!!!',
  COOKIE_DOMAIN: undefined as string | undefined,
  JWT_SECRET: 'test-secret',
  NODE_ENV: 'test',
  CSMS_URL: 'http://localhost',
  PORTAL_URL: 'http://localhost:5174',
}));

vi.mock('../lib/config.js', () => ({
  config: mockConfig,
}));

const { mockClearObjectStorageCache, mockGetObjectStorage } = vi.hoisted(() => ({
  mockClearObjectStorageCache: vi.fn(),
  mockGetObjectStorage: vi.fn(),
}));

vi.mock('../services/storage.service.js', () => ({
  clearObjectStorageCache: mockClearObjectStorageCache,
  getObjectStorage: mockGetObjectStorage,
}));

// The fresh proof itself has its own tests (session-proof, mfa-factor-proof).
const proofState = vi.hoisted(() => ({ calls: 0, apiKey: false }));
vi.mock('../lib/mfa-factor-proof.js', async () => {
  const { z } = await import('zod');
  return { factorProof: z.object({ kind: z.string() }).loose() };
});
vi.mock('../lib/session-proof.js', () => ({
  sessionProofErrorFields: {},
  SESSION_PROOF_ERROR_CODES: ['VALIDATION_ERROR', 'INVALID_PASSWORD'],
  isApiKeyRequest: () => proofState.apiKey,
  requireSessionProof: async (
    _request: unknown,
    reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    proof: unknown,
  ) => {
    proofState.calls += 1;
    if (proof != null) return true;
    await reply
      .status(400)
      .send({ error: 'Proof required', code: 'VALIDATION_ERROR', proofKinds: ['password'] });
    return false;
  },
}));

vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: vi.fn(() => Promise.resolve(true)),
  authorize:
    () =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (n: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
      }
    },
}));

vi.mock('../lib/payments.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/payments.js')>()),
  clearPaymentCaches: vi.fn(),
}));

const { mockAssertWritable } = vi.hoisted(() => ({ mockAssertWritable: vi.fn() }));
// The report generators are not loaded: a time zone change moves the schedules
// (31-reports covers it).
vi.mock('@evtivity/services/report.service', () => ({
  rescheduleReportSchedules: vi.fn().mockResolvedValue(0),
}));

vi.mock('@evtivity/services/station-message.service', () => ({
  requestStationMessageRepush: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/provider-switch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/provider-switch.js')>()),
  assertPaymentProviderWritable: mockAssertWritable,
}));

import { PaymentProviderUpgradePendingError } from '@evtivity/payments';
import { registerAuth } from '../plugins/auth.js';
import { settingsRoutes } from '../routes/settings.js';
import { db } from '@evtivity/database';
import { clearPaymentCaches } from '../lib/payments.js';

const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  settingsRoutes(app);
  await app.ready();
  return app;
}

// Imported once, not in the first test: loading the module graph can exceed the 5 s test timeout under load.
let libModule: typeof import('@evtivity/lib');
beforeAll(async () => {
  libModule = await import('@evtivity/lib');
}, 30_000);

describe('Settings routes - full coverage', () => {
  let app: FastifyInstance;
  let operatorToken: string;

  beforeAll(async () => {
    app = await buildApp();
    operatorToken = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    vi.clearAllMocks();
  });

  // ----------------------------------------------------------------
  // GET /v1/portal/content/:type (public legal content)
  // ----------------------------------------------------------------
  describe('GET /v1/portal/content/:type', () => {
    function published(texts: Record<string, string>): void {
      legalVersions.get.mockResolvedValue(
        new Map([
          [
            'privacy_policy',
            {
              id: 'ldc_000000000002',
              key: 'privacy_policy',
              names: { en: 'Privacy Policy', zh: '隐私政策' },
              system: true,
              requirement: 'acknowledge',
              current: {
                id: 'ldv_000000000002',
                number: 3,
                texts,
                requiresRenewal: false,
                publishedAt: new Date('2026-12-05T10:00:00.000Z'),
                renewalFloor: 1,
              },
            },
          ],
          [
            'terms_of_service',
            {
              id: 'ldc_000000000001',
              key: 'terms_of_service',
              names: { en: 'Terms of Service' },
              system: true,
              requirement: 'accept',
              current: null,
            },
          ],
          [
            'house-rules',
            {
              id: 'ldc_house',
              key: 'house-rules',
              names: { en: 'House Rules', de: 'Hausordnung' },
              system: false,
              requirement: 'none',
              current: {
                id: 'ldv_h1',
                number: 1,
                texts: { en: '<p>Rules</p>' },
                requiresRenewal: false,
                publishedAt: new Date('2026-12-05T10:00:00.000Z'),
                renewalFloor: 1,
              },
            },
          ],
          [
            'draft-only',
            {
              id: 'ldc_draft',
              key: 'draft-only',
              names: { en: 'Draft Only' },
              system: false,
              requirement: 'accept',
              current: null,
            },
          ],
        ]),
      );
    }

    it('returns the current version in the requested language', async () => {
      published({ en: '<h1>EN</h1>', zh: '<h1>Custom ZH</h1>' });
      const res = await app.inject({
        method: 'GET',
        url: '/portal/content/privacy-policy?lang=zh',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        key: 'privacy_policy',
        name: '隐私政策',
        html: '<h1>Custom ZH</h1>',
        version: 3,
        publishedAt: '2026-12-05T10:00:00.000Z',
      });
    });

    it('falls back to the English text of the version for a language it lacks', async () => {
      published({ en: '<h1>EN</h1>' });
      const res = await app.inject({
        method: 'GET',
        url: '/portal/content/privacy-policy?lang=de',
      });
      expect(res.json().html).toBe('<h1>EN</h1>');
    });

    it('shows the built-in template while no version is published', async () => {
      published({ en: '<h1>EN</h1>' });
      const res = await app.inject({
        method: 'GET',
        url: '/portal/content/terms-of-service?lang=zh',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().html).toContain('<h1>服务条款</h1>');
      expect(res.json().version).toBeNull();
    });

    it('defaults to English without a lang parameter', async () => {
      published({ en: '<h1>EN</h1>', de: '<h1>DE</h1>' });
      const res = await app.inject({ method: 'GET', url: '/portal/content/privacy-policy' });
      expect(res.json().html).toBe('<h1>EN</h1>');
    });

    it('serves an empty document when the read fails, never an error', async () => {
      legalVersions.get.mockRejectedValue(new Error('database down'));
      const res = await app.inject({ method: 'GET', url: '/portal/content/privacy-policy' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        key: 'privacy_policy',
        name: '',
        html: '',
        version: null,
        publishedAt: null,
      });
    });

    it('serves a document an operator added by its key, with its name', async () => {
      published({ en: '<h1>EN</h1>' });
      const res = await app.inject({ method: 'GET', url: '/portal/content/house-rules?lang=de' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        key: 'house-rules',
        name: 'Hausordnung',
        html: '<p>Rules</p>',
        version: 1,
      });
      // The system documents answer under their key too.
      const byKey = await app.inject({ method: 'GET', url: '/portal/content/privacy_policy' });
      expect(byKey.json().version).toBe(3);
    });

    it('answers 404 for an archived, unknown or never published document (L6)', async () => {
      published({ en: '<h1>EN</h1>' });
      for (const key of ['archived-rules', 'draft-only', 'Bad Key']) {
        const res = await app.inject({
          method: 'GET',
          url: `/portal/content/${encodeURIComponent(key)}`,
        });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_NOT_FOUND' });
      }
    });

    it('rejects an unsupported language', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/portal/content/privacy-policy?lang=fr',
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ----------------------------------------------------------------
  // GET /v1/portal/branding (public, no auth required)
  // ----------------------------------------------------------------
  describe('GET /v1/portal/branding', () => {
    it('returns branding settings with short keys', async () => {
      setupDbResults([
        { key: 'company.name', value: 'Acme Charging' },
        { key: 'company.logo', value: 'https://example.com/logo.png' },
      ]);
      const res = await app.inject({ method: 'GET', url: '/portal/branding' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.name).toBe('Acme Charging');
      expect(body.logo).toBe('https://example.com/logo.png');
    });

    it('returns only the defaults and the portal URL when no company settings exist', async () => {
      const { config } = await import('../lib/config.js');
      setupDbResults([]);
      const res = await app.inject({ method: 'GET', url: '/portal/branding' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        currency: 'USD',
        priceDisplay: 'net',
        taxBasis: 'net',
        timezone: 'Europe/Berlin',
        portalUrl: config.PORTAL_URL,
        // No brand color stored: the charger plates take the default brand blue.
        chargerColorAc: '#2563eb',
        chargerColorDc: '#2563eb',
      });
    });

    it('returns the QR code icon as qrCodeIcon', async () => {
      setupDbResults([
        { key: 'company.name', value: 'Acme Charging' },
        { key: 'company.qrCodeIcon', value: '<svg/>' },
      ]);
      const res = await app.inject({ method: 'GET', url: '/portal/branding' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.qrCodeIcon).toBe('<svg/>');
      expect(body.name).toBe('Acme Charging');
      expect(body).not.toHaveProperty('company.qrCodeIcon');
    });

    it('converts non-string values to empty string', async () => {
      setupDbResults([
        { key: 'company.theme', value: 123 },
        { key: 'company.supportEmail', value: true },
        // Not a public branding key: never returned.
        { key: 'company.active', value: true },
      ]);
      const res = await app.inject({ method: 'GET', url: '/portal/branding' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.theme).toBe('');
      expect(body.supportEmail).toBe('');
      expect(body).not.toHaveProperty('active');
    });

    it('works without auth token (public endpoint)', async () => {
      setupDbResults([]);
      const res = await app.inject({ method: 'GET', url: '/portal/branding' });
      expect(res.statusCode).toBe(200);
    });
  });

  // ----------------------------------------------------------------
  // GET /v1/settings (authenticated, list all)
  // ----------------------------------------------------------------
  describe('GET /v1/settings', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({ method: 'GET', url: '/settings' });
      expect(res.statusCode).toBe(401);
    });

    it('returns all settings as key-value map', async () => {
      setupDbResults([
        { key: 'smtp.host', value: 'mail.example.com' },
        { key: 'smtp.port', value: 587 },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body['smtp.host']).toBe('mail.example.com');
      expect(body['smtp.port']).toBe(587);
    });

    it('returns empty object when no settings exist', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({});
    });
  });

  // ----------------------------------------------------------------
  // GET /v1/settings/:key (authenticated, single setting)
  // ----------------------------------------------------------------
  describe('GET /v1/settings/:key', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({ method: 'GET', url: '/settings/twilio.fromNumber' });
      expect(res.statusCode).toBe(401);
    });

    it('returns a setting by key', async () => {
      setupDbResults([{ key: 'twilio.fromNumber', value: 'mail.example.com' }]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/twilio.fromNumber',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.key).toBe('twilio.fromNumber');
      expect(body.value).toBe('mail.example.com');
    });

    it('returns 404 when setting not found', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/nonexistent',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Setting not found');
      expect(body.code).toBe('SETTING_NOT_FOUND');
    });
  });

  // ----------------------------------------------------------------
  // PATCH /v1/settings/:key (authenticated, update existing)
  // ----------------------------------------------------------------
  describe('PATCH /v1/settings/:key', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: '/settings/twilio.fromNumber',
        payload: { value: 'new-host' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('updates a setting and returns the updated row', async () => {
      // 1: before SELECT, 2: UPDATE returning
      setupDbResults(
        [{ key: 'twilio.fromNumber', value: 'old-host' }],
        [{ key: 'twilio.fromNumber', value: '"new-host"' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: '/settings/twilio.fromNumber',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value: 'new-host' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.key).toBe('twilio.fromNumber');
    });

    it('returns 404 when updating a nonexistent setting', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PATCH',
        url: '/settings/nonexistent',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value: 'anything' },
      });
      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Setting not found');
      expect(body.code).toBe('SETTING_NOT_FOUND');
    });

    it('handles non-string value (object)', async () => {
      // 1: before SELECT, 2: UPDATE returning
      setupDbResults(
        [{ key: 'app.config', value: '{}' }],
        [{ key: 'app.config', value: '{"debug":true}' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: '/settings/app.config',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value: { debug: true } },
      });
      expect(res.statusCode).toBe(200);
    });
  });

  // ----------------------------------------------------------------
  // PUT /v1/settings/:key (authenticated, upsert)
  // ----------------------------------------------------------------
  describe('PUT /v1/settings/:key', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/new.key',
        payload: { value: 'hello' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('upserts a setting and returns the row', async () => {
      // 1: before SELECT, 2: INSERT...returning
      setupDbResults([], [{ key: 'new.key', value: '"hello"' }]);
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/new.key',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value: 'hello' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.key).toBe('new.key');
      expect(clearPaymentCaches).not.toHaveBeenCalled();
    });

    it('clears the payment caches after writing a payment setting', async () => {
      setupDbResults([], [{ key: 'payments.provider', value: 'adyen' }]);
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/payments.provider',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value: 'adyen' },
      });
      expect(res.statusCode).toBe(200);
      expect(clearPaymentCaches).toHaveBeenCalledTimes(1);
    });

    it.each(['PUT', 'PATCH'] as const)(
      '%s answers 409 and writes nothing while the provider-switch guard refuses',
      async (method) => {
        const details = {
          legacyConnections: 1,
          hosts: ['172.18.0.5'],
          lastLegacySeenAt: null,
          watchCheckedAt: null,
        };
        mockAssertWritable.mockRejectedValueOnce(
          new PaymentProviderUpgradePendingError('adyen', details),
        );
        setupDbResults([], [{ key: 'payments.provider', value: 'adyen' }]);
        const res = await app.inject({
          method,
          url: '/settings/payments.provider',
          headers: { authorization: `Bearer ${operatorToken}` },
          payload: { value: 'adyen' },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toEqual({
          error:
            'A process older than v0.1.38 is still connected. Finish the upgrade, then select Adyen.',
          code: 'PAYMENT_PROVIDER_UPGRADE_PENDING',
          details,
        });
        expect(mockAssertWritable).toHaveBeenCalledWith('payments.provider', 'adyen');
        expect(dbCallIndex).toBe(0);
        expect(clearPaymentCaches).not.toHaveBeenCalled();
      },
    );

    it('passes a failed guard check on as 500', async () => {
      mockAssertWritable.mockRejectedValueOnce(new Error('redis down'));
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/payments.provider',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value: 'adyen' },
      });
      expect(res.statusCode).toBe(500);
      expect(dbCallIndex).toBe(0);
    });

    it('does not clear the payment caches when the write fails', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/stripe.publishableKey',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value: 'pk_test_1' },
      });
      expect(res.statusCode).toBe(500);
      expect(clearPaymentCaches).not.toHaveBeenCalled();
    });

    it('throws when insert returns no rows', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/new.key',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value: 'hello' },
      });
      expect(res.statusCode).toBe(500);
    });
  });

  // ----------------------------------------------------------------
  // DELETE /v1/settings/:key (authenticated)
  // ----------------------------------------------------------------
  describe('DELETE /v1/settings/:key', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: '/settings/old.key',
      });
      expect(res.statusCode).toBe(401);
    });

    it('deletes a setting and returns it', async () => {
      setupDbResults([{ key: 'old.key', value: '"bye"' }]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/settings/old.key',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.key).toBe('old.key');
    });

    it('clears the payment caches after deleting a payment setting', async () => {
      setupDbResults([{ key: 'simulated.resultMode', value: 'approve' }]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/settings/simulated.resultMode',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(clearPaymentCaches).toHaveBeenCalledTimes(1);
    });

    it('returns 404 when deleting a nonexistent setting', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/settings/nonexistent',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Setting not found');
      expect(body.code).toBe('SETTING_NOT_FOUND');
    });
  });

  // ----------------------------------------------------------------
  // GET /v1/settings/s3/status (authenticated)
  // ----------------------------------------------------------------
  describe('GET /v1/settings/s3/status', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({ method: 'GET', url: '/settings/s3/status' });
      expect(res.statusCode).toBe(401);
    });

    it('returns configured: true when all s3 keys are present and non-empty', async () => {
      setupDbResults([
        { key: 's3.bucket', value: 'my-bucket' },
        { key: 's3.region', value: 'us-east-1' },
        { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(true);
    });

    it('returns configured: false when bucket is missing', async () => {
      setupDbResults([
        { key: 's3.region', value: 'us-east-1' },
        { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(false);
    });

    it('returns configured: false when region is empty string', async () => {
      setupDbResults([
        { key: 's3.bucket', value: 'my-bucket' },
        { key: 's3.region', value: '' },
        { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(false);
    });

    it('returns configured: false when accessKeyIdEnc is missing', async () => {
      setupDbResults([
        { key: 's3.bucket', value: 'my-bucket' },
        { key: 's3.region', value: 'us-east-1' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(false);
    });

    it('returns configured: false when secretAccessKeyEnc is empty', async () => {
      setupDbResults([
        { key: 's3.bucket', value: 'my-bucket' },
        { key: 's3.region', value: 'us-east-1' },
        { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
        { key: 's3.secretAccessKeyEnc', value: '' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(false);
    });

    it('returns configured: false when no s3 settings exist', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(false);
    });

    it('returns configured: false for an S3-compatible provider without an endpoint', async () => {
      setupDbResults([
        { key: 's3.provider', value: 's3-compatible' },
        { key: 's3.endpoint', value: '' },
        { key: 's3.bucket', value: 'my-bucket' },
        { key: 's3.region', value: 'us-east-1' },
        { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(false);
    });

    it('returns configured: true for an S3-compatible provider with an endpoint', async () => {
      setupDbResults([
        { key: 's3.provider', value: 's3-compatible' },
        { key: 's3.endpoint', value: 'https://storage.example.com' },
        { key: 's3.bucket', value: 'my-bucket' },
        { key: 's3.region', value: 'us-east-1' },
        { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(true);
    });

    it.each([
      ['without', '', false],
      ['with', 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com', true],
    ])(
      'returns configured for Cloudflare R2 only with an endpoint (%s)',
      async (_, endpoint, configured) => {
        setupDbResults([
          { key: 's3.provider', value: 'r2' },
          { key: 's3.endpoint', value: endpoint },
          { key: 's3.bucket', value: 'my-bucket' },
          { key: 's3.region', value: 'auto' },
          { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
          { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
        ]);
        const res = await app.inject({
          method: 'GET',
          url: '/settings/s3/status',
          headers: { authorization: `Bearer ${operatorToken}` },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().configured).toBe(configured);
      },
    );

    it('returns configured: true for an S3-compatible provider without a region (us-east-1)', async () => {
      setupDbResults([
        { key: 's3.provider', value: 's3-compatible' },
        { key: 's3.endpoint', value: 'https://storage.example.com' },
        { key: 's3.bucket', value: 'my-bucket' },
        { key: 's3.region', value: '' },
        { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(true);
    });

    it('ignores non-s3 settings in the result set', async () => {
      setupDbResults([
        { key: 'smtp.host', value: 'mail.example.com' },
        { key: 's3.bucket', value: 'my-bucket' },
        { key: 's3.region', value: 'us-east-1' },
        { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(true);
    });

    it('returns configured: false when bucket is empty string', async () => {
      setupDbResults([
        { key: 's3.bucket', value: '' },
        { key: 's3.region', value: 'us-east-1' },
        { key: 's3.accessKeyIdEnc', value: 'enc-key-id' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(false);
    });

    it('returns configured: false when accessKeyIdEnc is empty string', async () => {
      setupDbResults([
        { key: 's3.bucket', value: 'my-bucket' },
        { key: 's3.region', value: 'us-east-1' },
        { key: 's3.accessKeyIdEnc', value: '' },
        { key: 's3.secretAccessKeyEnc', value: 'enc-secret' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/s3/status',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().configured).toBe(false);
    });
  });

  // ----------------------------------------------------------------
  // PUT /v1/settings/s3 (authenticated, save S3 settings)
  // ----------------------------------------------------------------
  describe('PUT /v1/settings/s3', () => {
    const s3Body = {
      bucket: 'my-bucket',
      region: 'us-east-1',
      accessKeyId: 'AKIA123',
      secretAccessKey: 'secret123',
    };

    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/s3',
        payload: s3Body,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 500 when SETTINGS_ENCRYPTION_KEY is not set', async () => {
      const original = mockConfig.SETTINGS_ENCRYPTION_KEY;
      mockConfig.SETTINGS_ENCRYPTION_KEY = '';

      // Need 4 db results for the 4 upserts in Promise.all, but we return before that
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/s3',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: s3Body,
      });
      expect(res.statusCode).toBe(500);
      const body = res.json();
      expect(body.error).toBe('SETTINGS_ENCRYPTION_KEY not configured on server');
      expect(body.code).toBe('ENCRYPTION_KEY_MISSING');

      mockConfig.SETTINGS_ENCRYPTION_KEY = original;
    });

    it('returns 500 when SETTINGS_ENCRYPTION_KEY is empty string', async () => {
      const original = mockConfig.SETTINGS_ENCRYPTION_KEY;
      mockConfig.SETTINGS_ENCRYPTION_KEY = '';

      const res = await app.inject({
        method: 'PUT',
        url: '/settings/s3',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: s3Body,
      });
      expect(res.statusCode).toBe(500);
      expect(res.json().code).toBe('ENCRYPTION_KEY_MISSING');

      mockConfig.SETTINGS_ENCRYPTION_KEY = original;
    });

    it('saves S3 settings, encrypts credentials, clears cache', async () => {
      const original = mockConfig.SETTINGS_ENCRYPTION_KEY;
      mockConfig.SETTINGS_ENCRYPTION_KEY = 'test-encryption-key-32chars!!!!!';

      // 1 SELECT for the before-snapshot, 4 upserts (bucket, region,
      // accessKeyIdEnc, secretAccessKeyEnc), then 4 parallel audit inserts
      // via Promise.allSettled.
      setupDbResults([], [], [], [], [], [], [], [], []);

      const res = await app.inject({
        method: 'PUT',
        url: '/settings/s3',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: s3Body,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().success).toBe(true);

      const { encryptString } = libModule;
      expect(encryptString).toHaveBeenCalledWith('AKIA123', 'test-encryption-key-32chars!!!!!');
      expect(encryptString).toHaveBeenCalledWith('secret123', 'test-encryption-key-32chars!!!!!');
      expect(mockClearObjectStorageCache).toHaveBeenCalled();

      mockConfig.SETTINGS_ENCRYPTION_KEY = original;
    });

    it('rejects request with missing required fields', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/s3',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { bucket: 'my-bucket' },
      });
      expect(res.statusCode).toBe(400);
    });

    it('rejects request with empty bucket', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/s3',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { ...s3Body, bucket: '' },
      });
      expect(res.statusCode).toBe(400);
    });

    /** The settings the route upserted, by key (the audit rows are left out). */
    function upserted(): Record<string, unknown> {
      const written: Record<string, unknown> = {};
      for (const result of vi.mocked(db.insert).mock.results) {
        const chain = result.value as { values: ReturnType<typeof vi.fn> };
        for (const [row] of chain.values.mock.calls as Array<[Record<string, unknown>]>) {
          if (typeof row['key'] === 'string' && 'value' in row) written[row['key']] = row['value'];
        }
      }
      return written;
    }

    function putS3(payload: Record<string, unknown>) {
      // The transaction writes through db itself, so the inserts are visible.
      vi.mocked(db.transaction).mockImplementationOnce(
        async (fn: (tx: never) => Promise<unknown>) => fn(db as never),
      );
      return app.inject({
        method: 'PUT',
        url: '/settings/s3',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { ...s3Body, ...payload },
      });
    }

    const PROOF = { kind: 'password', password: 'current-password' };

    it('needs a region for AWS S3 (400 VALIDATION_ERROR, nothing written)', async () => {
      for (const region of [undefined, '', '   ']) {
        vi.mocked(db.insert).mockClear();
        const res = await putS3({ region });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR', field: 'region' });
        expect(upserted()).toEqual({});
      }
    });

    it('saves an S3-compatible provider without a region, stored empty (us-east-1 at use)', async () => {
      const res = await putS3({
        proof: PROOF,
        provider: 's3-compatible',
        endpoint: 'https://s3.wasabisys.com',
        region: '',
      });
      expect(res.statusCode).toBe(200);
      expect(upserted()).toMatchObject({ 's3.provider': 's3-compatible', 's3.region': '' });
    });

    it('stores a sent S3-compatible region trimmed', async () => {
      const res = await putS3({
        proof: PROOF,
        provider: 's3-compatible',
        endpoint: 'https://s3.eu-central-1.wasabisys.com',
        region: ' eu-central-1 ',
      });
      expect(res.statusCode).toBe(200);
      expect(upserted()['s3.region']).toBe('eu-central-1');
    });

    it('saves an S3-compatible endpoint with path-style addressing', async () => {
      const res = await putS3({
        proof: PROOF,
        provider: 's3-compatible',
        endpoint: 'https://s3.wasabisys.com/',
        forcePathStyle: true,
      });
      expect(res.statusCode).toBe(200);
      expect(upserted()).toMatchObject({
        's3.provider': 's3-compatible',
        's3.endpoint': 'https://s3.wasabisys.com',
        's3.forcePathStyle': true,
        's3.allowedPrivateHosts': [],
        's3.bucket': 'my-bucket',
      });
      expect(mockClearObjectStorageCache).toHaveBeenCalled();
    });

    it('saves a private endpoint whose host is on the allowlist', async () => {
      const res = await putS3({
        proof: PROOF,
        provider: 's3-compatible',
        endpoint: 'http://minio.internal:9000',
        allowedPrivateHosts: [' MinIO.internal '],
      });
      expect(res.statusCode).toBe(200);
      expect(upserted()).toMatchObject({
        's3.endpoint': 'http://minio.internal:9000',
        's3.forcePathStyle': false,
        's3.allowedPrivateHosts': ['minio.internal'],
      });
    });

    it.each([
      ['a private host', 'https://10.0.0.5:9000'],
      ['an internal name', 'https://minio.internal'],
      ['localhost', 'http://localhost:9000'],
      ['plain http on a public host', 'http://storage.example.com'],
      ['a path', 'https://storage.example.com/bucket'],
      ['credentials', 'https://user:pass@storage.example.com'],
      ['no endpoint', undefined],
    ])('refuses %s as the endpoint and writes nothing', async (_name, endpoint) => {
      const res = await putS3({ provider: 's3-compatible', endpoint });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('PRIVATE_URL');
      expect(db.insert).not.toHaveBeenCalled();
      expect(mockClearObjectStorageCache).not.toHaveBeenCalled();
    });

    it('refuses an invalid allowlist', async () => {
      const res = await putS3({
        provider: 's3-compatible',
        endpoint: 'http://minio.internal:9000',
        allowedPrivateHosts: ['http://minio.internal:9000'],
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR', field: 'allowedPrivateHosts' });
      expect(db.insert).not.toHaveBeenCalled();
    });

    describe('unroutable addresses (security review case 278)', () => {
      it.each(['169.254.169.254', 'fd00:ec2::254', 'fe80::1', '0.0.0.0'])(
        'refuses %s on the allowlist and writes nothing',
        async (host) => {
          const literal = host.includes(':') ? `[${host}]` : host;
          const res = await putS3({
            proof: PROOF,
            provider: 's3-compatible',
            endpoint: `http://${literal}`,
            allowedPrivateHosts: [host],
          });
          expect(res.statusCode).toBe(400);
          expect(res.json()).toMatchObject({
            code: 'VALIDATION_ERROR',
            field: 'allowedPrivateHosts',
          });
          expect(db.insert).not.toHaveBeenCalled();
          expect(mockClearObjectStorageCache).not.toHaveBeenCalled();
        },
      );

      it('refuses a cloud metadata endpoint that is not listed', async () => {
        const res = await putS3({
          proof: PROOF,
          provider: 's3-compatible',
          endpoint: 'http://169.254.169.254',
          allowedPrivateHosts: ['minio.internal'],
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().code).toBe('PRIVATE_URL');
        expect(db.insert).not.toHaveBeenCalled();
      });
    });

    describe('fresh proof for the provider and endpoint (security review case 280)', () => {
      beforeEach(() => {
        proofState.calls = 0;
        proofState.apiKey = false;
      });

      afterAll(() => {
        proofState.apiKey = false;
      });

      it('asks a session for the proof when it switches to S3-compatible, and writes nothing', async () => {
        const res = await putS3({
          provider: 's3-compatible',
          endpoint: 'https://s3.wasabisys.com',
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR', proofKinds: ['password'] });
        expect(proofState.calls).toBe(1);
        expect(db.insert).not.toHaveBeenCalled();
        expect(mockClearObjectStorageCache).not.toHaveBeenCalled();
      });

      it('asks for the proof when only the endpoint changes', async () => {
        setupDbResults([
          { key: 's3.provider', value: 's3-compatible' },
          { key: 's3.endpoint', value: 'https://s3.wasabisys.com' },
        ]);
        const res = await putS3({
          provider: 's3-compatible',
          endpoint: 'https://s3.eu-central-1.wasabisys.com',
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().proofKinds).toEqual(['password']);
        expect(db.insert).not.toHaveBeenCalled();
      });

      it('asks for the proof when switching back to AWS S3', async () => {
        setupDbResults([
          { key: 's3.provider', value: 's3-compatible' },
          { key: 's3.endpoint', value: 'https://s3.wasabisys.com' },
        ]);
        const res = await putS3({});
        expect(res.statusCode).toBe(400);
        expect(res.json().proofKinds).toEqual(['password']);
        expect(db.insert).not.toHaveBeenCalled();
      });

      it('saves without a proof when the provider and endpoint stay', async () => {
        setupDbResults([
          { key: 's3.provider', value: 's3-compatible' },
          { key: 's3.endpoint', value: 'https://s3.wasabisys.com' },
        ]);
        const res = await putS3({
          provider: 's3-compatible',
          endpoint: 'https://s3.wasabisys.com/',
          forcePathStyle: true,
          bucket: 'other-bucket',
        });
        expect(res.statusCode).toBe(200);
        expect(proofState.calls).toBe(0);
        expect(upserted()['s3.bucket']).toBe('other-bucket');
      });

      it('saves AWS S3 again without a proof', async () => {
        const res = await putS3({ region: 'eu-west-1' });
        expect(res.statusCode).toBe(200);
        expect(proofState.calls).toBe(0);
      });

      it('refuses an API key that changes the provider or endpoint, with no proof asked', async () => {
        proofState.apiKey = true;
        const res = await putS3({
          proof: PROOF,
          provider: 's3-compatible',
          endpoint: 'https://s3.wasabisys.com',
        });
        expect(res.statusCode).toBe(403);
        expect(res.json().code).toBe('SESSION_REQUIRED');
        expect(proofState.calls).toBe(0);
        expect(db.insert).not.toHaveBeenCalled();
        expect(mockClearObjectStorageCache).not.toHaveBeenCalled();
      });

      it('lets an API key save the bucket and keys while the provider and endpoint stay', async () => {
        proofState.apiKey = true;
        const res = await putS3({ bucket: 'rotated-bucket', accessKeyId: 'AKIA999' });
        expect(res.statusCode).toBe(200);
        expect(proofState.calls).toBe(0);
        expect(upserted()['s3.bucket']).toBe('rotated-bucket');
      });
    });

    it('refuses an unknown provider', async () => {
      const res = await putS3({ provider: 'ftp' });
      expect(res.statusCode).toBe(400);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('clears the endpoint settings for AWS S3', async () => {
      const res = await putS3({
        endpoint: 'https://storage.example.com',
        forcePathStyle: true,
        allowedPrivateHosts: ['minio.internal'],
      });
      expect(res.statusCode).toBe(200);
      expect(upserted()).toMatchObject({
        's3.provider': 's3',
        's3.endpoint': '',
        's3.forcePathStyle': false,
        's3.allowedPrivateHosts': [],
      });
    });

    describe('Cloudflare R2', () => {
      const R2_ENDPOINT = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com';

      it('saves the S3 API URL with region auto, no private hosts and path-style requests', async () => {
        const res = await putS3({
          proof: PROOF,
          provider: 'r2',
          region: undefined,
          endpoint: `${R2_ENDPOINT}/my-bucket`,
          forcePathStyle: true,
          allowedPrivateHosts: ['minio.internal'],
        });
        expect(res.statusCode).toBe(200);
        expect(upserted()).toMatchObject({
          's3.provider': 'r2',
          's3.endpoint': R2_ENDPOINT,
          's3.region': 'auto',
          's3.forcePathStyle': true,
          's3.allowedPrivateHosts': [],
          's3.bucket': 'my-bucket',
        });
        expect(mockClearObjectStorageCache).toHaveBeenCalled();
      });

      it('stores auto even when a region is sent', async () => {
        const res = await putS3({ proof: PROOF, provider: 'r2', endpoint: R2_ENDPOINT });
        expect(res.statusCode).toBe(200);
        expect(upserted()['s3.region']).toBe('auto');
      });

      it.each([
        undefined,
        'https://storage.example.com',
        'https://files.example.com',
        'https://my-bucket.0123456789abcdef0123456789abcdef.r2.dev',
        'http://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com',
        'https://10.0.0.5',
      ])('refuses the endpoint %s with VALIDATION_ERROR and writes nothing', async (endpoint) => {
        const res = await putS3({ proof: PROOF, provider: 'r2', endpoint });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR', field: 'endpoint' });
        expect(db.insert).not.toHaveBeenCalled();
      });

      it('stores path-style true for R2 even when it is sent false', async () => {
        const res = await putS3({
          proof: PROOF,
          provider: 'r2',
          endpoint: R2_ENDPOINT,
          forcePathStyle: false,
        });
        expect(res.statusCode).toBe(200);
        expect(upserted()['s3.forcePathStyle']).toBe(true);
      });

      it('refuses an S3 API URL that names another bucket with a bucket field error', async () => {
        const res = await putS3({
          proof: PROOF,
          provider: 'r2',
          bucket: 'my-bucket',
          endpoint: `${R2_ENDPOINT}/other-bucket`,
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR', field: 'bucket' });
        expect(db.insert).not.toHaveBeenCalled();
      });

      it('accepts an S3 API URL that names the bucket entered', async () => {
        const res = await putS3({
          proof: PROOF,
          provider: 'r2',
          bucket: 'my-bucket',
          endpoint: `${R2_ENDPOINT}/my-bucket/`,
        });
        expect(res.statusCode).toBe(200);
        expect(upserted()['s3.endpoint']).toBe(R2_ENDPOINT);
      });

      it('asks a session for the proof when it switches to R2', async () => {
        proofState.calls = 0;
        const res = await putS3({ provider: 'r2', endpoint: R2_ENDPOINT });
        expect(res.statusCode).toBe(400);
        expect(res.json().proofKinds).toEqual(['password']);
        expect(proofState.calls).toBe(1);
        expect(db.insert).not.toHaveBeenCalled();
      });
    });
  });

  describe('PUT /v1/settings/einvoice-endpoint', () => {
    const SCHEME = 'company.einvoiceEndpointScheme';
    const ID = 'company.einvoiceEndpointId';

    function putEndpoint(payload: Record<string, unknown>) {
      vi.mocked(db.transaction).mockImplementationOnce(
        async (fn: (tx: never) => Promise<unknown>) => fn(db as never),
      );
      return app.inject({
        method: 'PUT',
        url: '/settings/einvoice-endpoint',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload,
      });
    }

    it('writes the scheme and the ID in one transaction', async () => {
      setupDbResults([]);
      const res = await putEndpoint({ scheme: ' 0204 ', id: ' 991-12345-67 ' });
      expect(res.statusCode, res.body).toBe(200);
      expect(db.transaction).toHaveBeenCalledTimes(1);
      const rows = vi
        .mocked(db.insert)
        .mock.results.flatMap(
          (result) =>
            (result.value as { values: ReturnType<typeof vi.fn> }).values.mock.calls as Array<
              [Record<string, unknown>]
            >,
        )
        .map(([row]) => row);
      expect(rows).toContainEqual({ key: SCHEME, value: '0204' });
      expect(rows).toContainEqual({ key: ID, value: '991-12345-67' });
    });

    it.each([
      [{ scheme: '0204', id: '' }],
      [{ scheme: '', id: '991-12345-67' }],
      [{ scheme: '204', id: '991-12345-67' }],
    ])('refuses %j and writes nothing', async (payload) => {
      setupDbResults([]);
      const res = await putEndpoint(payload);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(db.insert).not.toHaveBeenCalled();
    });
  });

  describe('PUT /v1/settings/smtp (security review OO-1, case 709)', () => {
    const smtpBody = {
      host: 'smtp.example.com',
      port: 587,
      username: 'mailer',
      from: 'noreply@example.com',
    };
    const STORED = [
      { key: 'smtp.host', value: 'smtp.example.com' },
      { key: 'smtp.port', value: 587 },
      { key: 'smtp.username', value: 'mailer' },
      { key: 'smtp.passwordEnc', value: 'stored-cipher' },
      { key: 'smtp.from', value: 'noreply@example.com' },
    ];
    const PROOF = { kind: 'password', password: 'current-password' };

    beforeEach(() => {
      proofState.calls = 0;
      proofState.apiKey = false;
    });

    afterAll(() => {
      proofState.apiKey = false;
    });

    /** The settings the route wrote in its transaction, by key. */
    function smtpWritten(): Record<string, unknown> {
      const written: Record<string, unknown> = {};
      for (const result of vi.mocked(db.insert).mock.results) {
        const chain = result.value as { values: ReturnType<typeof vi.fn> };
        for (const [row] of chain.values.mock.calls as Array<[Record<string, unknown>]>) {
          if (typeof row['key'] === 'string' && 'value' in row) written[row['key']] = row['value'];
        }
      }
      return written;
    }

    function putSmtp(payload: Record<string, unknown>) {
      // The transaction writes through db itself, so the inserts are visible.
      vi.mocked(db.transaction).mockImplementationOnce(
        async (fn: (tx: never) => Promise<unknown>) => fn(db as never),
      );
      return app.inject({
        method: 'PUT',
        url: '/settings/smtp',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { ...smtpBody, ...payload },
      });
    }

    it('saves the user name and sender without a proof while the host and port stay', async () => {
      setupDbResults(STORED);
      const res = await putSmtp({ username: 'other', from: 'mail@example.com' });
      expect(res.statusCode).toBe(200);
      expect(proofState.calls).toBe(0);
      const written = smtpWritten();
      expect(written['smtp.username']).toBe('other');
      expect(written['smtp.from']).toBe('mail@example.com');
      // A password left out keeps the stored one.
      expect('smtp.passwordEnc' in written).toBe(false);
    });

    it('asks a session for the proof when the host changes, and writes nothing', async () => {
      setupDbResults(STORED);
      const res = await putSmtp({ host: 'smtp.attacker.example' });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR', proofKinds: ['password'] });
      expect(proofState.calls).toBe(1);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('asks for the proof when only the port changes', async () => {
      setupDbResults(STORED);
      const res = await putSmtp({ port: 25 });
      expect(res.statusCode).toBe(400);
      expect(res.json().proofKinds).toEqual(['password']);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('reads a missing port row as 587', async () => {
      setupDbResults(STORED.filter((r) => r.key !== 'smtp.port'));
      const res = await putSmtp({});
      expect(res.statusCode).toBe(200);
      expect(proofState.calls).toBe(0);
    });

    it('refuses an API key that changes the host, with no proof asked', async () => {
      proofState.apiKey = true;
      setupDbResults(STORED);
      const res = await putSmtp({ proof: PROOF, host: 'smtp.attacker.example' });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SESSION_REQUIRED');
      expect(proofState.calls).toBe(0);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('lets an API key save the sender while the host and port stay', async () => {
      proofState.apiKey = true;
      setupDbResults(STORED);
      const res = await putSmtp({ from: 'billing@example.com' });
      expect(res.statusCode).toBe(200);
      expect(smtpWritten()['smtp.from']).toBe('billing@example.com');
    });

    it('clears the stored password when the host changes with a proof and no password', async () => {
      setupDbResults(STORED);
      const res = await putSmtp({ proof: PROOF, host: 'smtp.new.example' });
      expect(res.statusCode).toBe(200);
      expect(smtpWritten()).toMatchObject({
        'smtp.host': 'smtp.new.example',
        'smtp.passwordEnc': '',
      });
    });

    it('stores the new password sent with a host change', async () => {
      setupDbResults(STORED);
      const res = await putSmtp({ proof: PROOF, host: 'smtp.new.example', password: 'pw2' });
      expect(res.statusCode).toBe(200);
      expect(smtpWritten()['smtp.passwordEnc']).toBe('encrypted-value');
    });

    describe('with a part of the settings', () => {
      const putPart = (payload: Record<string, unknown>) => {
        setupDbResults(STORED);
        vi.mocked(db.transaction).mockImplementationOnce(
          async (fn: (tx: never) => Promise<unknown>) => fn(db as never),
        );
        return app.inject({
          method: 'PUT',
          url: '/settings/smtp',
          headers: { authorization: `Bearer ${operatorToken}` },
          payload,
        });
      };

      it('takes the proof for a new host alone and clears the stored password', async () => {
        const refused = await putPart({ host: 'smtp.new.example' });
        expect(refused.statusCode).toBe(400);
        expect(refused.json().proofKinds).toEqual(['password']);
        expect(db.insert).not.toHaveBeenCalled();
        const res = await putPart({ host: 'smtp.new.example', proof: PROOF });
        expect(res.statusCode).toBe(200);
        expect(smtpWritten()).toEqual({
          'smtp.host': 'smtp.new.example',
          'smtp.passwordEnc': '',
        });
      });

      it('refuses an API key that sends only a port', async () => {
        proofState.apiKey = true;
        const res = await putPart({ port: 25 });
        expect(res.statusCode).toBe(403);
        expect(res.json().code).toBe('SESSION_REQUIRED');
        expect(db.insert).not.toHaveBeenCalled();
      });

      it('refuses a password without the server it is for', async () => {
        for (const payload of [
          { password: 'pw2' },
          { password: 'pw2', host: 'smtp.example.com' },
          { password: 'pw2', port: 587 },
        ]) {
          const res = await putPart(payload);
          expect(res.statusCode).toBe(400);
          expect(res.json().details).toHaveProperty('password');
        }
        expect(db.insert).not.toHaveBeenCalled();
      });
    });

    it('refuses a host with a scheme', async () => {
      setupDbResults(STORED);
      const res = await putSmtp({ host: 'smtp://smtp.example.com' });
      expect(res.statusCode).toBe(400);
      expect(db.insert).not.toHaveBeenCalled();
    });
  });

  describe('mail server settings through the generic routes', () => {
    it.each([
      ['PUT', 'smtp.host', 'smtp.attacker.example'],
      ['PUT', 'smtp.port', 25],
      ['PATCH', 'smtp.host', 'smtp.attacker.example'],
      ['PUT', 'smtp.passwordEnc', 'pw'],
      ['PUT', 'smtp.username', 'u'],
      ['PUT', 'smtp.from', 'a@example.com'],
    ] as const)('%s %s is refused', async (method, key, value) => {
      setupDbResults([{ key, value: '' }], [{ key, value }]);
      const res = await app.inject({
        method,
        url: `/settings/${key}`,
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'Mail server settings are written through /v1/settings/smtp',
        code: 'VALIDATION_ERROR',
      });
      expect(db.insert).not.toHaveBeenCalled();
      expect(db.update).not.toHaveBeenCalled();
    });

    it('refuses a generic DELETE and GET of smtp.host', async () => {
      setupDbResults([{ key: 'smtp.host', value: 'smtp.example.com' }]);
      const del = await app.inject({
        method: 'DELETE',
        url: '/settings/smtp.host',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(del.statusCode).toBe(400);
      expect(db.delete).not.toHaveBeenCalled();
      const get = await app.inject({
        method: 'GET',
        url: '/settings/smtp.host',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(get.statusCode).toBe(404);
    });
  });

  describe('storage settings through the generic routes', () => {
    it.each([
      ['PATCH', 's3.endpoint', 'http://10.0.0.5:9000'],
      ['PUT', 's3.endpoint', 'https://storage.example.com'],
      ['PUT', 's3.allowedPrivateHosts', ['10.0.0.5']],
      ['PUT', 's3.provider', 's3-compatible'],
      ['PATCH', 's3.forcePathStyle', true],
      ['PUT', 's3.bucket', 'other-bucket'],
      ['PATCH', 's3.accessKeyIdEnc', 'AKIA'],
    ] as const)('%s %s is refused', async (method, key, value) => {
      setupDbResults([{ key, value: '' }], [{ key, value }]);
      const res = await app.inject({
        method,
        url: `/settings/${key}`,
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'Storage settings are read and written through /v1/settings/s3',
        code: 'VALIDATION_ERROR',
      });
      expect(db.insert).not.toHaveBeenCalled();
      expect(db.update).not.toHaveBeenCalled();
    });

    it.each(['s3.provider', 's3.endpoint', 's3.bucket'])(
      'refuses a generic DELETE of %s',
      async (key) => {
        const res = await app.inject({
          method: 'DELETE',
          url: `/settings/${key}`,
          headers: { authorization: `Bearer ${operatorToken}` },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
        expect(db.delete).not.toHaveBeenCalled();
      },
    );
  });

  // ----------------------------------------------------------------
  // POST /v1/settings/s3/test (authenticated, test S3 connection)
  // ----------------------------------------------------------------
  describe('webhook signing secret', () => {
    const url = '/settings/notifications/webhook-signing-secret';

    it('refuses to generate a secret without SETTINGS_ENCRYPTION_KEY and stores nothing', async () => {
      const { db } = await import('@evtivity/database');
      const original = mockConfig.SETTINGS_ENCRYPTION_KEY;
      mockConfig.SETTINGS_ENCRYPTION_KEY = '';
      try {
        const res = await app.inject({
          method: 'POST',
          url,
          headers: { authorization: `Bearer ${operatorToken}` },
        });
        expect(res.statusCode).toBe(500);
        expect(res.json()).toMatchObject({ code: 'ENCRYPTION_KEY_MISSING' });
        expect(res.body).not.toContain('whsec_');
        expect(vi.mocked(db.insert)).not.toHaveBeenCalled();
      } finally {
        mockConfig.SETTINGS_ENCRYPTION_KEY = original;
      }
    });

    it('reports configured only when the stored value decrypts under the current key', async () => {
      const actual = await vi.importActual<typeof import('@evtivity/lib')>('@evtivity/lib');
      const good = actual.encryptString('whsec_abc', mockConfig.SETTINGS_ENCRYPTION_KEY);
      const otherKey = actual.encryptString('whsec_abc', 'another-key-of-thirty-two-chars!!');
      const status = async (rows: unknown[]): Promise<unknown> => {
        setupDbResults(rows);
        const res = await app.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${operatorToken}` },
        });
        expect(res.statusCode).toBe(200);
        return res.json();
      };
      expect(await status([{ value: good }])).toEqual({ configured: true });
      expect(await status([{ value: otherKey }])).toEqual({ configured: false });
      expect(await status([{ value: 'not-a-ciphertext' }])).toEqual({ configured: false });
      expect(await status([{ value: '' }])).toEqual({ configured: false });
      expect(await status([])).toEqual({ configured: false });
    });
  });

  describe('POST /v1/settings/s3/test', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({ method: 'POST', url: '/settings/s3/test' });
      expect(res.statusCode).toBe(401);
    });

    it('returns 400 when S3 is not configured', async () => {
      mockGetObjectStorage.mockResolvedValueOnce(null);

      const res = await app.inject({
        method: 'POST',
        url: '/settings/s3/test',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(400);
      const body = res.json();
      expect(body.error).toBe('S3 not configured');
      expect(body.code).toBe('STORAGE_NOT_CONFIGURED');
    });

    it('returns success when S3 connection works', async () => {
      const mockTestConnection = vi.fn().mockResolvedValueOnce(undefined);
      mockGetObjectStorage.mockResolvedValueOnce({
        bucket: 'test-bucket',
        testConnection: mockTestConnection,
      });

      const res = await app.inject({
        method: 'POST',
        url: '/settings/s3/test',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().success).toBe(true);
    });

    it('returns 400 with error message when S3 connection fails (Error instance)', async () => {
      const mockTestConnection = vi.fn().mockRejectedValueOnce(new Error('Access Denied'));
      mockGetObjectStorage.mockResolvedValueOnce({
        bucket: 'test-bucket',
        testConnection: mockTestConnection,
      });

      const res = await app.inject({
        method: 'POST',
        url: '/settings/s3/test',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(400);
      // The provider message can name internal hosts: it stays in the log (case 279).
      expect(res.json()).toEqual({
        error: 'Storage connection failed',
        code: 'STORAGE_CONNECTION_FAILED',
      });
    });

    it('never returns the provider error, which can name internal addresses', async () => {
      const mockTestConnection = vi
        .fn()
        .mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5:9000 minio.internal'));
      mockGetObjectStorage.mockResolvedValueOnce({
        bucket: 'test-bucket',
        testConnection: mockTestConnection,
      });

      const res = await app.inject({
        method: 'POST',
        url: '/settings/s3/test',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).not.toContain('10.0.0.5');
      expect(res.body).not.toContain('minio.internal');
    });

    it('returns the constant message when S3 throws non-Error', async () => {
      const mockTestConnection = vi.fn().mockRejectedValueOnce('string-error');
      mockGetObjectStorage.mockResolvedValueOnce({
        bucket: 'test-bucket',
        testConnection: mockTestConnection,
      });

      const res = await app.inject({
        method: 'POST',
        url: '/settings/s3/test',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'Storage connection failed',
        code: 'STORAGE_CONNECTION_FAILED',
      });
    });
  });
});
