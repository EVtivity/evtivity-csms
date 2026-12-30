// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Opens every tab and sub tab of the Settings page as a person who may only read, and fails when
// a field there can be changed. The same walk as an administrator finds fields on every tab, so
// a tab that shows nothing here cannot pass as locked.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { DATA_RETENTION_KEYS, DATA_RETENTION_SETTINGS } from '@evtivity/lib/data-retention';

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const AI_SURFACE = { prompt: 'Prompt', fixedRules: 'Rules' };

/** The replies whose shape a form needs. */
const REPLIES: Record<string, unknown> = {
  '/v1/settings': {},
  '/v1/pnc/settings': {},
  '/v1/sso/settings': { 'sso.enabled': true, 'sso.provider': 'okta' },
  '/v1/security/settings': {
    mfa: { emailEnabled: true, totpEnabled: true, smsEnabled: false },
    roleNames: ['admin', 'operator'],
    emailConfigured: true,
    smsConfigured: true,
    recaptchaStatus: 'off',
    passwordPolicy: {
      minLength: 12,
      requireUppercase: true,
      requireLowercase: true,
      requireNumber: true,
      requireSymbol: false,
    },
    sessionLifetimes: {
      operatorAccessMinutes: 60,
      operatorRefreshDays: 30,
      driverAccessMinutes: 60,
      driverRefreshDays: 30,
    },
  },
  '/v1/ai/alerts': { providers: [], companyBudget: null },
  '/v1/users/me/mfa': {
    mfaEnabled: false,
    mfaMethod: null,
    availableMethods: [],
    factorProofKinds: ['password'],
  },
  '/v1/settings/payments': {
    provider: 'none',
    preAuthAmountCents: 0,
    platformFeePercent: 0,
    simulated: { resultMode: 'sync', asyncDelaySeconds: 0, randomFailureRate: 0 },
    providers: [],
  },
  '/v1/settings/stripe': {
    publishableKey: null,
    secretKey: null,
    secretKeyConfigured: false,
    webhookSecret: null,
    webhookSecretConfigured: false,
    connectWebhookSecret: null,
    connectWebhookSecretConfigured: false,
  },
  '/v1/settings/adyen': {
    merchantAccount: null,
    environment: 'test',
    liveUrlPrefix: null,
    liveRegion: 'eu',
    clientKey: null,
    webhookUsername: null,
    authorisationAdjustment: false,
    apiKey: null,
    apiKeyConfigured: false,
    hmacKey: null,
    hmacKeyConfigured: false,
    hmacKeyPreviousConfigured: false,
    webhookPassword: null,
    webhookPasswordConfigured: false,
    webhookUrlPath: '/v1/webhooks/adyen',
  },
  '/v1/settings/payment-terminals': {
    simulatedAvailable: true,
    webhookPath: '/v1/webhooks/idtech',
    idtech: {
      enabled: false,
      verified: false,
      environment: 'sandbox',
      merchantId: '',
      apiKey: null,
      apiKeyConfigured: false,
      apiSecret: null,
      apiSecretConfigured: false,
      webhookSecret: null,
      webhookSecretConfigured: false,
    },
  },
  '/v1/settings/sim-providers': {
    hologram: { enabled: false, orgId: '', apiKey: null, apiKeyConfigured: false },
    '1nce': {
      enabled: false,
      clientId: '',
      clientSecret: null,
      clientSecretConfigured: false,
    },
    retentionDays: 90,
    fetchDays: 7,
    stationSignalEnabled: true,
    signalAlertBelowDbm: null,
    ocpp16SignalKeys: [],
    signalGoodDbm: -85,
    signalFairDbm: -100,
  },
  '/v1/settings/data-retention': Object.fromEntries(
    DATA_RETENTION_KEYS.map((key) => [key, DATA_RETENTION_SETTINGS[key].defaultDays]),
  ),
  '/v1/settings/ai/insights-scope': { mode: 'all', sites: [], stationsWithoutSite: 0 },
  '/v1/settings/ai/defaults': {
    language: 'en',
    chatbot: AI_SURFACE,
    support: AI_SURFACE,
    ops: AI_SURFACE,
    driver: AI_SURFACE,
    providers: [],
  },
  '/v1/pnc/settings/local-ca': {
    configured: false,
    createdAt: null,
    cpoSubCa: false,
    certificates: [],
  },
  '/v1/portal/features': {},
};

/** Parts that show figures or lists only: they say that they did not load. */
const NO_REPLY = [
  '/v1/ai/usage',
  '/v1/settings/charger-server-roots',
  '/v1/settings/stripe/',
  '/v1/settings/adyen/',
];

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    api: {
      get: (url: string) => {
        const path = url.split('?')[0] ?? '';
        if (path in REPLIES) return Promise.resolve(REPLIES[path]);
        if (NO_REPLY.some((part) => path.startsWith(part))) {
          return Promise.reject(new actual.ApiError(500, {}));
        }
        // An empty list in both reply shapes: a page ({ data, total }) and a bare array.
        return Promise.resolve(Object.assign([], { data: [], total: 0 }));
      },
      post: () => Promise.resolve({}),
      put: () => Promise.resolve({}),
      patch: () => Promise.resolve({}),
      delete: () => Promise.resolve({}),
    },
  };
});

import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';
import { SETTINGS_TABS, type SettingsTabId } from '@/navigation/settings-tabs';
import { Settings } from '../Settings';

/** Lists of records with a page and a write permission of their own, not forms of settings. */
const RECORD_TABS: readonly SettingsTabId[] = [
  'content',
  'apiKeys',
  'firmware',
  'configuration',
  'conformance',
  'history',
];

const FORM_TABS = SETTINGS_TABS.map((tab) => tab.id).filter((id) => !RECORD_TABS.includes(id));

/** Fields that only choose what the page shows. */
const VIEW_FIELDS = ['station-message-template-language', 'ai-usage-month'];

const FIELDS = [
  'input:not([type="hidden"]):not([type="file"]):not([readonly])',
  'textarea:not([readonly])',
  'select',
  '[role="switch"]',
  '[contenteditable="true"]',
].join(',');

function enabledFields(): string[] {
  return [...document.querySelectorAll<HTMLElement>(FIELDS)]
    .filter((field) => !(field as HTMLInputElement).disabled)
    .filter((field) => field.closest('fieldset[disabled]') == null)
    .map((field) => (field.id !== '' ? field.id : (field.getAttribute('aria-label') ?? 'unnamed')))
    .filter((name) => !VIEW_FIELDS.some((view) => name.startsWith(view)) && !/search/i.test(name));
}

async function settled(client: QueryClient): Promise<void> {
  await waitFor(() => {
    expect(client.isFetching()).toBe(0);
  });
  // A page that crashed renders nothing and would hide its fields.
  expect(document.querySelector('h1')).not.toBeNull();
}

function tabKey(tab: HTMLElement): string {
  return tab.textContent.trim();
}

/** The enabled fields of a tab and of every tab inside it, as `<sub tab>: <field>`. */
async function fieldsOf(tab: SettingsTabId, permissions: string[]): Promise<string[]> {
  useAuth.setState({
    role: 'Auditors',
    permissions,
    hasAllSiteAccess: true,
    accessScope: 'sites',
    fleetIds: [],
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/settings?tab=${tab}`]}>
        <Settings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await settled(client);
  const pageTabs = document.querySelector('[role="tablist"]');
  const found = enabledFields().map((field) => `${tab}: ${field}`);
  const visited = new Set<string>();
  for (;;) {
    // The last one first: the tabs inside a sub tab come before the next sub tab.
    const next = screen
      .getAllByRole('tab')
      .filter((el) => pageTabs?.contains(el) !== true && !visited.has(tabKey(el)))
      .pop();
    if (next == null) return found;
    const name = tabKey(next);
    visited.add(name);
    fireEvent.click(next);
    await settled(client);
    found.push(...enabledFields().map((field) => `${name}: ${field}`));
  }
}

afterEach(cleanup);

describe('the settings forms of a person who may only read', () => {
  const readOnly = permissionCatalog.all().filter((p) => p.endsWith(':read'));

  it.each(FORM_TABS)('locks every field of the %s tab', async (tab) => {
    expect(await fieldsOf(tab, readOnly)).toEqual([]);
  });

  it.each(FORM_TABS)('leaves the %s tab open to an administrator', async (tab) => {
    expect((await fieldsOf(tab, permissionCatalog.all())).length).toBeGreaterThan(0);
  });
});
