// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, afterEach, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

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

vi.mock('@evtivity/database', () => ({
  // OCPI tariff push after a pricing setting change: roaming off in these tests.
  isRoamingEnabled: vi.fn().mockResolvedValue(false),
  clearCompanyPortalUrlCache: vi.fn(),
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
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  getCompanyPriceDisplay: vi.fn(() => Promise.resolve('gross')),
  getCompanyTaxBasis: vi.fn(() => Promise.resolve('gross')),
  getSystemTimezone: vi.fn(() => Promise.resolve('Europe/Berlin')),
  clearSystemSettingsCache: vi.fn(),
  clearMobileAppConfigCache: vi.fn(),
  clearStationMessageSettingsCache: vi.fn(),
  clearWebhookSettingsCache: vi.fn(),
  clearRoamingCache: vi.fn(),
  clearSupportCache: vi.fn(),
  clearFleetCache: vi.fn(),
  clearFleetChargingSettingCache: vi.fn(),
  clearVdv463SettingCache: vi.fn(),
  WEBHOOK_ALLOWED_PRIVATE_HOSTS_KEY: 'notifications.webhookAllowedPrivateHosts',
  GUEST_STARTS_PER_IP_PER_HOUR_KEY: 'guest.startsPerIpPerHour',
  GUEST_DECLINES_PER_IP_PER_HOUR_KEY: 'guest.declinesPerIpPerHour',
  MAX_GUEST_VELOCITY_LIMIT: 10_000,
  parseGuestVelocityLimit: (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000
      ? value
      : null,
  clearGuestVelocityCache: vi.fn(),
  clearGuestChargingCache: vi.fn(),
  PREPAID_LOW_CREDIT_THRESHOLD_KEY: 'prepaid.lowCreditThresholdCents',
  MAX_PREPAID_LOW_CREDIT_THRESHOLD_CENTS: 100_000_000,
  parsePrepaidLowCreditThresholdCents: (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100_000_000
      ? value
      : null,
  clearPrepaidSettingsCache: vi.fn(),
  INVOICE_PAYMENT_TERMS_DAYS_KEY: 'invoice.paymentTermsDays',
  MAX_INVOICE_PAYMENT_TERMS_DAYS: 365,
  parseInvoicePaymentTermsDays: (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 365
      ? value
      : null,
  FLEET_INVOICE_RUN_DAY_KEY: 'fleet.invoiceRunDay',
  MAX_FLEET_INVOICE_RUN_DAY: 28,
  parseFleetInvoiceRunDay: (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 28
      ? value
      : null,
  clearInvoiceSettingsCache: vi.fn(),
  FLEET_CREDIT_RESERVATION_KEY: 'fleet.creditReservationCents',
  MAX_FLEET_CREDIT_RESERVATION_CENTS: 100_000_000,
  parseFleetCreditReservationCents: (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100_000_000
      ? value
      : null,
  clearFleetCreditSettingsCache: vi.fn(),
  invalidateReservationSettingsCache: vi.fn(),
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
  ilike: vi.fn(),
  like: vi.fn(),
  sql: vi.fn(),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  inArray: vi.fn(),
  gte: vi.fn(),
  lte: vi.fn(),
  between: vi.fn(),
}));

// The S3 route's fresh proof has its own tests (settings-routes-full, session-proof).
vi.mock('../lib/mfa-factor-proof.js', async () => {
  const { z } = await import('zod');
  return { factorProof: z.object({ kind: z.string() }).loose() };
});
const sessionProof = vi.hoisted(() => ({ apiKey: false, proofOk: true, calls: 0 }));
vi.mock('../lib/session-proof.js', () => ({
  sessionProofErrorFields: {},
  SESSION_PROOF_ERROR_CODES: ['VALIDATION_ERROR', 'INVALID_PASSWORD'],
  isApiKeyRequest: () => sessionProof.apiKey,
  requireSessionProof: async (
    _request: unknown,
    reply: { status: (n: number) => { send: (body: unknown) => Promise<void> } },
  ) => {
    sessionProof.calls++;
    if (sessionProof.proofOk) return true;
    await reply.status(400).send({ error: 'proof', code: 'VALIDATION_ERROR' });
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

vi.mock('@evtivity/services/station-message.service', () => ({
  requestStationMessageRepush: vi.fn().mockResolvedValue(undefined),
}));

const mockRescheduleReportSchedules = vi.hoisted(() => vi.fn().mockResolvedValue(0));
vi.mock('@evtivity/services/report.service', () => ({
  rescheduleReportSchedules: mockRescheduleReportSchedules,
}));

// The provider-switch guard has its own tests (settings-routes-full, provider-switch).
vi.mock('../lib/provider-switch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/provider-switch.js')>()),
  assertPaymentProviderWritable: vi.fn(),
}));

import { registerAuth } from '../plugins/auth.js';
import { settingsRoutes } from '../routes/settings.js';
import { clearPaymentCaches } from '../lib/payments.js';
import { requestStationMessageRepush } from '@evtivity/services/station-message.service';
import {
  db,
  clearSystemSettingsCache,
  clearMobileAppConfigCache,
  clearStationMessageSettingsCache,
  invalidateReservationSettingsCache,
  clearPrepaidSettingsCache,
  clearGuestVelocityCache,
  clearInvoiceSettingsCache,
  clearFleetCreditSettingsCache,
} from '@evtivity/database';

const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  settingsRoutes(app);
  await app.ready();
  return app;
}

describe('Settings routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
  });

  // --- Auth requirements ---

  it('GET /v1/settings returns 401 without auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/settings' });
    expect(response.statusCode).toBe(401);
  });

  it('GET /v1/settings/:key returns 401 without auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/settings/twilio.fromNumber' });
    expect(response.statusCode).toBe(401);
  });

  it('PATCH /v1/settings/:key returns 401 without auth', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/settings/twilio.fromNumber',
      payload: { value: 'localhost' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('DELETE /v1/settings/:key returns 401 without auth', async () => {
    const response = await app.inject({ method: 'DELETE', url: '/settings/twilio.fromNumber' });
    expect(response.statusCode).toBe(401);
  });

  // --- Happy paths ---

  it('GET /v1/portal/branding returns branding data without auth', async () => {
    setupDbResults([
      { key: 'company.name', value: 'TestCo' },
      { key: 'company.logo', value: 'logo.png' },
    ]);
    const response = await app.inject({ method: 'GET', url: '/portal/branding' });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('name', 'TestCo');
    expect(body).toHaveProperty('logo', 'logo.png');
  });

  it('GET /v1/portal/branding never returns the invoice seller, bank, tax or e-invoice settings', async () => {
    const privateKeys = [
      'company.iban',
      'company.bic',
      'company.bankAccountHolder',
      'company.bankName',
      'company.vatId',
      'company.vatIdLabel',
      'company.taxNumber',
      'company.taxNumberLabel',
      'company.registrationNumber',
      'company.invoiceEmail',
      'company.invoicePhone',
      'company.einvoiceEndpointScheme',
      'company.einvoiceEndpointId',
      'company.weekStart',
      'company.someFutureKey',
    ];
    setupDbResults([
      { key: 'company.name', value: 'TestCo' },
      { key: 'company.supportPhone', value: '+49 30 1234' },
      ...privateKeys.map((key) => ({ key, value: 'secret-value' })),
    ]);
    const response = await app.inject({ method: 'GET', url: '/portal/branding' });
    expect(response.statusCode).toBe(200);
    const body = response.json<Record<string, string>>();
    expect(body).toMatchObject({ name: 'TestCo', supportPhone: '+49 30 1234' });
    for (const key of privateKeys) {
      expect(body, key).not.toHaveProperty(key.replace(/^company\./, ''));
    }
    expect(JSON.stringify(body)).not.toContain('secret-value');
  });

  it('GET /v1/portal/branding falls back to PORTAL_URL when company.portalUrl is empty', async () => {
    const { config } = await import('../lib/config.js');
    for (const rows of [
      [{ key: 'company.name', value: 'TestCo' }],
      [
        { key: 'company.name', value: 'TestCo' },
        { key: 'company.portalUrl', value: '' },
      ],
    ]) {
      setupDbResults(rows);
      const response = await app.inject({ method: 'GET', url: '/portal/branding' });
      expect(response.statusCode).toBe(200);
      expect(response.json().portalUrl).toBe(config.PORTAL_URL);
    }
  });

  it('GET /v1/portal/branding returns the resolved portal URL', async () => {
    const { portalUrl } = await import('../lib/portal-url.js');
    vi.mocked(portalUrl).mockResolvedValueOnce('https://charge.example.com');
    setupDbResults([{ key: 'company.portalUrl', value: 'https://charge.example.com' }]);
    const response = await app.inject({ method: 'GET', url: '/portal/branding' });
    expect(response.json().portalUrl).toBe('https://charge.example.com');
  });

  it('GET /v1/portal/branding returns the normalized company currency', async () => {
    setupDbResults([
      { key: 'company.name', value: 'TestCo' },
      { key: 'company.currency', value: 'eur' },
    ]);
    const response = await app.inject({ method: 'GET', url: '/portal/branding' });
    expect(response.statusCode).toBe(200);
    expect(response.json().currency).toBe('EUR');
  });

  it('GET /v1/settings returns all settings as key-value map', async () => {
    setupDbResults([
      { key: 'smtp.host', value: 'mail.example.com' },
      { key: 'smtp.port', value: '587' },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: '/settings',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body['smtp.host']).toBe('mail.example.com');
    expect(body['smtp.port']).toBe('587');
  });

  it('GET /v1/settings/:key returns a single setting', async () => {
    setupDbResults([{ key: 'twilio.fromNumber', value: 'mail.example.com' }]);
    const response = await app.inject({
      method: 'GET',
      url: '/settings/twilio.fromNumber',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.key).toBe('twilio.fromNumber');
    expect(body.value).toBe('mail.example.com');
  });

  // Security case 759: no settings GET returns a stored secret, whatever the
  // caller's permissions (this token holds every one).
  it('GET /v1/settings returns a stored secret as null with a Configured flag', async () => {
    setupDbResults([
      { key: 'smtp.host', value: 'mail.example.com' },
      { key: 'twilio.authTokenEnc', value: 'ciphertext-token' },
      { key: 'ftp.passwordEnc', value: '' },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: '/settings',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as Record<string, unknown>;
    expect(body['smtp.host']).toBe('mail.example.com');
    expect(body['twilio.authTokenEnc']).toBeNull();
    expect(body['twilio.authTokenConfigured']).toBe(true);
    expect(body['ftp.passwordEnc']).toBeNull();
    expect(body['ftp.passwordConfigured']).toBe(false);
    expect(response.body).not.toContain('ciphertext-token');
  });

  it('GET /v1/settings/:key returns a stored secret as null with configured', async () => {
    setupDbResults([{ key: 'twilio.authTokenEnc', value: 'ciphertext-token' }]);
    const response = await app.inject({
      method: 'GET',
      url: '/settings/twilio.authTokenEnc',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      key: 'twilio.authTokenEnc',
      value: null,
      configured: true,
    });
  });

  it('PUT /v1/settings/:key answers a secret write with configured, never the value', async () => {
    setupDbResults([], [{ key: 'twilio.authTokenEnc', value: 'ciphertext-token' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/twilio.authTokenEnc',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'plain-token' },
    });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      key: 'twilio.authTokenEnc',
      value: null,
      configured: true,
    });
    expect(response.body).not.toContain('plain-token');
  });

  it('GET /v1/settings/:key returns 404 when not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'GET',
      url: '/settings/nonexistent',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('SETTING_NOT_FOUND');
  });

  it('PATCH /v1/settings/:key updates a setting', async () => {
    // 1: before SELECT, 2: UPDATE returning
    setupDbResults(
      [{ key: 'twilio.fromNumber', value: 'oldhost' }],
      [{ key: 'twilio.fromNumber', value: '"newhost"' }],
    );
    const response = await app.inject({
      method: 'PATCH',
      url: '/settings/twilio.fromNumber',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'newhost' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.key).toBe('twilio.fromNumber');
  });

  it('PATCH /v1/settings/:key returns 404 when setting does not exist', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'PATCH',
      url: '/settings/nonexistent',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'something' },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('SETTING_NOT_FOUND');
  });

  it('PUT /v1/settings/:key upserts a setting', async () => {
    // 1: before SELECT, 2: INSERT...returning
    setupDbResults([], [{ key: 'new.setting', value: '"hello"' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/new.setting',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'hello' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.key).toBe('new.setting');
  });

  it('PUT /v1/settings/company.currency rejects an unsupported currency', async () => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.currency',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'XYZ' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('PATCH /v1/settings/company.currency rejects a currency without two decimals', async () => {
    vi.mocked(db.update).mockClear();
    const response = await app.inject({
      method: 'PATCH',
      url: '/settings/company.currency',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'JPY' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(db.update).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/company.currency rejects a non-string value', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.currency',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 978 },
    });
    expect(response.statusCode).toBe(400);
  });

  it('PUT /v1/settings/company.currency stores the uppercase code and clears the cache', async () => {
    vi.mocked(db.insert).mockClear();
    vi.mocked(clearSystemSettingsCache).mockClear();
    setupDbResults([], [{ key: 'company.currency', value: 'EUR' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.currency',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: ' eur ' },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({ key: 'company.currency', value: 'EUR' });
    expect(clearSystemSettingsCache).toHaveBeenCalled();
  });

  it('PATCH /v1/settings/company.currency stores the uppercase code', async () => {
    vi.mocked(db.update).mockClear();
    setupDbResults([], [{ key: 'company.currency', value: 'GBP' }]);
    const response = await app.inject({
      method: 'PATCH',
      url: '/settings/company.currency',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'gbp' },
    });
    expect(response.statusCode).toBe(200);
    const updateChain = vi.mocked(db.update).mock.results.at(-1)?.value as {
      set: ReturnType<typeof vi.fn>;
    };
    expect(updateChain.set).toHaveBeenCalledWith(expect.objectContaining({ value: 'GBP' }));
  });

  // One rule per value for every writer (cases 881, 882 and 885).
  it.each([
    ['guest.startsPerIpPerHour', ''],
    ['guest.startsPerIpPerHour', -1],
    ['marketing.gtagPortal', 'not an id'],
    // Google Ads and Tag Manager read the web address of the page.
    ['marketing.gtagPortal', 'AW-1234567890'],
    ['marketing.gtagCsms', 'GTM-ABC1234'],
    ['sentry.dsn', 'hello'],
    ['company.contactEmail', 'wrong address'],
    ['ocpp.registrationPolicy', 'everyone'],
    // A switch took any text, and its readers then disagreed about on and off.
    ['guest.enabled', 'yes'],
    ['roaming.enabled', 'wrong value'],
    ['company.logo', `data:image/png;base64,${Buffer.from('<html></html>').toString('base64')}`],
  ])('PUT /v1/settings/%s refuses %j and stores nothing', async (key, value) => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(400);
    expect(vi.mocked(db.insert)).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/company.priceDisplay rejects a value other than gross or net', async () => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.priceDisplay',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'brutto' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toContain('company.priceDisplay');
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/email.wrapperTemplate refuses a raw variable other than content', async () => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/email.wrapperTemplate',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: '<h1>{{{companyName}}}</h1>{{{content}}}' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toContain('email.wrapperTemplate');
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([
    ['PUT', '<h1>{{companyName}}</h1>'],
    ['PATCH', '{{#if companyName}}{{{content}}}{{/if}}'],
  ] as const)(
    '%s /v1/settings/email.wrapperTemplate refuses a layout that lacks the text of the email: %s',
    async (method, value) => {
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method,
        url: '/settings/email.wrapperTemplate',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('EMAIL_LAYOUT_CONTENT_MISSING');
      expect(db.insert).not.toHaveBeenCalled();
    },
  );

  it('PUT /v1/settings/email.wrapperTemplate stores a layout with {{{content}}}', async () => {
    vi.mocked(db.insert).mockClear();
    const layout = '<h1>{{companyName}}</h1>{{{content}}}';
    setupDbResults([], [{ key: 'email.wrapperTemplate', value: layout }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/email.wrapperTemplate',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: layout },
    });
    expect(response.statusCode).toBe(200);
  });

  it('PUT /v1/settings/company.priceDisplay stores gross and clears the cache', async () => {
    vi.mocked(db.insert).mockClear();
    vi.mocked(clearSystemSettingsCache).mockClear();
    setupDbResults([], [{ key: 'company.priceDisplay', value: 'gross' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.priceDisplay',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'gross' },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({
      key: 'company.priceDisplay',
      value: 'gross',
    });
    expect(clearSystemSettingsCache).toHaveBeenCalled();
  });

  it('PUT /v1/settings/stationMessage.language rejects an unsupported language', async () => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/stationMessage.language',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'fr' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toContain('stationMessage.language');
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/stationMessage.language stores the language and clears the cache', async () => {
    vi.mocked(db.insert).mockClear();
    vi.mocked(clearStationMessageSettingsCache).mockClear();
    vi.mocked(clearSystemSettingsCache).mockClear();
    setupDbResults([], [{ key: 'stationMessage.language', value: 'zh-TW' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/stationMessage.language',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'zh-TW' },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({
      key: 'stationMessage.language',
      value: 'zh-TW',
    });
    expect(clearStationMessageSettingsCache).toHaveBeenCalled();
    expect(clearSystemSettingsCache).not.toHaveBeenCalled();
  });

  it.each([-1, 2.5, '30', 10_001])(
    'PUT /v1/settings/guest.startsPerIpPerHour rejects %s',
    async (value) => {
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/guest.startsPerIpPerHour',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(response.json().error).toContain('guest.startsPerIpPerHour');
      expect(db.insert).not.toHaveBeenCalled();
    },
  );

  it('PUT /v1/settings/guest.declinesPerIpPerHour stores 0 (no limit) and clears the cache', async () => {
    vi.mocked(clearGuestVelocityCache).mockClear();
    setupDbResults([], [{ key: 'guest.declinesPerIpPerHour', value: 0 }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/guest.declinesPerIpPerHour',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 0 },
    });
    expect(response.statusCode).toBe(200);
    expect(clearGuestVelocityCache).toHaveBeenCalled();
  });

  it.each([-1, 2.5, '500', 100_000_001])(
    'PUT /v1/settings/prepaid.lowCreditThresholdCents rejects %s',
    async (value) => {
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/prepaid.lowCreditThresholdCents',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(response.json().error).toContain('prepaid.lowCreditThresholdCents');
      expect(db.insert).not.toHaveBeenCalled();
    },
  );

  it('PUT /v1/settings/prepaid.lowCreditThresholdCents stores the threshold and clears the cache', async () => {
    vi.mocked(db.insert).mockClear();
    vi.mocked(clearPrepaidSettingsCache).mockClear();
    setupDbResults([], [{ key: 'prepaid.lowCreditThresholdCents', value: 1000 }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/prepaid.lowCreditThresholdCents',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 1000 },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({
      key: 'prepaid.lowCreditThresholdCents',
      value: 1000,
    });
    expect(clearPrepaidSettingsCache).toHaveBeenCalled();
  });

  it.each([-1, 1.5, '30', 366, null])(
    'PUT /v1/settings/invoice.paymentTermsDays rejects %s',
    async (value) => {
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/invoice.paymentTermsDays',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(response.json().error).toContain('invoice.paymentTermsDays');
      expect(db.insert).not.toHaveBeenCalled();
    },
  );

  it.each([0, 14, 365])(
    'PUT /v1/settings/invoice.paymentTermsDays stores %s days and clears the cache',
    async (value) => {
      vi.mocked(db.insert).mockClear();
      vi.mocked(clearInvoiceSettingsCache).mockClear();
      setupDbResults([], [{ key: 'invoice.paymentTermsDays', value }]);
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/invoice.paymentTermsDays',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(200);
      const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith({ key: 'invoice.paymentTermsDays', value });
      expect(clearInvoiceSettingsCache).toHaveBeenCalled();
    },
  );

  it('PUT /v1/settings/pdf.logo stores an SVG sanitized as a base64 data URI', async () => {
    vi.mocked(db.insert).mockClear();
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="4" height="2" fill="url(https://x.test/p)"/><circle r="1"/></svg>';
    const stored = `data:image/svg+xml;base64,${Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="2"/><circle r="1"/></svg>',
    ).toString('base64')}`;
    setupDbResults([], [{ key: 'pdf.logo', value: stored }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/pdf.logo',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: `data:image/svg+xml,${encodeURIComponent(svg)}` },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({ key: 'pdf.logo', value: stored });
  });

  it.each([
    ['an empty string (the default logo)', '', ''],
    [
      'a PNG',
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    ],
  ])('PUT /v1/settings/pdf.logo stores %s', async (_label, value, stored) => {
    vi.mocked(db.insert).mockClear();
    setupDbResults([], [{ key: 'pdf.logo', value: stored }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/pdf.logo',
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({ key: 'pdf.logo', value: stored });
  });

  it.each([
    ['a GIF', `data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}`],
    ['a JPEG', `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff]).toString('base64')}`],
    ['a URL', 'https://example.com/logo.png'],
    ['an HTML page', `data:image/svg+xml,${encodeURIComponent('<html><body/></html>')}`],
    [
      'an SVG with an entity declaration',
      `data:image/svg+xml,${encodeURIComponent('<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg"/>')}`,
    ],
    [
      'a PNG over 512 KB',
      `data:image/png;base64,${Buffer.alloc(512 * 1024 + 1).toString('base64')}`,
    ],
    ['a number', 5],
  ])('PUT /v1/settings/pdf.logo rejects %s', async (_label, value) => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/pdf.logo',
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toContain('pdf.logo');
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/pdf.footer stores the normalized footer', async () => {
    vi.mocked(db.insert).mockClear();
    setupDbResults([], [{ key: 'pdf.footer', value: 'Acme GmbH\nMain St 1' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/pdf.footer',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: '\r\nAcme GmbH  \r\nMain St 1\n\n' },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({
      key: 'pdf.footer',
      value: 'Acme GmbH\nMain St 1',
    });
  });

  it.each([
    ['over 500 characters', 'x'.repeat(501)],
    ['over 5 lines', 'a\nb\nc\nd\ne\nf'],
    ['a non-string', 42],
  ])('PUT /v1/settings/pdf.footer rejects %s', async (_label, value) => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/pdf.footer',
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain('pdf.footer');
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([
    ['company.vatId', ' de 123 456 789 ', 'DE123456789'],
    ['company.taxNumber', '  12/345/67890 ', '12/345/67890'],
    ['company.taxNumberLabel', '  EIN ', 'EIN'],
    ['company.vatIdLabel', ' USt-IdNr. ', 'USt-IdNr.'],
    ['company.vatIdLabel', '', ''],
  ])('PUT /v1/settings/%s stores the normalized value', async (key, value, stored) => {
    vi.mocked(db.insert).mockClear();
    setupDbResults([], [{ key, value: stored }]);
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({ key, value: stored });
  });

  it('PUT /v1/settings/company.vatId refuses a value without a country prefix', async () => {
    vi.mocked(db.insert).mockClear();
    for (const value of ['de1', '123456789']) {
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/company.vatId',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(response.json().error).toContain('VAT ID');
    }
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([
    ['company.taxId', 'company.vatId or company.taxNumber'],
    ['company.taxIdLabel', 'company.vatIdLabel or company.taxNumberLabel'],
  ])('PUT /v1/settings/%s is refused: the key was removed', async (key, replacement) => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'DE123456789' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toBe(`${key} was removed, use ${replacement}`);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/company.invoiceEmail accepts an empty value', async () => {
    vi.mocked(db.insert).mockClear();
    setupDbResults([], [{ key: 'company.invoiceEmail', value: '' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.invoiceEmail',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: ' ' },
    });
    expect(response.statusCode).toBe(200);
  });

  it.each([
    ['company.vatId', 'DE' + '1'.repeat(15)],
    ['company.vatId', 'DE1\nDE2'],
    ['company.taxNumber', 'x'.repeat(33)],
    ['company.registrationNumber', 42],
    ['company.invoiceEmail', 'billing'],
    ['company.invoicePhone', 'x'.repeat(41)],
    ['company.vatIdLabel', 'x'.repeat(41)],
    ['company.taxNumberLabel', 'E\nIN'],
    ['company.taxNumberLabel', 7],
  ])('PUT /v1/settings/%s rejects an invalid value', async (key, value) => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toContain(key);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([
    ['company.iban', ' de89 3704 0044 0532 0130 00 ', 'DE89370400440532013000'],
    ['company.bic', 'cobadeffxxx', 'COBADEFFXXX'],
    ['company.bankAccountHolder', '  Acme Charging GmbH ', 'Acme Charging GmbH'],
    ['company.iban', '', ''],
    ['invoice.epcQrEnabled', false, false],
  ])('PUT /v1/settings/%s stores the normalized value', async (key, value, stored) => {
    vi.mocked(db.insert).mockClear();
    setupDbResults([], [{ key, value: stored }]);
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({ key, value: stored });
  });

  it.each([
    ['company.iban', 'DE89370400440532013001'],
    ['company.iban', 'DE89-3704'],
    ['company.bic', 'COBADEF'],
    ['company.bic', 'COBA1EFF'],
    ['company.bankAccountHolder', 'x'.repeat(71)],
    ['company.bankName', 'Bank\nName'],
    ['invoice.epcQrEnabled', 'yes'],
  ])('PUT /v1/settings/%s rejects %j', async (key, value) => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toContain(key);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, '5000', 100_000_001, null])(
    'PUT /v1/settings/fleet.creditReservationCents rejects %s',
    async (value) => {
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/fleet.creditReservationCents',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(response.json().error).toContain('fleet.creditReservationCents');
      expect(db.insert).not.toHaveBeenCalled();
    },
  );

  it.each([1, 5000, 100_000_000])(
    'PUT /v1/settings/fleet.creditReservationCents stores %s cents and clears the cache',
    async (value) => {
      vi.mocked(db.insert).mockClear();
      vi.mocked(clearFleetCreditSettingsCache).mockClear();
      setupDbResults([], [{ key: 'fleet.creditReservationCents', value }]);
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/fleet.creditReservationCents',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(200);
      const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith({
        key: 'fleet.creditReservationCents',
        value,
      });
      expect(clearFleetCreditSettingsCache).toHaveBeenCalled();
    },
  );

  it.each([0, 29, 2.5, '1', null])(
    'PUT /v1/settings/fleet.invoiceRunDay rejects %s',
    async (value) => {
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/fleet.invoiceRunDay',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(response.json().error).toContain('fleet.invoiceRunDay');
      expect(db.insert).not.toHaveBeenCalled();
    },
  );

  it.each([1, 28])(
    'PUT /v1/settings/fleet.invoiceRunDay stores day %s and clears the cache',
    async (value) => {
      vi.mocked(db.insert).mockClear();
      vi.mocked(clearInvoiceSettingsCache).mockClear();
      setupDbResults([], [{ key: 'fleet.invoiceRunDay', value }]);
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/fleet.invoiceRunDay',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(200);
      const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith({ key: 'fleet.invoiceRunDay', value });
      expect(clearInvoiceSettingsCache).toHaveBeenCalled();
    },
  );

  it('PUT /v1/settings/stationMessage.language re-renders station screens when the value changes', async () => {
    vi.mocked(requestStationMessageRepush).mockClear();
    setupDbResults(
      [{ key: 'stationMessage.language', value: 'en' }],
      [{ key: 'stationMessage.language', value: 'de' }],
    );
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/stationMessage.language',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'de' },
    });
    expect(response.statusCode).toBe(200);
    expect(requestStationMessageRepush).toHaveBeenCalledTimes(1);
  });

  it('PUT /v1/settings/company.name does not re-render station screens for an unchanged value', async () => {
    vi.mocked(requestStationMessageRepush).mockClear();
    setupDbResults(
      [{ key: 'company.name', value: 'ACME' }],
      [{ key: 'company.name', value: 'ACME' }],
    );
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.name',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'ACME' },
    });
    expect(response.statusCode).toBe(200);
    expect(requestStationMessageRepush).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/twilio.fromNumber does not re-render station screens', async () => {
    vi.mocked(requestStationMessageRepush).mockClear();
    setupDbResults([], [{ key: 'twilio.fromNumber', value: 'mail.example.com' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/twilio.fromNumber',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'mail.example.com' },
    });
    expect(response.statusCode).toBe(200);
    expect(requestStationMessageRepush).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/reservation.cancellationFeeCents clears the reservation settings cache', async () => {
    vi.mocked(invalidateReservationSettingsCache).mockClear();
    vi.mocked(clearStationMessageSettingsCache).mockClear();
    setupDbResults([], [{ key: 'reservation.cancellationFeeCents', value: 500 }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/reservation.cancellationFeeCents',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 500 },
    });
    expect(response.statusCode).toBe(200);
    expect(invalidateReservationSettingsCache).toHaveBeenCalled();
    expect(clearStationMessageSettingsCache).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/stripe.webhookSecretEnc encrypts the secret and clears the payment caches', async () => {
    vi.mocked(db.insert).mockClear();
    // The returned row passes through decryptForRead; '' passes through unchanged.
    setupDbResults([], [{ key: 'stripe.webhookSecretEnc', value: '' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/stripe.webhookSecretEnc',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'whsec_generic' },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    const stored = (insertChain.values.mock.calls[0]?.[0] as { value: unknown }).value;
    expect(stored).not.toBe('whsec_generic');
    expect(clearPaymentCaches).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['payments.provider', 'simulated'],
    ['stripe.publishableKey', 'pk_test_1'],
    ['adyen.merchantAccount', 'EVtivityECOM'],
    ['simulated.resultMode', 'async'],
  ])('PUT /v1/settings/%s clears the payment caches', async (key, value) => {
    setupDbResults([], [{ key, value }]);
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(200);
    expect(clearPaymentCaches).toHaveBeenCalledTimes(1);
    expect(clearSystemSettingsCache).not.toHaveBeenCalled();
  });

  it('PATCH /v1/settings/payments.provider clears the payment caches', async () => {
    setupDbResults([], [{ key: 'payments.provider', value: 'stripe' }]);
    const response = await app.inject({
      method: 'PATCH',
      url: '/settings/payments.provider',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'stripe' },
    });
    expect(response.statusCode).toBe(200);
    expect(clearPaymentCaches).toHaveBeenCalledTimes(1);
  });

  it('DELETE /v1/settings/adyen.merchantAccount clears the payment caches', async () => {
    setupDbResults([{ key: 'adyen.merchantAccount', value: 'EVtivityECOM' }]);
    const response = await app.inject({
      method: 'DELETE',
      url: '/settings/adyen.merchantAccount',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(clearPaymentCaches).toHaveBeenCalledTimes(1);
  });

  it('PUT /v1/settings/twilio.fromNumber does not clear the payment caches', async () => {
    setupDbResults([], [{ key: 'twilio.fromNumber', value: 'mail.example.com' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/twilio.fromNumber',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'mail.example.com' },
    });
    expect(response.statusCode).toBe(200);
    expect(clearPaymentCaches).not.toHaveBeenCalled();
  });

  it('GET /v1/portal/branding includes the company price display', async () => {
    setupDbResults([{ key: 'company.priceDisplay', value: 'gross' }]);
    const response = await app.inject({ method: 'GET', url: '/portal/branding' });
    expect(response.statusCode).toBe(200);
    expect(response.json().priceDisplay).toBe('gross');
  });

  it('GET /v1/portal/branding returns the normalized price display, not the stored value', async () => {
    // The cached reader (mocked to 'gross') resolves an invalid stored value.
    setupDbResults([{ key: 'company.priceDisplay', value: 'brutto' }]);
    const response = await app.inject({ method: 'GET', url: '/portal/branding' });
    expect(response.statusCode).toBe(200);
    expect(response.json().priceDisplay).toBe('gross');
  });

  it('PUT /v1/settings/company.taxBasis rejects a value other than net or gross', async () => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.taxBasis',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'inclusive' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toBe('company.taxBasis must be one of: net, gross');
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('PATCH /v1/settings/company.taxBasis rejects a value other than net or gross', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/settings/company.taxBasis',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'Gross' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
  });

  it.each([
    ['Germany', 'DE'],
    ['Deutschland', 'DE'],
    ['de', 'DE'],
    ['', ''],
  ])(
    'PUT /v1/settings/company.country stores %j as %j and clears the cache (M1)',
    async (value, stored) => {
      vi.mocked(db.insert).mockClear();
      vi.mocked(clearSystemSettingsCache).mockClear();
      setupDbResults([], [{ key: 'company.country', value: stored }]);
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/company.country',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(200);
      const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith({ key: 'company.country', value: stored });
      expect(clearSystemSettingsCache).toHaveBeenCalled();
    },
  );

  it.each([
    ['https://portal.example.com/', 'https://portal.example.com'],
    ['  https://example.com/portal//  ', 'https://example.com/portal'],
    ['', ''],
  ])('PUT /v1/settings/company.portalUrl stores %j as %j', async (value, stored) => {
    vi.mocked(db.insert).mockClear();
    // The origin check reads the stored value first (none here).
    setupDbResults([], [], [{ key: 'company.portalUrl', value: stored }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.portalUrl',
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({ key: 'company.portalUrl', value: stored });
  });

  describe('company.portalUrl origin changes (release review AZ-L1)', () => {
    beforeEach(() => {
      sessionProof.apiKey = false;
      sessionProof.proofOk = true;
      sessionProof.calls = 0;
      vi.mocked(db.insert).mockClear();
    });
    afterEach(() => {
      sessionProof.apiKey = false;
      sessionProof.proofOk = true;
    });
    const putPortal = (value: string) =>
      app.inject({
        method: 'PUT',
        url: '/settings/company.portalUrl',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });

    it('refuses an API key that moves the origin, with no proof asked and nothing written', async () => {
      sessionProof.apiKey = true;
      setupDbResults([{ value: 'https://portal.example.com' }]);
      const res = await putPortal('https://portal-lookalike.example');
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SESSION_REQUIRED');
      expect(sessionProof.calls).toBe(0);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('takes a fresh proof from a session that moves the origin, and writes nothing without it', async () => {
      sessionProof.proofOk = false;
      setupDbResults([{ value: 'https://portal.example.com' }]);
      const res = await putPortal('https://portal-lookalike.example');
      expect(res.statusCode).toBe(400);
      expect(sessionProof.calls).toBe(1);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('needs no proof for a path on the same origin or an unchanged value, also from an API key', async () => {
      sessionProof.apiKey = true;
      for (const value of ['https://portal.example.com/app', 'https://portal.example.com']) {
        setupDbResults(
          [{ value: 'https://portal.example.com' }],
          [],
          [{ key: 'company.portalUrl', value }],
        );
        expect((await putPortal(value)).statusCode).toBe(200);
      }
      expect(sessionProof.calls).toBe(0);
    });
  });

  describe('mobile app link lists (the case 709 rule)', () => {
    const FP = Array.from({ length: 32 }, () => 'AB').join(':');
    const LINKS = [{ packageName: 'com.acme.charge', sha256CertFingerprints: [FP] }];
    beforeEach(() => {
      sessionProof.apiKey = false;
      sessionProof.proofOk = true;
      sessionProof.calls = 0;
      vi.mocked(db.insert).mockClear();
    });
    afterEach(() => {
      sessionProof.apiKey = false;
      sessionProof.proofOk = true;
    });
    const put = (key: string, value: unknown) =>
      app.inject({
        method: 'PUT',
        url: `/settings/${key}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });

    it.each([
      ['mobile.app.iosAppIds', ['ABCDE12345.com.evil.app']],
      ['mobile.app.androidAppLinks', LINKS],
    ])('refuses an API key that changes %s, with nothing written', async (key, value) => {
      sessionProof.apiKey = true;
      setupDbResults([{ value: [] }]);
      const res = await put(key, value);
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SESSION_REQUIRED');
      expect(sessionProof.calls).toBe(0);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('refuses an API key that deletes a list', async () => {
      sessionProof.apiKey = true;
      setupDbResults([{ value: ['ABCDE12345.com.acme.charge'] }]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/settings/mobile.app.iosAppIds',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SESSION_REQUIRED');
    });

    it('takes a fresh proof from a session, writes with it and writes nothing without it', async () => {
      sessionProof.proofOk = false;
      setupDbResults([{ value: [] }]);
      expect((await put('mobile.app.androidAppLinks', LINKS)).statusCode).toBe(400);
      expect(db.insert).not.toHaveBeenCalled();
      sessionProof.proofOk = true;
      setupDbResults([{ value: [] }], [], [{ key: 'mobile.app.androidAppLinks', value: LINKS }]);
      expect((await put('mobile.app.androidAppLinks', LINKS)).statusCode).toBe(200);
      expect(sessionProof.calls).toBe(2);
      expect(db.insert).toHaveBeenCalled();
    });

    it('needs no proof for an unchanged list, also from an API key', async () => {
      sessionProof.apiKey = true;
      setupDbResults(
        [{ value: ['ABCDE12345.com.acme.charge'] }],
        [],
        [{ key: 'mobile.app.iosAppIds', value: ['ABCDE12345.com.acme.charge'] }],
      );
      expect((await put('mobile.app.iosAppIds', [' ABCDE12345.com.acme.charge '])).statusCode).toBe(
        200,
      );
      expect(sessionProof.calls).toBe(0);
    });
  });

  it.each([
    ['https://portal.example.com/?ref=1'],
    ['https://portal.example.com/#x'],
    ['https://user:pw@portal.example.com'],
    ['ftp://portal.example.com'],
    ['portal.example.com'],
    [42],
  ])('PUT /v1/settings/company.portalUrl refuses %j', async (value) => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.portalUrl',
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toMatch(/^company\.portalUrl must be empty or an absolute http/);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/company.portalUrl takes only https in production, http on localhost', async () => {
    const { config } = await import('../lib/config.js');
    const mutable = config as { NODE_ENV: string };
    const previous = mutable.NODE_ENV;
    mutable.NODE_ENV = 'production';
    try {
      vi.mocked(db.insert).mockClear();
      const refused = await app.inject({
        method: 'PUT',
        url: '/settings/company.portalUrl',
        headers: { authorization: `Bearer ${token}` },
        payload: { value: 'http://portal.example.com' },
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error).toMatch(/absolute https URL/);
      expect(db.insert).not.toHaveBeenCalled();

      setupDbResults([], [], [{ key: 'company.portalUrl', value: 'http://localhost:7101' }]);
      const loopback = await app.inject({
        method: 'PUT',
        url: '/settings/company.portalUrl',
        headers: { authorization: `Bearer ${token}` },
        payload: { value: 'http://localhost:7101/' },
      });
      expect(loopback.statusCode).toBe(200);
    } finally {
      mutable.NODE_ENV = previous;
    }
  });

  it('PUT /v1/settings/company.country refuses an unknown country (M1)', async () => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.country',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'Atlantis' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toBe(
      'company.country must be empty or a country: an ISO 3166-1 code or a country name',
    );
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/company.taxBasis stores gross and clears the cache', async () => {
    vi.mocked(db.insert).mockClear();
    vi.mocked(clearSystemSettingsCache).mockClear();
    setupDbResults([], [{ key: 'company.taxBasis', value: 'gross' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.taxBasis',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'gross' },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({ key: 'company.taxBasis', value: 'gross' });
    expect(clearSystemSettingsCache).toHaveBeenCalled();
  });

  it('PUT /v1/settings/company.weekStart rejects a day other than monday or sunday', async () => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/company.weekStart',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'saturday' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toBe('company.weekStart must be one of: monday, sunday');
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each(['monday', 'sunday'])(
    'PUT /v1/settings/company.weekStart stores %s and clears the cache',
    async (value) => {
      vi.mocked(db.insert).mockClear();
      vi.mocked(clearSystemSettingsCache).mockClear();
      setupDbResults([], [{ key: 'company.weekStart', value }]);
      const response = await app.inject({
        method: 'PUT',
        url: '/settings/company.weekStart',
        headers: { authorization: `Bearer ${token}` },
        payload: { value },
      });
      expect(response.statusCode).toBe(200);
      const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith({ key: 'company.weekStart', value });
      expect(clearSystemSettingsCache).toHaveBeenCalled();
    },
  );

  it.each([
    ['system.distanceUnit', 'km'],
    ['system.driverLanguage', 'zh-TW'],
    ['system.timezone', 'Europe/Berlin'],
  ])('PUT /v1/settings/%s stores %s and clears the cache', async (key, value) => {
    vi.mocked(db.insert).mockClear();
    vi.mocked(clearSystemSettingsCache).mockClear();
    setupDbResults([], [{ key, value }]);
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({ key, value });
    expect(clearSystemSettingsCache).toHaveBeenCalled();
  });

  it('moves the report schedules when the company time zone changes, and only then', async () => {
    mockRescheduleReportSchedules.mockClear();
    setupDbResults(
      [{ key: 'system.timezone', value: 'America/New_York' }],
      [{ key: 'system.timezone', value: 'Europe/Berlin' }],
    );
    const changed = await app.inject({
      method: 'PUT',
      url: '/settings/system.timezone',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'Europe/Berlin' },
    });
    expect(changed.statusCode).toBe(200);
    expect(mockRescheduleReportSchedules).toHaveBeenCalledTimes(1);
    expect(mockRescheduleReportSchedules.mock.calls[0]?.[0]).toMatchObject({ actor: 'operator' });

    mockRescheduleReportSchedules.mockClear();
    setupDbResults(
      [{ key: 'system.timezone', value: 'Europe/Berlin' }],
      [{ key: 'system.timezone', value: 'Europe/Berlin' }],
    );
    await app.inject({
      method: 'PUT',
      url: '/settings/system.timezone',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'Europe/Berlin' },
    });
    expect(mockRescheduleReportSchedules).not.toHaveBeenCalled();
  });

  it('keeps the time zone save when moving the report schedules fails', async () => {
    mockRescheduleReportSchedules.mockRejectedValueOnce(new Error('db down'));
    setupDbResults([], [{ key: 'system.timezone', value: 'Asia/Seoul' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/system.timezone',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: 'Asia/Seoul' },
    });
    expect(response.statusCode).toBe(200);
  });

  it.each([
    ['system.distanceUnit', 'furlongs', 'system.distanceUnit must be miles or km'],
    ['system.driverLanguage', 'fr', 'system.driverLanguage must be one of: en, de, es, zh, zh-TW'],
    ['system.timezone', 'Mars/Olympus', 'system.timezone must be an IANA time zone'],
  ])('PUT /v1/settings/%s refuses %s', async (key, value, error) => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'VALIDATION_ERROR', error });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('PUT /v1/settings/mobile.app.urlSchemes stores normalized schemes and clears the cache', async () => {
    vi.mocked(db.insert).mockClear();
    vi.mocked(clearMobileAppConfigCache).mockClear();
    setupDbResults([], [{ key: 'mobile.app.urlSchemes', value: ['myapp'] }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/mobile.app.urlSchemes',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: [' MyApp ', 'myapp'] },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({
      key: 'mobile.app.urlSchemes',
      value: ['myapp'],
    });
    expect(clearMobileAppConfigCache).toHaveBeenCalled();
  });

  it('PUT /v1/settings/mobile.app.androidAppLinks stores normalized links and clears the cache', async () => {
    vi.mocked(db.insert).mockClear();
    vi.mocked(clearMobileAppConfigCache).mockClear();
    const fp = Array.from({ length: 32 }, () => 'ab').join(':');
    setupDbResults([{ value: [] }], [], [{ key: 'mobile.app.androidAppLinks', value: [] }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/settings/mobile.app.androidAppLinks',
      headers: { authorization: `Bearer ${token}` },
      payload: { value: [{ packageName: ' com.acme.charge ', sha256CertFingerprints: [fp] }] },
    });
    expect(response.statusCode).toBe(200);
    const insertChain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith({
      key: 'mobile.app.androidAppLinks',
      value: [{ packageName: 'com.acme.charge', sha256CertFingerprints: [fp.toUpperCase()] }],
    });
    expect(clearMobileAppConfigCache).toHaveBeenCalled();
  });

  it.each([
    ['mobile.app.urlSchemes', ['https'], 'mobile.app.urlSchemes must be'],
    ['mobile.app.urlSchemes', 'myapp', 'mobile.app.urlSchemes must be'],
    ['mobile.app.androidPackageNames', ['driver'], 'mobile.app.androidPackageNames must be'],
    ['mobile.app.iosAppIds', ['com.acme.charge'], 'mobile.app.iosAppIds must be'],
    ['mobile.app.androidAppLinks', ['com.acme.charge'], 'mobile.app.androidAppLinks must be'],
    [
      'mobile.app.androidAppLinks',
      [{ packageName: 'com.acme.charge', sha256CertFingerprints: ['AB:CD'] }],
      'mobile.app.androidAppLinks must be',
    ],
  ])('PUT /v1/settings/%s refuses %j', async (key, value, message) => {
    vi.mocked(db.insert).mockClear();
    const response = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { value },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');
    expect(response.json().error).toContain(message);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('GET /v1/portal/branding returns the normalized tax basis', async () => {
    setupDbResults([{ key: 'company.taxBasis', value: 'brutto' }]);
    const response = await app.inject({ method: 'GET', url: '/portal/branding' });
    expect(response.statusCode).toBe(200);
    expect(response.json().taxBasis).toBe('gross');
  });

  it('DELETE /v1/settings/:key deletes a setting', async () => {
    setupDbResults([{ key: 'twilio.fromNumber', value: 'mail.example.com' }]);
    const response = await app.inject({
      method: 'DELETE',
      url: '/settings/twilio.fromNumber',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.key).toBe('twilio.fromNumber');
  });

  it('DELETE /v1/settings/:key returns 404 when not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'DELETE',
      url: '/settings/nonexistent',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('SETTING_NOT_FOUND');
  });
});
