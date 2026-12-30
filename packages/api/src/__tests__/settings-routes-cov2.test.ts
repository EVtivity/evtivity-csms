// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, afterEach, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const { state, rec, mocks } = vi.hoisted(() => ({
  state: { results: [] as unknown[][], index: 0 },
  rec: { values: [] as unknown[], deletes: 0, updates: [] as unknown[] },
  mocks: {
    publish: vi.fn(),
    writeAudit: vi.fn(),
    clearWebhookSettingsCache: vi.fn(),
    clearNotificationSettingsCache: vi.fn(),
    assertWritable: vi.fn(),
    isReservationEnabled: vi.fn(),
    isSupportEnabled: vi.fn(),
    isDriverRfidSelfServiceEnabled: vi.fn(),
    isStationUnitsFeatureEnabled: vi.fn(),
    isLocalControllerEnabled: vi.fn(),
    clearStationUnitsFeatureCache: vi.fn(),
    writeStationUnitsSetting: vi.fn(),
    isRoamingEnabled: vi.fn(),
    isPncEnabled: vi.fn(),
    isFleetEnabled: vi.fn(),
    isFleetChargingEnabled: vi.fn(),
    isGuestChargingEnabled: vi.fn(),
    isPortalRegistrationEnabled: vi.fn(),
    isChatbotAiEnabled: vi.fn(),
    isAiInsightsEnabled: vi.fn(),
    clearRoamingCache: vi.fn(),
    clearSupportCache: vi.fn(),
    clearDriverRfidSelfServiceCache: vi.fn(),
    clearSessionsAtOnceCache: vi.fn(),
    clearCsmsUpdateCheckSettingCache: vi.fn(),
    clearFleetCache: vi.fn(),
    clearFleetChargingSettingCache: vi.fn(),
    clearVdv463SettingCache: vi.fn(),
    clearGuestChargingCache: vi.fn(),
    clearPncSettingsCache: vi.fn(),
    clearAiSettingsCache: vi.fn(),
    getReservationSettings: vi.fn(),
    clearObjectStorageCache: vi.fn(),
    getObjectStorage: vi.fn(),
    readSimSettings: vi.fn(),
  },
}));

function setupDbResults(...results: unknown[][]): void {
  state.results = results;
  state.index = 0;
}

function makeChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'from', 'where', 'returning', 'set', 'onConflictDoUpdate']) {
    chain[m] = vi.fn(() => chain);
  }
  chain['values'] = vi.fn((v: unknown) => {
    rec.values.push(v);
    return chain;
  });
  let awaited = false;
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const r = state.results[state.index] ?? [];
      state.index++;
      return Promise.resolve(r).then(resolve, reject);
    }
    return Promise.resolve([]).then(resolve, reject);
  };
  return chain;
}

vi.mock('../lib/sim.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/sim.js')>()),
  readSimSettings: mocks.readSimSettings,
}));

function simSettings(hologram: boolean, stationSignal: boolean): unknown {
  return {
    hologram: { enabled: hologram },
    '1nce': { enabled: false },
    stationSignalEnabled: stationSignal,
  };
}

vi.mock('../lib/checked-settings.js', async () =>
  (await import('./helpers/checked-settings-mock.js')).checkedSettingsMock(),
);
vi.mock('../lib/site-access.js', async () =>
  (await import('./helpers/site-access-mock.js')).siteAccessMock(),
);

vi.mock('@evtivity/database', () => ({
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  getCompanyTaxBasis: vi.fn(() => Promise.resolve('net')),
  getCompanyPriceDisplay: vi.fn(() => Promise.resolve('net')),
  getReservationSettings: mocks.getReservationSettings,
  isReservationEnabled: mocks.isReservationEnabled,
  isSupportEnabled: mocks.isSupportEnabled,
  isDriverRfidSelfServiceEnabled: mocks.isDriverRfidSelfServiceEnabled,
  clearDriverRfidSelfServiceCache: mocks.clearDriverRfidSelfServiceCache,
  clearCsmsUpdateCheckSettingCache: mocks.clearCsmsUpdateCheckSettingCache,
  RFID_SELF_SERVICE_SETTING_KEY: 'portal.rfidSelfServiceEnabled',
  SESSIONS_AT_ONCE_SETTING_KEY: 'rfid.sessionsAtOncePerCard',
  clearSessionsAtOnceCache: mocks.clearSessionsAtOnceCache,
  getListPageSizes: vi.fn(() => Promise.resolve({ desktop: 10, tablet: 10, mobile: 10 })),
  clearListPageSizeCache: vi.fn(),
  STATION_UNITS_SETTING_KEY: 'stationUnits.enabled',
  isStationUnitsFeatureEnabled: mocks.isStationUnitsFeatureEnabled,
  isLocalControllerEnabled: mocks.isLocalControllerEnabled,
  clearLocalControllerSettingCache: vi.fn(),
  clearStationUnitsFeatureCache: mocks.clearStationUnitsFeatureCache,
  writeStationUnitsSetting: mocks.writeStationUnitsSetting,
  isRoamingEnabled: mocks.isRoamingEnabled,
  isPncEnabled: mocks.isPncEnabled,
  isFleetEnabled: mocks.isFleetEnabled,
  isFleetChargingEnabled: mocks.isFleetChargingEnabled,
  isGuestChargingEnabled: mocks.isGuestChargingEnabled,
  isPortalRegistrationEnabled: mocks.isPortalRegistrationEnabled,
  isChatbotAiEnabled: mocks.isChatbotAiEnabled,
  isAiInsightsEnabled: mocks.isAiInsightsEnabled,
  clearRoamingCache: mocks.clearRoamingCache,
  clearSupportCache: mocks.clearSupportCache,
  clearFleetCache: mocks.clearFleetCache,
  clearFleetChargingSettingCache: mocks.clearFleetChargingSettingCache,
  clearVdv463SettingCache: mocks.clearVdv463SettingCache,
  clearGuestChargingCache: mocks.clearGuestChargingCache,
  GUEST_STARTS_PER_IP_PER_HOUR_KEY: 'guest.startsPerIpPerHour',
  GUEST_DECLINES_PER_IP_PER_HOUR_KEY: 'guest.declinesPerIpPerHour',
  MAX_GUEST_VELOCITY_LIMIT: 10_000,
  parseGuestVelocityLimit: (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000
      ? value
      : null,
  clearGuestVelocityCache: vi.fn(),
  clearAutochargeCache: vi.fn(),
  clearCompanyPortalUrlCache: vi.fn(),
  isAutochargeOffered: vi.fn(() => Promise.resolve(false)),
  clearPncSettingsCache: mocks.clearPncSettingsCache,
  clearAiSettingsCache: mocks.clearAiSettingsCache,
  clearSystemSettingsCache: vi.fn(),
  clearMobileAppConfigCache: vi.fn(),
  clearStationMessageSettingsCache: vi.fn(),
  invalidateReservationSettingsCache: vi.fn(),
  clearWebhookSettingsCache: mocks.clearWebhookSettingsCache,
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
    update: vi.fn((table: unknown) => {
      rec.updates.push(table);
      return makeChain();
    }),
    delete: vi.fn(() => {
      rec.deletes++;
      return makeChain();
    }),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const { db } = await import('@evtivity/database');
      return fn(db);
    }),
  },
  chatbotAiConfigs: { name: 'chatbot_ai_configs' },
  settings: { key: 'settings.key' },
  writeAudit: mocks.writeAudit,
  settingAuditLog: {},
}));

vi.mock('drizzle-orm', () => ({
  and: vi.fn(),
  ne: vi.fn(),
  eq: vi.fn(),
  like: vi.fn(),
  or: vi.fn(),
  inArray: vi.fn(),
}));

vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/lib')>()),
  encryptString: vi.fn(() => 'encrypted-value'),
  clearNotificationSettingsCache: mocks.clearNotificationSettingsCache,
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({ publish: mocks.publish }),
}));

vi.mock('../lib/config.js', () => ({
  config: {
    SETTINGS_ENCRYPTION_KEY: 'test-encryption-key-32chars!!!!!!',
    JWT_SECRET: 'test-secret',
    NODE_ENV: 'test',
    CSMS_URL: 'http://localhost',
    PORTAL_URL: 'http://localhost:5174',
  },
}));

vi.mock('../services/storage.service.js', () => ({
  clearObjectStorageCache: mocks.clearObjectStorageCache,
  getObjectStorage: mocks.getObjectStorage,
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

vi.mock('../lib/driver-ai-availability.js', () => ({
  readDriverAiAvailability: () => Promise.resolve({ available: false, perMinute: 2 }),
}));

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
  assertPaymentProviderWritable: mocks.assertWritable,
}));

import { registerAuth } from '../plugins/auth.js';
import { settingsRoutes } from '../routes/settings.js';
import { defaultSystemPrompt } from '../services/ai/engine/prompt-defaults.js';
import { resetSiteAccessMock, setMockUserSiteIds } from './helpers/site-access-mock.js';

const HOSTS_KEY = 'notifications.webhookAllowedPrivateHosts';
const SERVER_MANAGED = {
  error: 'This setting is managed by the CSMS and cannot be written directly',
  code: 'VALIDATION_ERROR',
};

describe('settings routes (cov2)', () => {
  let app: FastifyInstance;
  let auth: { authorization: string };

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    settingsRoutes(app);
    await app.ready();
    auth = {
      authorization: `Bearer ${app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_1' })}`,
    };
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    rec.values.length = 0;
    rec.deletes = 0;
    rec.updates.length = 0;
    proofState.apiKey = false;
    for (const m of Object.values(mocks)) m.mockReset();
    mocks.publish.mockResolvedValue(undefined);
    mocks.writeAudit.mockResolvedValue(undefined);
    mocks.assertWritable.mockResolvedValue(undefined);
    mocks.readSimSettings.mockResolvedValue(simSettings(false, false));
    mocks.isStationUnitsFeatureEnabled.mockResolvedValue(false);
    mocks.isLocalControllerEnabled.mockResolvedValue(false);
  });

  it('GET /portal/features answers the public feature flags and reservation limits', async () => {
    mocks.isReservationEnabled.mockResolvedValue(true);
    mocks.isSupportEnabled.mockResolvedValue(false);
    mocks.isDriverRfidSelfServiceEnabled.mockResolvedValue(false);
    mocks.isRoamingEnabled.mockResolvedValue(true);
    mocks.isPncEnabled.mockResolvedValue(false);
    mocks.isFleetEnabled.mockResolvedValue(true);
    mocks.isFleetChargingEnabled.mockResolvedValue(true);
    mocks.isGuestChargingEnabled.mockResolvedValue(false);
    mocks.isPortalRegistrationEnabled.mockResolvedValue(true);
    mocks.isChatbotAiEnabled.mockResolvedValue(true);
    mocks.isAiInsightsEnabled.mockResolvedValue(false);
    mocks.isStationUnitsFeatureEnabled.mockResolvedValue(true);
    mocks.isLocalControllerEnabled.mockResolvedValue(true);
    mocks.getReservationSettings.mockResolvedValue({
      cancellationFeeCents: 250,
      cancellationWindowMinutes: 15,
      maxHours: 4,
      activeSessionCheckHours: 3,
    });
    const res = await app.inject({ method: 'GET', url: '/portal/features' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      reservationEnabled: true,
      supportEnabled: false,
      rfidSelfServiceEnabled: false,
      roamingEnabled: true,
      pncEnabled: false,
      fleetEnabled: true,
      stationUnitsEnabled: true,
      localControllerEnabled: true,
      fleetChargingEnabled: true,
      guestChargingEnabled: false,
      registrationEnabled: true,
      autochargeEnabled: false,
      chatbotAiEnabled: true,
      aiInsightsEnabled: false,
      // TC-AI-DR-03: off by default.
      driverAiSupport: false,
      driverAiNoticeVersion: 1,
      reservationCancellationFeeCents: 250,
      reservationCancellationWindowMinutes: 15,
      reservationMaxHours: 4,
      reservationBusyCheckHours: 3,
      currency: 'EUR',
      avatarUploadEnabled: false,
      fileStorageEnabled: false,
      listPageSize: { desktop: 10, tablet: 10, mobile: 10 },
    });
  });

  it('GET /portal/features reports avatar upload and file storage only while file storage is configured', async () => {
    for (const flag of [
      mocks.isReservationEnabled,
      mocks.isSupportEnabled,
      mocks.isDriverRfidSelfServiceEnabled,
      mocks.isRoamingEnabled,
      mocks.isPncEnabled,
      mocks.isFleetEnabled,
      mocks.isFleetChargingEnabled,
      mocks.isGuestChargingEnabled,
      mocks.isPortalRegistrationEnabled,
      mocks.isChatbotAiEnabled,
      mocks.isAiInsightsEnabled,
    ]) {
      flag.mockResolvedValue(false);
    }
    mocks.getReservationSettings.mockResolvedValue({
      cancellationFeeCents: 0,
      cancellationWindowMinutes: 0,
      maxHours: 1,
      activeSessionCheckHours: 3,
    });
    mocks.getObjectStorage.mockResolvedValueOnce({ bucket: 'b' });
    let res = await app.inject({ method: 'GET', url: '/portal/features' });
    expect(res.json()).toMatchObject({ avatarUploadEnabled: true, fileStorageEnabled: true });
    mocks.getObjectStorage.mockRejectedValueOnce(new Error('settings unreadable'));
    res = await app.inject({ method: 'GET', url: '/portal/features' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ avatarUploadEnabled: false, fileStorageEnabled: false });
  });

  it('GET /portal/features adds the SIM switches only while they are on', async () => {
    for (const flag of [
      mocks.isReservationEnabled,
      mocks.isSupportEnabled,
      mocks.isDriverRfidSelfServiceEnabled,
      mocks.isRoamingEnabled,
      mocks.isPncEnabled,
      mocks.isFleetEnabled,
      mocks.isFleetChargingEnabled,
      mocks.isGuestChargingEnabled,
      mocks.isPortalRegistrationEnabled,
      mocks.isChatbotAiEnabled,
      mocks.isAiInsightsEnabled,
    ]) {
      flag.mockResolvedValue(false);
    }
    mocks.getReservationSettings.mockResolvedValue({
      cancellationFeeCents: 0,
      cancellationWindowMinutes: 0,
      maxHours: 1,
      activeSessionCheckHours: 3,
    });
    const keys = async (): Promise<Record<string, unknown>> => {
      const res = await app.inject({ method: 'GET', url: '/portal/features' });
      expect(res.statusCode).toBe(200);
      return res.json();
    };
    const off = await keys();
    // A closed portal reports sign-up off, so the portal hides it.
    expect(off['registrationEnabled']).toBe(false);
    expect(off).not.toHaveProperty('simEnabled');
    expect(off).not.toHaveProperty('simStationSignalEnabled');
    expect(off).not.toHaveProperty('simProviderEnabled');
    mocks.readSimSettings.mockResolvedValue(simSettings(true, false));
    const provider = await keys();
    expect(provider['simEnabled']).toBe(true);
    expect(provider['simProviderEnabled']).toBe(true);
    expect(provider).not.toHaveProperty('simStationSignalEnabled');
    mocks.readSimSettings.mockResolvedValue(simSettings(false, true));
    const signal = await keys();
    expect(signal['simEnabled']).toBe(true);
    expect(signal['simStationSignalEnabled']).toBe(true);
    // Station signal reads alone are no SIM provider: no Dashboard SIM charts.
    expect(signal).not.toHaveProperty('simProviderEnabled');
  });

  it('GET /settings leaves out server-managed settings', async () => {
    setupDbResults([
      { key: 'company.name', value: 'Acme' },
      { key: 'pnc.local.caEnc', value: 'secret-ca' },
      { key: 'octt.pendingRestore', value: { changes: [] } },
    ]);
    const res = await app.inject({ method: 'GET', url: '/settings', headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ 'company.name': 'Acme' });
  });

  it('GET /settings leaves out the SSO and security settings', async () => {
    setupDbResults([
      { key: 'company.name', value: 'Acme' },
      { key: 'security.recaptcha.secretKeyEnc', value: '' },
      { key: 'sso.entryPoint', value: 'https://idp.example.com' },
    ]);
    const res = await app.inject({ method: 'GET', url: '/settings', headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ 'company.name': 'Acme' });
  });

  it.each(['security.mfa.emailEnabled', 'sso.certEnc'])(
    'refuses the SSO and security setting %s on the generic routes',
    async (key) => {
      const get = await app.inject({ method: 'GET', url: `/settings/${key}`, headers: auth });
      expect(get.statusCode).toBe(404);
      for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
        const res = await app.inject({
          method,
          url: `/settings/${key}`,
          headers: auth,
          ...(method === 'DELETE' ? {} : { payload: { value: false } }),
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().code).toBe('VALIDATION_ERROR');
      }
      expect(rec.values).toEqual([]);
      expect(rec.deletes).toBe(0);
    },
  );

  describe('site-restricted user', () => {
    beforeEach(() => {
      setMockUserSiteIds(['sit_000000000001']);
    });
    afterEach(() => {
      resetSiteAccessMock();
    });

    it('GET /settings returns only the allowlisted keys, never a secret', async () => {
      setupDbResults([
        { key: 'company.name', value: 'Acme' },
        { key: 'stripe.secretKeyEnc', value: 'enc' },
        { key: 'smtp.passwordEnc', value: 'enc' },
        { key: 'payments.provider', value: 'stripe' },
        { key: 'prepaid.lowCreditThresholdCents', value: 500 },
        { key: 'invoice.paymentTermsDays', value: 30 },
        { key: 'fleet.invoiceRunDay', value: 1 },
      ]);
      const res = await app.inject({ method: 'GET', url: '/settings', headers: auth });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        'prepaid.lowCreditThresholdCents': 500,
        'invoice.paymentTermsDays': 30,
        'fleet.invoiceRunDay': 1,
      });
    });

    it('reads an allowlisted key but cannot write it (company-wide)', async () => {
      setupDbResults([{ key: 'invoice.paymentTermsDays', value: 30 }]);
      const get = await app.inject({
        method: 'GET',
        url: '/settings/invoice.paymentTermsDays',
        headers: auth,
      });
      expect(get.statusCode).toBe(200);

      setupDbResults([], [{ key: 'invoice.paymentTermsDays', value: 14 }]);
      for (const method of ['PUT', 'PATCH'] as const) {
        const write = await app.inject({
          method,
          url: '/settings/invoice.paymentTermsDays',
          headers: auth,
          payload: { value: 14 },
        });
        expect(write.statusCode).toBe(404);
        expect(write.json()).toEqual({ error: 'Setting not found', code: 'SETTING_NOT_FOUND' });
      }
      expect(state.index).toBe(0);
    });

    it('answers 404 for any other key without reading it', async () => {
      setupDbResults([{ key: 'stripe.secretKeyEnc', value: 'enc' }]);
      const res = await app.inject({
        method: 'GET',
        url: '/settings/stripe.secretKeyEnc',
        headers: auth,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Setting not found', code: 'SETTING_NOT_FOUND' });
      expect(state.index).toBe(0);
    });
  });

  it.each(['pnc.local.caEnc', 'octt.pendingRestore'])(
    'PUT refuses the server-managed %s',
    async (key) => {
      const res = await app.inject({
        method: 'PUT',
        url: `/settings/${key}`,
        headers: auth,
        payload: { value: 'x' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual(SERVER_MANAGED);
      expect(rec.values).toEqual([]);
    },
  );

  it('DELETE refuses a server-managed setting', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/settings/pnc.local.caEnc',
      headers: auth,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual(SERVER_MANAGED);
    expect(rec.deletes).toBe(0);
  });

  it.each([
    ['roaming.enabled', 'clearRoamingCache'],
    ['support.enabled', 'clearSupportCache'],
    ['portal.rfidSelfServiceEnabled', 'clearDriverRfidSelfServiceCache'],
    ['system.updateCheckEnabled', 'clearCsmsUpdateCheckSettingCache'],
    ['fleet.enabled', 'clearFleetCache'],
    ['fleetCharging.enabled', 'clearFleetChargingSettingCache'],
    ['vdv463.enabled', 'clearVdv463SettingCache'],
    ['guest.enabled', 'clearGuestChargingCache'],
    ['chatbotAi.enabled', 'clearAiSettingsCache'],
  ] as const)('PUT %s clears its cached reader', async (key, clear) => {
    setupDbResults([], [{ key, value: false }]);
    const res = await app.inject({
      method: 'PUT',
      url: `/settings/${key}`,
      headers: auth,
      payload: { value: false },
    });
    expect(res.statusCode).toBe(200);
    expect(mocks[clear]).toHaveBeenCalledTimes(1);
    for (const other of [
      'clearRoamingCache',
      'clearSupportCache',
      'clearDriverRfidSelfServiceCache',
      'clearCsmsUpdateCheckSettingCache',
      'clearFleetCache',
      'clearFleetChargingSettingCache',
      'clearVdv463SettingCache',
      'clearGuestChargingCache',
      'clearAiSettingsCache',
    ] as const) {
      if (other !== clear) expect(mocks[other]).not.toHaveBeenCalled();
    }
  });

  it.each([['false'], [0], [null], ['off']])(
    'PUT portal.rfidSelfServiceEnabled refuses the non-boolean value %j',
    async (value) => {
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/portal.rfidSelfServiceEnabled',
        headers: auth,
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'portal.rfidSelfServiceEnabled must be true or false',
        code: 'VALIDATION_ERROR',
      });
      expect(mocks.clearDriverRfidSelfServiceCache).not.toHaveBeenCalled();
    },
  );

  it.each([['false'], [0], [null]])(
    'PUT system.updateCheckEnabled refuses the non-boolean value %j',
    async (value) => {
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/system.updateCheckEnabled',
        headers: auth,
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'system.updateCheckEnabled must be true or false',
        code: 'VALIDATION_ERROR',
      });
      expect(mocks.clearCsmsUpdateCheckSettingCache).not.toHaveBeenCalled();
    },
  );

  it('PUT vdv463.enabled tells every API process to recheck the depot interface switch', async () => {
    setupDbResults([], [{ key: 'vdv463.enabled', value: false }]);
    mocks.publish.mockClear();
    const res = await app.inject({
      method: 'PUT',
      url: '/settings/vdv463.enabled',
      headers: auth,
      payload: { value: false },
    });
    expect(res.statusCode).toBe(200);
    expect(mocks.publish).toHaveBeenCalledWith(
      'depot_system_changed',
      JSON.stringify({ all: true }),
    );
  });

  it.each(['PUT', 'PATCH'] as const)(
    '%s portal.rfidSelfServiceEnabled tells every API process to drop its cached switch',
    async (method) => {
      setupDbResults([], [{ key: 'portal.rfidSelfServiceEnabled', value: false }]);
      mocks.publish.mockClear();
      const res = await app.inject({
        method,
        url: '/settings/portal.rfidSelfServiceEnabled',
        headers: auth,
        payload: { value: false },
      });
      expect(res.statusCode, res.body).toBeLessThan(300);
      expect(mocks.clearDriverRfidSelfServiceCache).toHaveBeenCalledTimes(1);
      expect(mocks.publish).toHaveBeenCalledWith(
        'cache_invalidate',
        JSON.stringify({ kind: 'rfid_self_service' }),
      );
    },
  );

  it('PUT of an AI setting tells every API process and the worker to drop the AI settings', async () => {
    setupDbResults([], [{ key: 'driverAi.enabled', value: true }]);
    mocks.publish.mockClear();
    const res = await app.inject({
      method: 'PUT',
      url: '/settings/driverAi.enabled',
      headers: auth,
      payload: { value: true },
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect(mocks.clearAiSettingsCache).toHaveBeenCalledTimes(1);
    expect(mocks.publish).toHaveBeenCalledWith(
      'cache_invalidate',
      JSON.stringify({ kind: 'ai_settings' }),
    );
  });

  it('DELETE portal.rfidSelfServiceEnabled answers 400: the setting is only set to true or false', async () => {
    setupDbResults([{ key: 'portal.rfidSelfServiceEnabled', value: false }]);
    mocks.publish.mockClear();
    const res = await app.inject({
      method: 'DELETE',
      url: '/settings/portal.rfidSelfServiceEnabled',
      headers: auth,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'portal.rfidSelfServiceEnabled must be true or false',
      code: 'VALIDATION_ERROR',
    });
    expect(rec.deletes).toBe(0);
    expect(mocks.clearDriverRfidSelfServiceCache).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  describe('Sessions at once per RFID card (rfid.sessionsAtOncePerCard)', () => {
    const KEY = 'rfid.sessionsAtOncePerCard';

    it.each([[0], [101], [1.5], ['2'], [null], [true], [-1]])(
      'PUT refuses the value %j',
      async (value) => {
        mocks.publish.mockClear();
        const res = await app.inject({
          method: 'PUT',
          url: `/settings/${KEY}`,
          headers: auth,
          payload: { value },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({
          error: `${KEY} must be a whole number from 1 to 100`,
          code: 'VALIDATION_ERROR',
        });
        expect(rec.values).toEqual([]);
        expect(mocks.clearSessionsAtOnceCache).not.toHaveBeenCalled();
        expect(mocks.publish).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['PUT', 1],
      ['PUT', 100],
      ['PATCH', 3],
    ] as const)(
      '%s stores %j and tells every API and OCPP process to drop its cached value',
      async (method, value) => {
        setupDbResults([], [{ key: KEY, value }]);
        mocks.publish.mockClear();
        const res = await app.inject({
          method,
          url: `/settings/${KEY}`,
          headers: auth,
          payload: { value },
        });
        expect(res.statusCode, res.body).toBeLessThan(300);
        // PUT inserts the row (recorded), PATCH updates it.
        if (method === 'PUT') {
          expect(rec.values).toContainEqual(expect.objectContaining({ key: KEY, value }));
        }
        expect(mocks.clearSessionsAtOnceCache).toHaveBeenCalledTimes(1);
        expect(mocks.publish).toHaveBeenCalledWith(
          'cache_invalidate',
          JSON.stringify({ kind: 'sessions_at_once' }),
        );
      },
    );

    it('DELETE answers 400: the setting is always set', async () => {
      setupDbResults([{ key: KEY, value: 2 }]);
      mocks.publish.mockClear();
      const res = await app.inject({ method: 'DELETE', url: `/settings/${KEY}`, headers: auth });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: `${KEY} cannot be deleted: set a whole number from 1 to 100 instead`,
        code: 'VALIDATION_ERROR',
      });
      expect(rec.deletes).toBe(0);
      expect(mocks.clearSessionsAtOnceCache).not.toHaveBeenCalled();
    });
  });

  describe('Enable Station Units (stationUnits.enabled)', () => {
    const row = (value: boolean) => ({
      id: 1,
      key: 'stationUnits.enabled',
      value,
      updatedAt: new Date(),
    });

    it.each(['PUT', 'PATCH'] as const)(
      '%s stores it through the locked writer and tells every API process to drop its cached switch',
      async (method) => {
        mocks.writeStationUnitsSetting.mockResolvedValue({
          ok: true,
          before: row(false),
          row: row(true),
        });
        const res = await app.inject({
          method,
          url: '/settings/stationUnits.enabled',
          headers: auth,
          payload: { value: true },
        });
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json()).toEqual({ key: 'stationUnits.enabled', value: true });
        expect(mocks.writeStationUnitsSetting).toHaveBeenCalledWith(
          true,
          method === 'PUT' ? 'upsert' : 'update',
        );
        expect(mocks.writeAudit).toHaveBeenCalledTimes(1);
        expect(mocks.clearStationUnitsFeatureCache).toHaveBeenCalledTimes(1);
        expect(mocks.publish).toHaveBeenCalledWith(
          'cache_invalidate',
          JSON.stringify({ kind: 'station_units' }),
        );
      },
    );

    it.each(['PUT', 'PATCH'] as const)(
      '%s off answers 409 STATION_UNITS_FEATURE_IN_USE while stations use units and stores nothing',
      async (method) => {
        mocks.writeStationUnitsSetting.mockResolvedValue({
          ok: false,
          reason: 'in_use',
          stationCount: 3,
        });
        const res = await app.inject({
          method,
          url: '/settings/stationUnits.enabled',
          headers: auth,
          payload: { value: false },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ code: 'STATION_UNITS_FEATURE_IN_USE', stationCount: 3 });
        expect(mocks.writeAudit).not.toHaveBeenCalled();
        expect(mocks.clearStationUnitsFeatureCache).not.toHaveBeenCalled();
      },
    );

    it.each([['false'], [0], [null], ['on']])('refuses the non-boolean value %j', async (value) => {
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/stationUnits.enabled',
        headers: auth,
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'stationUnits.enabled must be true or false',
        code: 'VALIDATION_ERROR',
      });
      expect(mocks.writeStationUnitsSetting).not.toHaveBeenCalled();
    });

    it('DELETE answers 400: a delete would turn the setting off past the in-use check', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: '/settings/stationUnits.enabled',
        headers: auth,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'stationUnits.enabled must be true or false',
        code: 'VALIDATION_ERROR',
      });
      expect(rec.deletes).toBe(0);
    });

    it('PATCH of a missing row answers 404', async () => {
      mocks.writeStationUnitsSetting.mockResolvedValue({ ok: false, reason: 'not_found' });
      const res = await app.inject({
        method: 'PATCH',
        url: '/settings/stationUnits.enabled',
        headers: auth,
        payload: { value: true },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  it('keeps the RFID self-service save when the announcement publish fails', async () => {
    setupDbResults([], [{ key: 'portal.rfidSelfServiceEnabled', value: false }]);
    mocks.publish.mockRejectedValueOnce(new Error('redis down'));
    const res = await app.inject({
      method: 'PUT',
      url: '/settings/portal.rfidSelfServiceEnabled',
      headers: auth,
      payload: { value: false },
    });
    expect(res.statusCode).toBe(200);
    expect(mocks.clearDriverRfidSelfServiceCache).toHaveBeenCalledTimes(1);
  });

  describe('AI settings (TC-AI-C-05, TC-AI-C-06)', () => {
    it.each([
      ['ai.rateLimit.userPerMinute', 30],
      ['chatbotAi.effort', 'low'],
      ['supportAi.provider', 'deepseek'],
    ] as const)('PUT %s stores the value and clears the AI settings cache', async (key, value) => {
      setupDbResults([], [{ key, value }]);
      const res = await app.inject({
        method: 'PUT',
        url: `/settings/${key}`,
        headers: auth,
        payload: { value },
      });
      expect(res.statusCode).toBe(200);
      expect(mocks.clearAiSettingsCache).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['opsAi.enabled', true],
      ['opsAi.effort', 'medium'],
      ['aiInsights.cooldownMinutes', 30],
      ['aiInsights.primaryLanguage', 'zh'],
      ['aiWorkers.stuckSessions.enabled', true],
      ['ai.mcp.enabled', true],
      ['ai.mcp.allowedOrigins', ['https://app.example.com']],
      ['ai.budget.siteDailyTokens', 0],
    ] as const)(
      'TC-AI-C-11: PUT %s stores the value and clears the AI settings cache',
      async (key, value) => {
        setupDbResults([], [{ key, value }]);
        const res = await app.inject({
          method: 'PUT',
          url: `/settings/${key}`,
          headers: auth,
          payload: { value },
        });
        expect(res.statusCode).toBe(200);
        expect(rec.values[0]).toEqual({ key, value });
        expect(mocks.clearAiSettingsCache).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['opsAi.enabled', 'true'],
      ['opsAi.provider', 'mistral'],
      ['aiInsights.debounceSeconds', 3601],
      ['aiInsights.primaryLanguage', 'fr'],
      ['aiWorkers.proposalTtlHours', 0],
      ['ai.mcp.allowedOrigins', ['https://app.example.com/path']],
      ['ai.budget.warnPercent', 101],
    ] as const)('TC-AI-C-11: refuses %s = %j and keeps the cache', async (key, value) => {
      const res = await app.inject({
        method: 'PUT',
        url: `/settings/${key}`,
        headers: auth,
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(rec.values).toEqual([]);
      expect(mocks.clearAiSettingsCache).not.toHaveBeenCalled();
    });

    it.each([
      ['driverAi.enabled', true],
      ['driverAi.provider', 'gemini'],
      ['driverAi.model', 'gemini-x'],
      ['driverAi.effort', 'medium'],
      ['driverAi.systemPrompt', 'Be brief.'],
      ['driverAi.maxCasesPerDriverPerDay', 5],
      ['driverAi.feedbackTimeoutHours', 48],
      ['ai.budget.driverDailyTokens', 0],
      ['ai.rateLimit.driverPerMinute', 4],
      ['aiInsights.reservation.enabled', false],
    ] as const)(
      'TC-CFG-04: PUT %s stores the value and clears the AI settings cache',
      async (key, value) => {
        setupDbResults([], [{ key, value }]);
        const res = await app.inject({
          method: 'PUT',
          url: `/settings/${key}`,
          headers: auth,
          payload: { value },
        });
        expect(res.statusCode).toBe(200);
        expect(rec.values[0]).toEqual({ key, value });
        expect(mocks.clearAiSettingsCache).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['driverAi.enabled', 'yes', 'driverAi.enabled must be true or false'],
      ['driverAi.provider', 'mistral', 'driverAi.provider must be one of: (empty), anthropic'],
      ['driverAi.effort', 'max', 'driverAi.effort must be one of: low, medium, high'],
      ['driverAi.maxCasesPerDriverPerDay', 0, 'from 1 to 100'],
      ['driverAi.feedbackTimeoutHours', 169, 'from 1 to 168'],
      ['ai.budget.driverDailyTokens', -1, 'from 0 to 10000000000'],
      ['ai.rateLimit.driverPerMinute', 0, 'from 1 to 1000'],
      ['aiInsights.reservation.enabled', 1, 'must be true or false'],
    ] as const)('TC-CFG-04: refuses %s = %j and keeps the cache', async (key, value, message) => {
      const res = await app.inject({
        method: 'PUT',
        url: `/settings/${key}`,
        headers: auth,
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(res.json().error).toContain(message);
      expect(rec.values).toEqual([]);
      expect(mocks.clearAiSettingsCache).not.toHaveBeenCalled();
    });

    it('stores a limit sent as a numeric string as a number', async () => {
      setupDbResults([], [{ key: 'ai.maxToolCallsPerTurn', value: 30 }]);
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/ai.maxToolCallsPerTurn',
        headers: auth,
        payload: { value: '30' },
      });
      expect(res.statusCode).toBe(200);
      expect(rec.values[0]).toEqual({ key: 'ai.maxToolCallsPerTurn', value: 30 });
    });

    it.each([
      ['chatbotAi.systemPrompt', 'chatbot', 'de'],
      ['supportAi.systemPrompt', 'support', 'zh-TW'],
    ] as const)(
      'PUT %s stores an unchanged built-in prompt as empty',
      async (key, surface, language) => {
        setupDbResults([], [{ key, value: '' }]);
        const res = await app.inject({
          method: 'PUT',
          url: `/settings/${key}`,
          headers: auth,
          payload: { value: `${defaultSystemPrompt(surface, language)}\n` },
        });
        expect(res.statusCode).toBe(200);
        expect(rec.values[0]).toEqual({ key, value: '' });
      },
    );

    it('PUT chatbotAi.systemPrompt keeps a custom prompt', async () => {
      setupDbResults([], [{ key: 'chatbotAi.systemPrompt', value: 'Be brief.' }]);
      await app.inject({
        method: 'PUT',
        url: '/settings/chatbotAi.systemPrompt',
        headers: auth,
        payload: { value: 'Be brief.' },
      });
      expect(rec.values[0]).toEqual({ key: 'chatbotAi.systemPrompt', value: 'Be brief.' });
    });

    it.each([
      'chatbotAi.systemPrompt',
      'supportAi.systemPrompt',
      'opsAi.systemPrompt',
      'driverAi.systemPrompt',
    ])('PUT %s takes 8000 characters as typed and refuses one more', async (key) => {
      const put = (value: string) =>
        app.inject({
          method: 'PUT',
          url: `/settings/${key}`,
          headers: auth,
          payload: { value },
        });
      // Spaces at the end count: they are typed too.
      const tooLong = await put(`${'x'.repeat(7999)}  `);
      expect(tooLong.statusCode).toBe(400);
      expect(tooLong.json()).toEqual({
        error: `${key} must be a text of at most 8000 characters`,
        code: 'VALIDATION_ERROR',
      });
      expect(rec.values).toEqual([]);
      const longest = 'x'.repeat(8000);
      setupDbResults([], [{ key, value: longest }]);
      expect((await put(longest)).statusCode).toBe(200);
      expect(rec.values[0]).toEqual({ key, value: longest });
    });

    // Case 761: pnc.* is written only through PUT /v1/pnc/settings.
    it.each([
      ['pnc.hubject.tokenUrl', 'https://auth.hubject.example/token'],
      ['pnc.hubject.baseUrl', 'https://hubject.example.com'],
      ['pnc.hubject.clientSecretEnc', 'secret'],
      ['pnc.enabled', true],
    ] as const)('refuses %s on the generic route', async (key, value) => {
      const res = await app.inject({
        method: 'PUT',
        url: `/settings/${key}`,
        headers: auth,
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(res.json<{ error: string }>().error).toContain('/v1/pnc/settings');
      expect(rec.values).toEqual([]);
    });

    // Case 760: a base URL change needs a session proof and clears the keys.
    describe('AI base URL', () => {
      const url = 'https://proxy.example.com/v1';
      const putUrl = (payload: Record<string, unknown>) =>
        app.inject({ method: 'PUT', url: '/settings/ai.openai.baseUrl', headers: auth, payload });

      it('refuses a change to an API key and writes nothing', async () => {
        proofState.apiKey = true;
        setupDbResults([]);
        const res = await putUrl({ value: url });
        expect(res.statusCode).toBe(403);
        expect(res.json()).toMatchObject({ code: 'SESSION_REQUIRED' });
        expect(rec.values).toEqual([]);
        expect(rec.updates).toEqual([]);
      });

      it('asks a session for the proof and writes nothing without it', async () => {
        setupDbResults([]);
        const res = await putUrl({ value: url });
        expect(res.statusCode).toBe(400);
        expect(rec.values).toEqual([]);
        expect(rec.updates).toEqual([]);
      });

      it('with the proof, writes the URL and clears the company and personal keys', async () => {
        // before row, stored key, insert returning, key update, chatbot and support updates
        setupDbResults(
          [],
          [{ key: 'ai.openai.apiKeyEnc', value: 'cipher' }],
          [{ key: 'ai.openai.baseUrl', value: url }],
          [],
          [{ userId: 'u1' }],
          [],
        );
        const res = await putUrl({ value: url, proof: { kind: 'password' } });
        expect(res.statusCode).toBe(200);
        expect(rec.values).toEqual([{ key: 'ai.openai.baseUrl', value: url }]);
        expect(rec.updates).toEqual([
          { key: 'settings.key' },
          { name: 'chatbot_ai_configs' },
          { name: 'chatbot_ai_configs' },
        ]);
        expect(mocks.clearAiSettingsCache).toHaveBeenCalled();
      });

      it('keeps the keys and needs no proof for an unchanged URL', async () => {
        proofState.apiKey = true;
        setupDbResults(
          [{ key: 'ai.openai.baseUrl', value: url }],
          [{ key: 'ai.openai.baseUrl', value: url }],
        );
        const res = await putUrl({ value: url });
        expect(res.statusCode).toBe(200);
        expect(rec.updates).toEqual([]);
      });
    });

    it.each([
      ['https://10.0.0.5'],
      ['http://api.example.com'],
      ['https://user:pass@api.example.com'],
      ['https://localhost:4010'],
    ])('refuses the base URL %s with AI_BASE_URL_INVALID', async (url) => {
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/ai.anthropic.baseUrl',
        headers: auth,
        payload: { value: url },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'AI_BASE_URL_INVALID' });
      expect(rec.values).toEqual([]);
      expect(mocks.clearAiSettingsCache).not.toHaveBeenCalled();
    });

    it.each([
      ['chatbotAi.temperature', '0.5', 'chatbotAi.effort'],
      ['supportAi.topK', '10', 'supportAi.effort'],
      ['chatbotAi.apiKeyEnc', 'sk-old', 'ai.<provider>.apiKeyEnc'],
    ])('refuses the removed key %s and names its replacement', async (key, value, replacement) => {
      const res = await app.inject({
        method: 'PUT',
        url: `/settings/${key}`,
        headers: auth,
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: `${key} was removed, use ${replacement}`,
        code: 'VALIDATION_ERROR',
      });
      expect(rec.values).toEqual([]);
    });

    it.each([
      ['chatbotAi.provider', 'mistral', 'must be one of'],
      ['supportAi.effort', 'max', 'must be one of: low, medium, high'],
      ['supportAi.tone', 'sarcastic', 'must be one of'],
      ['ai.maxToolCallsPerTurn', 0, 'must be a whole number from 1 to 100'],
      ['chatbotAi.enabled', 'yes', 'must be true or false'],
    ] as const)('refuses %s = %s', async (key, value, message) => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/settings/${key}`,
        headers: auth,
        payload: { value },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(res.json().error).toContain(message);
    });
  });

  describe('webhook allowed private hosts', () => {
    it('stores a valid host list and clears the webhook settings cache', async () => {
      const hosts = ['10.0.0.5', 'hooks.internal'];
      setupDbResults([], [{ key: HOSTS_KEY, value: hosts }]);
      const res = await app.inject({
        method: 'PUT',
        url: `/settings/${HOSTS_KEY}`,
        headers: auth,
        payload: { value: hosts },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ key: HOSTS_KEY, value: hosts });
      expect(rec.values[0]).toEqual({ key: HOSTS_KEY, value: hosts });
      expect(mocks.clearWebhookSettingsCache).toHaveBeenCalled();
    });

    it('refuses a host with a scheme', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: `/settings/${HOSTS_KEY}`,
        headers: auth,
        payload: { value: ['https://10.0.0.5'] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(res.json().error).toContain(HOSTS_KEY);
      expect(rec.values).toEqual([]);
    });
  });

  describe('notification settings invalidation', () => {
    it('broadcasts a notification settings invalidation for system.timezone', async () => {
      setupDbResults([], [{ key: 'system.timezone', value: 'Europe/Berlin' }]);
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/system.timezone',
        headers: auth,
        payload: { value: 'Europe/Berlin' },
      });
      expect(res.statusCode).toBe(200);
      expect(mocks.clearNotificationSettingsCache).toHaveBeenCalled();
      expect(mocks.publish).toHaveBeenCalledWith(
        'cache_invalidate',
        JSON.stringify({ kind: 'notification_settings' }),
      );
    });

    it('still saves when the broadcast fails', async () => {
      mocks.publish.mockRejectedValue(new Error('redis down'));
      setupDbResults([], [{ key: 'twilio.fromNumber', value: 'mail.example.com' }]);
      const res = await app.inject({
        method: 'PUT',
        url: '/settings/twilio.fromNumber',
        headers: auth,
        payload: { value: 'mail.example.com' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ key: 'twilio.fromNumber', value: 'mail.example.com' });
    });

    it('does not broadcast for unrelated keys', async () => {
      setupDbResults([], [{ key: 'support.enabled', value: true }]);
      await app.inject({
        method: 'PUT',
        url: '/settings/support.enabled',
        headers: auth,
        payload: { value: true },
      });
      expect(mocks.publish).not.toHaveBeenCalled();
    });
  });

  it('PATCH answers 500 when the provider check fails for another reason', async () => {
    mocks.assertWritable.mockRejectedValue(new Error('db down'));
    const res = await app.inject({
      method: 'PATCH',
      url: '/settings/payments.provider',
      headers: auth,
      payload: { value: 'stripe' },
    });
    expect(res.statusCode).toBe(500);
    expect(state.index).toBe(0);
  });

  it('PUT /settings/s3 audits only the S3 values that changed', async () => {
    setupDbResults([
      { key: 's3.bucket', value: 'b1' },
      { key: 's3.region', value: 'us-east-1' },
      { key: 's3.accessKeyIdEnc', value: 'encrypted-value' },
    ]);
    const res = await app.inject({
      method: 'PUT',
      url: '/settings/s3',
      headers: auth,
      payload: { bucket: 'b1', region: 'eu-west-1', accessKeyId: 'AK', secretAccessKey: 'SK' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true });
    expect(mocks.clearObjectStorageCache).toHaveBeenCalled();
    const audited = mocks.writeAudit.mock.calls.map(
      (c) => (c[1] as { entityId: string; before: unknown }).entityId,
    );
    expect(audited.sort()).toEqual(['s3.region', 's3.secretAccessKeyEnc']);
    const regionAudit = mocks.writeAudit.mock.calls.find(
      (c) => (c[1] as { entityId: string }).entityId === 's3.region',
    )?.[1] as { before: unknown; after: unknown };
    expect(regionAudit.before).toEqual({ key: 's3.region', value: 'us-east-1' });
    expect(regionAudit.after).toEqual({ key: 's3.region', value: 'eu-west-1' });
  });

  it('PUT /settings/s3 audits the provider and endpoint when switching to S3-compatible', async () => {
    setupDbResults([
      { key: 's3.bucket', value: 'b1' },
      { key: 's3.region', value: 'us-east-1' },
      { key: 's3.accessKeyIdEnc', value: 'encrypted-value' },
      { key: 's3.secretAccessKeyEnc', value: 'encrypted-value' },
    ]);
    const res = await app.inject({
      method: 'PUT',
      url: '/settings/s3',
      headers: auth,
      payload: {
        proof: { kind: 'password', password: 'current-password' },
        provider: 's3-compatible',
        endpoint: 'https://storage.example.com',
        bucket: 'b1',
        region: 'us-east-1',
        accessKeyId: 'AK',
        secretAccessKey: 'SK',
      },
    });
    expect(res.statusCode).toBe(200);
    const audited = mocks.writeAudit.mock.calls.map((c) => (c[1] as { entityId: string }).entityId);
    expect(audited.sort()).toEqual(['s3.endpoint', 's3.provider']);
  });
});
