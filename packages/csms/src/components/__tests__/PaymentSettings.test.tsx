// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, postMock, putMock, toastMock, permission } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  putMock: vi.fn(),
  toastMock: vi.fn(),
  permission: {
    canWrite: true,
    canWriteProvider: true,
    canReadSystem: true,
    hasAllSiteAccess: true,
  },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  const field = (err: unknown, key: string): unknown =>
    err instanceof ApiError && err.body != null
      ? (err.body as Record<string, unknown>)[key]
      : undefined;
  return {
    api: { get: getMock, post: postMock, put: putMock },
    ApiError,
    getApiErrorCode: (err: unknown) => {
      const code = field(err, 'code');
      return typeof code === 'string' ? code : null;
    },
    getApiErrorFieldDetails: (err: unknown) =>
      (field(err, 'details') as Record<string, string> | undefined) ?? {},
  };
});

vi.mock('@/lib/config', () => ({ API_BASE_URL: 'https://api.example.com' }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    // canWrite: payments:write (site configs) and settings.system:*. canWriteProvider:
    // settings.payment:write (Stripe, Adyen and the provider selection).
    // canReadSystem: settings.system:read.
    useHasPermission: (perm: string) =>
      perm === 'settings.payment:write'
        ? permission.canWriteProvider
        : perm === 'settings.system:read'
          ? permission.canReadSystem
          : permission.canWrite,
    useHasAllSiteAccess: () => permission.hasAllSiteAccess,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/hooks/use-company-currency', () => ({
  useCompanyCurrency: () => ({ currency: 'USD', isError: false, refetch: vi.fn() }),
}));
vi.mock('../settings/AdyenSettings', () => ({ AdyenSettings: () => <div>adyen-tab</div> }));
vi.mock('../settings/PaymentTerminalSettings', () => ({
  PaymentTerminalSettings: () => <div>terminals-tab</div>,
}));
vi.mock('../settings/PaymentProviderSettings', () => ({
  PaymentProviderSettings: () => <div>general-tab</div>,
}));
vi.mock('../settings/PrepaidSettings', () => ({ PrepaidSettings: () => <div>prepaid-card</div> }));
vi.mock('../settings/InvoiceSettings', () => ({ InvoiceSettings: () => <div>invoice-card</div> }));
vi.mock('../settings/InvoiceSellerSettings', () => ({
  InvoiceSellerSettings: () => <div>seller-card</div>,
}));
vi.mock('../settings/InvoicePaymentSettings', () => ({
  InvoicePaymentSettings: () => <div>invoice-payment-card</div>,
}));
vi.mock('../invoice-template/InvoiceTemplatesCard', () => ({
  InvoiceTemplatesCard: () => <div>templates-card</div>,
}));
vi.mock('../settings/SitePayoutAccountCard', () => ({
  SitePayoutAccountCard: ({ siteId }: { siteId: string }) => <div>payout-card:{siteId}</div>,
}));

import { ApiError } from '@/lib/api';
import { PaymentSettings } from '../settings/PaymentSettings';

function asInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) throw new Error('not an input');
  return element;
}

// The tabs measure themselves; jsdom has no ResizeObserver.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

const STRIPE_URL = 'https://api.example.com/v1/webhooks/payments/stripe';

const ENDPOINTS = [
  {
    id: 'we_1',
    url: STRIPE_URL,
    scope: 'platform',
    enabledEvents: ['charge.refunded'],
    apiVersion: '2026-09-30.endive',
    active: true,
  },
  {
    id: 'we_2',
    url: STRIPE_URL,
    scope: 'connect',
    enabledEvents: ['account.updated'],
    apiVersion: '2026-09-30.endive',
    active: true,
  },
];

const WEBHOOK_GET_PREFIX = '/v1/settings/stripe/webhook?url=';

/** GET /v1/settings/stripe for a user with settings.system:read (secrets returned). */
const STRIPE_SETTINGS_WITH_SECRETS = {
  publishableKey: 'pk_test_1',
  secretKey: 'sk_test_stored',
  secretKeyConfigured: true,
  webhookSecret: 'whsec_stored',
  webhookSecretConfigured: true,
  connectWebhookSecret: null,
  connectWebhookSecretConfigured: false,
};

/** The same settings for a user without settings.system:read (secrets withheld). */
const STRIPE_SETTINGS_HIDDEN = {
  ...STRIPE_SETTINGS_WITH_SECRETS,
  secretKey: null,
  webhookSecret: null,
};

let stripeSettings: Record<string, unknown> = STRIPE_SETTINGS_WITH_SECRETS;

const SITE_CONFIG = {
  id: 1,
  siteId: 'sit_1',
  payoutAccountId: 'acct_site_1',
  preAuthAmountCents: 5000,
  platformFeePercent: null,
  isEnabled: true,
};

let siteConfig: Record<string, unknown> | null = SITE_CONFIG;

const WALLET_DOMAIN_PATH = '/v1/settings/stripe/payment-method-domain';

let walletDomain: Record<string, unknown> = {
  portalUrl: 'https://portal.example.com',
  domain: 'portal.example.com',
  registration: null,
};

/** The hold on the General tab. */
let companyHoldCents = 3750;

function mockGets(
  webhook: (url: string) => Promise<unknown> = () => Promise.resolve(webhookSetup()),
): void {
  getMock.mockImplementation((url: string) => {
    if (url === '/v1/settings/stripe') return Promise.resolve(stripeSettings);
    if (url === '/v1/settings/payments') {
      return Promise.resolve({ preAuthAmountCents: companyHoldCents });
    }
    if (url === WALLET_DOMAIN_PATH) return Promise.resolve(walletDomain);
    if (url.startsWith(WEBHOOK_GET_PREFIX)) {
      return webhook(decodeURIComponent(url.slice(WEBHOOK_GET_PREFIX.length)));
    }
    if (url.startsWith('/v1/sites?')) {
      return Promise.resolve({ data: [{ id: 'sit_1', name: 'Main Street' }], total: 1 });
    }
    if (url === '/v1/sites/payment-configs')
      return Promise.resolve(siteConfig == null ? [] : [siteConfig]);
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function webhookSetup(endpoints = ENDPOINTS): Record<string, unknown> {
  return {
    endpoints,
    platformSecretConfigured: true,
    connectSecretConfigured: false,
    events: {
      platform: ['payment_intent.payment_failed', 'charge.refunded', 'charge.dispute.created'],
      connect: ['account.updated'],
    },
    apiVersion: '2026-09-30.endive',
  };
}

function renderSettings(
  path = '/settings?sub=stripe',
  settings?: Record<string, unknown>,
): QueryClient {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <PaymentSettings settings={settings} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

async function stripeForm(): Promise<HTMLFormElement> {
  const input = await screen.findByLabelText('settings.stripePublishableKey');
  const form = input.closest('form');
  if (form == null) throw new Error('form not found');
  return form;
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
  postMock.mockReset();
  putMock.mockReset();
  toastMock.mockReset();
  permission.canWrite = true;
  permission.canWriteProvider = true;
  permission.canReadSystem = true;
  permission.hasAllSiteAccess = true;
  stripeSettings = STRIPE_SETTINGS_WITH_SECRETS;
  siteConfig = SITE_CONFIG;
  companyHoldCents = 3750;
  walletDomain = {
    portalUrl: 'https://portal.example.com',
    domain: 'portal.example.com',
    registration: null,
  };
});

describe('Site Configurations while the sites are read', () => {
  it.each(['/v1/sites?', '/v1/sites/payment-configs'])(
    'says that it loads, then the error with Retry, and never that there is no site: %s',
    async (path) => {
      mockGets();
      const answer = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
      let fail: ((err: Error) => void) | null = null;
      let broken = true;
      getMock.mockImplementation((url: string) =>
        broken && url.startsWith(path)
          ? new Promise((_resolve, reject) => {
              fail = reject;
            })
          : answer(url),
      );
      renderSettings('/settings?sub=siteConfigs');
      await waitFor(() => {
        expect(fail).not.toBeNull();
      });
      expect(screen.getAllByLabelText('common.loading').length).toBeGreaterThan(0);
      expect(screen.queryByText('settings.siteConfigsNoSites')).toBeNull();
      (fail as unknown as (err: Error) => void)(new Error('down'));
      const retry = await screen.findByRole('button', { name: 'common.retry' });
      expect(screen.queryByText('settings.siteConfigsNoSites')).toBeNull();
      broken = false;
      fireEvent.click(retry);
      expect(await screen.findByText('Main Street')).toBeTruthy();
    },
  );
});

describe('PaymentSettings sub-tabs', () => {
  it('opens the General tab by default', async () => {
    mockGets();
    renderSettings('/settings');
    expect(await screen.findByText('general-tab')).toBeTruthy();
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(tabs).toEqual([
      'paymentProviders.general.tab',
      'settings.prepaidSettings',
      'settings.webPayments.tab',
      'settings.invoiceSettings',
      'settings.paymentSubTabStripe',
      'settings.paymentSubTabAdyen',
      'settings.paymentSubTabTerminals',
      'settings.paymentSubTabSiteConfigs',
    ]);
  });

  it('keeps the prepaid and invoice cards off the General tab', async () => {
    mockGets();
    renderSettings('/settings');
    expect(await screen.findByText('general-tab')).toBeTruthy();
    expect(screen.queryByText('prepaid-card')).toBeNull();
    expect(screen.queryByText('invoice-card')).toBeNull();
    expect(screen.queryByText('templates-card')).toBeNull();
  });

  it('shows the prepaid card alone on the Prepaid Cards tab', async () => {
    mockGets();
    renderSettings('/settings?sub=prepaid');
    expect(await screen.findByText('prepaid-card')).toBeTruthy();
    expect(screen.queryByText('invoice-card')).toBeNull();
    expect(screen.queryByText('general-tab')).toBeNull();
  });

  it('shows the invoice settings and the templates together on the Invoices tab', async () => {
    mockGets();
    renderSettings('/settings?sub=invoices');
    expect(await screen.findByText('invoice-card')).toBeTruthy();
    expect(screen.getByText('templates-card')).toBeTruthy();
    expect(screen.queryByText('prepaid-card')).toBeNull();
  });

  it('shows the templates first, then the invoice, seller and payment cards on the Invoices tab', async () => {
    mockGets();
    renderSettings('/settings?sub=invoices');
    const order = [
      await screen.findByText('templates-card'),
      screen.getByText('invoice-card'),
      screen.getByText('seller-card'),
      screen.getByText('invoice-payment-card'),
    ];
    for (let i = 1; i < order.length; i++) {
      const prev = order[i - 1];
      const next = order[i];
      if (prev === undefined || next === undefined) throw new Error('missing card');
      expect(prev.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('keeps the invoice seller and payment cards off the other tabs', async () => {
    mockGets();
    renderSettings('/settings?sub=prepaid');
    expect(await screen.findByText('prepaid-card')).toBeTruthy();
    expect(screen.queryByText('seller-card')).toBeNull();
    expect(screen.queryByText('invoice-payment-card')).toBeNull();
  });

  it('hides the invoice seller and payment cards from a site-restricted user', async () => {
    permission.hasAllSiteAccess = false;
    mockGets();
    renderSettings('/settings?sub=invoices');
    expect(await screen.findByText('invoice-card')).toBeTruthy();
    expect(screen.queryByText('seller-card')).toBeNull();
    expect(screen.queryByText('invoice-payment-card')).toBeNull();
  });

  it('hides the invoice seller and payment cards without settings.system:read', async () => {
    permission.canReadSystem = false;
    mockGets();
    renderSettings('/settings?sub=invoices');
    expect(await screen.findByText('templates-card')).toBeTruthy();
    expect(screen.queryByText('invoice-card')).toBeNull();
    expect(screen.queryByText('seller-card')).toBeNull();
    expect(screen.queryByText('invoice-payment-card')).toBeNull();
  });

  it('opens the Payment Terminals tab from its link', async () => {
    mockGets();
    renderSettings('/settings?sub=terminals');
    expect(await screen.findByText('terminals-tab')).toBeTruthy();
  });

  it('hides the provider, Stripe and Adyen settings from a site-restricted user', async () => {
    permission.hasAllSiteAccess = false;
    mockGets();
    renderSettings('/settings');
    expect(await screen.findByText('settings.paymentSubTabSiteConfigs')).toBeTruthy();
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    // The prepaid and invoice tabs stay, read-only, for a user who can read system settings.
    expect(tabs).toEqual([
      'settings.prepaidSettings',
      'settings.invoiceSettings',
      'settings.paymentSubTabSiteConfigs',
    ]);
    expect(screen.getByText('prepaid-card')).toBeTruthy();
    expect(screen.queryByText('general-tab')).toBeNull();
    expect(screen.queryByText('adyen-tab')).toBeNull();
    expect(screen.queryByText('terminals-tab')).toBeNull();
    expect(getMock).not.toHaveBeenCalledWith('/v1/settings/stripe');
  });

  it('has no pre-auth amount or platform fee on the Stripe tab', async () => {
    mockGets();
    putMock.mockResolvedValue({ success: true });
    renderSettings();
    const publishable = asInput(await screen.findByLabelText('settings.stripePublishableKey'));
    await waitFor(() => {
      expect(publishable.value).toBe('pk_test_1');
    });
    fireEvent.change(publishable, { target: { value: 'pk_test_2' } });
    expect(screen.queryByLabelText(/preAuth/i)).toBeNull();
    expect(screen.queryByLabelText(/platformFee/i)).toBeNull();
    fireEvent.submit(await stripeForm());

    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/settings/stripe', { publishableKey: 'pk_test_2' });
    });
  });
});

describe('PaymentSettings Stripe tab', () => {
  it('prefills the webhook URL with the new path and lists the endpoints', async () => {
    mockGets();
    renderSettings();
    const url = asInput(await screen.findByLabelText('settings.stripeWebhookUrl'));
    expect(url.value).toBe(STRIPE_URL);
    expect(await screen.findByText('settings.webhookScopes.connect')).toBeTruthy();
    expect(screen.getByText('account.updated')).toBeTruthy();
    expect(screen.queryByTestId('other-webhook-endpoints')).toBeNull();
  });

  it('says which events the webhook at this URL lacks, and only then', async () => {
    mockGets();
    renderSettings();
    expect(await screen.findByText('settings.stripeWebhookMissingEvents')).toBeDefined();
    cleanup();

    const all = ENDPOINTS.map((e) => (e.scope === 'platform' ? { ...e, enabledEvents: ['*'] } : e));
    for (const endpoints of [all, []]) {
      mockGets(() => Promise.resolve(webhookSetup(endpoints)));
      renderSettings();
      await screen.findByText('settings.stripeWebhookPlatformSecret');
      expect(screen.queryByText('settings.stripeWebhookMissingEvents')).toBeNull();
      cleanup();
    }
  });

  it.each([
    ['secret key', { secretKey: null, secretKeyConfigured: false }],
    ['publishable key', { publishableKey: null }],
  ])('does not query the webhook setup before the Stripe %s is stored', async (_, missing) => {
    // The API would answer 400 PAYMENT_PROVIDER_NOT_CONFIGURED.
    stripeSettings = { ...STRIPE_SETTINGS_WITH_SECRETS, ...missing };
    mockGets();
    renderSettings();
    expect(await screen.findByText('settings.stripeWebhookNotConfigured')).toBeTruthy();
    expect(getMock.mock.calls.some(([url]) => String(url).startsWith(WEBHOOK_GET_PREFIX))).toBe(
      false,
    );
  });

  it("lists other EVtivity deployments' endpoints apart", async () => {
    const otherUrl = 'https://dev.example.com/v1/webhooks/payments/stripe';
    mockGets(() =>
      Promise.resolve({
        ...webhookSetup([]),
        otherEndpoints: [{ ...ENDPOINTS[0], id: 'we_other', url: otherUrl }],
      }),
    );
    renderSettings();
    const other = await screen.findByTestId('other-webhook-endpoints');
    expect(other.textContent).toContain('settings.webhookOtherEndpoints');
    expect(other.textContent).toContain('settings.webhookOtherEndpointsHint');
    expect(other.textContent).toContain(otherUrl);
    expect(screen.getByText('settings.stripeWebhookNoEndpoints')).toBeTruthy();
  });

  it('opens the replace dialog on 409 and retries with replace: true', async () => {
    mockGets();
    postMock
      .mockRejectedValueOnce(
        new ApiError(409, { code: 'PAYMENT_WEBHOOK_EXISTS', endpoints: ENDPOINTS }),
      )
      .mockResolvedValueOnce({ endpoints: ENDPOINTS });
    renderSettings();
    await screen.findByLabelText('settings.stripeWebhookUrl');

    fireEvent.click(screen.getByRole('button', { name: /settings\.stripeWebhookCreate/ }));
    expect(await screen.findByText('settings.stripeWebhookReplaceBody')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /settings\.webhookReplaceConfirm/ }));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(2);
    });
    expect(postMock).toHaveBeenNthCalledWith(1, '/v1/settings/stripe/webhook', {
      url: STRIPE_URL,
      replace: false,
    });
    expect(postMock).toHaveBeenNthCalledWith(2, '/v1/settings/stripe/webhook', {
      url: STRIPE_URL,
      replace: true,
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'settings.stripeWebhookCreated' }),
      );
    });
  });

  it('sends the edited tunnel URL', async () => {
    mockGets();
    postMock.mockResolvedValue({ endpoints: ENDPOINTS });
    renderSettings();
    const url = await screen.findByLabelText('settings.stripeWebhookUrl');
    fireEvent.change(url, {
      target: { value: 'https://tunnel.trycloudflare.com/v1/webhooks/payments/stripe' },
    });
    fireEvent.click(screen.getByRole('button', { name: /settings\.stripeWebhookCreate/ }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/settings/stripe/webhook', {
        url: 'https://tunnel.trycloudflare.com/v1/webhooks/payments/stripe',
        replace: false,
      });
    });
  });

  describe('split by the URL in the field', () => {
    const TUNNEL_URL = 'https://tunnel.trycloudflare.com/v1/webhooks/payments/stripe';
    const TUNNEL_ENDPOINTS = ENDPOINTS.map((endpoint) => ({
      ...endpoint,
      id: `${endpoint.id}_tunnel`,
      url: TUNNEL_URL,
    }));

    function mockSplit(): void {
      mockGets((url) =>
        Promise.resolve(
          url === TUNNEL_URL
            ? { ...webhookSetup(TUNNEL_ENDPOINTS), otherEndpoints: ENDPOINTS }
            : { ...webhookSetup(ENDPOINTS), otherEndpoints: TUNNEL_ENDPOINTS },
        ),
      );
    }

    function webhookGets(url: string): number {
      const path = `${WEBHOOK_GET_PREFIX}${encodeURIComponent(url)}`;
      return getMock.mock.calls.filter(([called]) => called === path).length;
    }

    it('lists the webhooks at the edited URL as this deployment, after the typing pauses', async () => {
      mockSplit();
      renderSettings();
      const url = await screen.findByLabelText('settings.stripeWebhookUrl');
      const other = await screen.findByTestId('other-webhook-endpoints');
      expect(other.textContent).toContain(TUNNEL_URL);

      fireEvent.change(url, { target: { value: 'https://tunnel.trycloudflare.com' } });
      fireEvent.change(url, { target: { value: TUNNEL_URL } });
      // The last result stays on screen while the field changes.
      expect(webhookGets(TUNNEL_URL)).toBe(0);
      expect(screen.getByTestId('other-webhook-endpoints').textContent).toContain(TUNNEL_URL);

      await waitFor(
        () => {
          expect(screen.getByTestId('other-webhook-endpoints').textContent).toContain(STRIPE_URL);
        },
        { timeout: 2000 },
      );
      expect(screen.getByTestId('other-webhook-endpoints').textContent).not.toContain(TUNNEL_URL);
      expect(webhookGets(TUNNEL_URL)).toBe(1);
      // The partial value was never queried.
      expect(
        getMock.mock.calls.filter(([called]) =>
          String(called).endsWith(encodeURIComponent('https://tunnel.trycloudflare.com')),
        ),
      ).toHaveLength(0);
    });

    it('does not query an invalid URL and keeps the last list', async () => {
      mockSplit();
      renderSettings();
      const url = await screen.findByLabelText('settings.stripeWebhookUrl');
      await screen.findByTestId('other-webhook-endpoints');
      const callsBefore = getMock.mock.calls.length;
      for (const value of [
        `${TUNNEL_URL}?x=1`,
        'https://tunnel.trycloudflare.com/v1/webhooks/payments/adyen',
        'https://user:pass@tunnel.trycloudflare.com/v1/webhooks/payments/stripe',
        'ftp://tunnel.trycloudflare.com/v1/webhooks/payments/stripe',
      ]) {
        fireEvent.change(url, { target: { value } });
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(getMock.mock.calls.length).toBe(callsBefore);
      expect(screen.getByTestId('other-webhook-endpoints').textContent).toContain(TUNNEL_URL);
    });

    it('queries an http URL, which the lookup accepts, but Create still refuses it', async () => {
      const httpUrl = 'http://localhost:7102/v1/webhooks/payments/stripe';
      mockSplit();
      renderSettings();
      const url = await screen.findByLabelText('settings.stripeWebhookUrl');
      await screen.findByTestId('other-webhook-endpoints');
      fireEvent.change(url, { target: { value: httpUrl } });
      await waitFor(
        () => {
          expect(webhookGets(httpUrl)).toBe(1);
        },
        { timeout: 2000 },
      );
      fireEvent.click(screen.getByRole('button', { name: /settings\.stripeWebhookCreate/ }));
      expect(await screen.findByText('settings.webhookUrlInvalid')).toBeTruthy();
      expect(postMock).not.toHaveBeenCalled();
    });

    it('Create moves the list to the field URL at once, matching the replace dialog', async () => {
      mockSplit();
      postMock.mockRejectedValueOnce(
        new ApiError(409, {
          code: 'PAYMENT_WEBHOOK_EXISTS',
          endpoints: TUNNEL_ENDPOINTS,
          otherEndpoints: ENDPOINTS,
        }),
      );
      renderSettings();
      const url = await screen.findByLabelText('settings.stripeWebhookUrl');
      await screen.findByTestId('other-webhook-endpoints');
      fireEvent.change(url, { target: { value: TUNNEL_URL } });
      fireEvent.click(screen.getByRole('button', { name: /settings\.stripeWebhookCreate/ }));

      // No wait for the typing pause: the list follows the submitted URL now.
      await waitFor(
        () => {
          expect(webhookGets(TUNNEL_URL)).toBe(1);
        },
        { timeout: 300 },
      );
      expect(await screen.findByText('settings.stripeWebhookReplaceBody')).toBeTruthy();
      expect(postMock).toHaveBeenCalledWith('/v1/settings/stripe/webhook', {
        url: TUNNEL_URL,
        replace: false,
      });
      await waitFor(() => {
        expect(screen.getByTestId('other-webhook-endpoints').textContent).toContain(STRIPE_URL);
      });
    });
  });

  it('shows the provider message when Stripe refuses the registration', async () => {
    mockGets();
    postMock.mockRejectedValue(
      new ApiError(400, {
        code: 'PAYMENT_PROVIDER_PERMISSION_MISSING',
        permission: 'Webhook Endpoints: write',
      }),
    );
    renderSettings();
    await screen.findByLabelText('settings.stripeWebhookUrl');
    fireEvent.click(screen.getByRole('button', { name: /settings\.stripeWebhookCreate/ }));
    expect(await screen.findByText(/Webhook Endpoints: write/)).toBeTruthy();
  });

  it('says why the Stripe connection test failed', async () => {
    mockGets();
    postMock.mockRejectedValue(
      new ApiError(400, {
        code: 'PAYMENT_PROVIDER_CONNECTION_FAILED',
        error: 'Invalid API Key provided',
      }),
    );
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'settings.stripeTestConnection' }));
    expect(await screen.findByText(/Invalid API Key provided/)).toBeTruthy();
  });

  it('names no missing key when both are stored and Stripe is not configured', async () => {
    mockGets(() => Promise.reject(new ApiError(400, { code: 'PAYMENT_PROVIDER_NOT_CONFIGURED' })));
    renderSettings();
    expect(await screen.findByText('errors.PAYMENT_PROVIDER_NOT_CONFIGURED')).toBeTruthy();
    expect(screen.queryByText('settings.stripeWebhookNotConfigured')).toBeNull();
  });

  it('shows the manual setup with the events, API version and stripe listen command', async () => {
    mockGets();
    renderSettings();
    await screen.findByText('settings.webhookScopes.connect');
    fireEvent.click(screen.getByRole('button', { name: 'settings.stripeWebhookManual' }));
    const manual = await screen.findByTestId('stripe-webhook-manual');
    expect(manual.textContent).toContain(
      `stripe listen --forward-to ${STRIPE_URL} --forward-connect-to ${STRIPE_URL}`,
    );
  });

  it('shows the stored secrets behind the eye toggle', async () => {
    mockGets();
    renderSettings();
    const secretKey = await screen.findByLabelText('settings.stripeSecretKey');
    if (!(secretKey instanceof HTMLInputElement)) throw new Error('not an input');
    await waitFor(() => {
      expect(secretKey.value).toBe('sk_test_stored');
    });
    expect(secretKey.type).toBe('password');
  });

  it('saves a changed Connect secret, clears an emptied secret, and omits unchanged ones', async () => {
    mockGets();
    putMock.mockResolvedValue({ success: true });
    renderSettings();
    const webhookSecret = await screen.findByLabelText('settings.stripeWebhookSecret');
    await waitFor(() => {
      expect((webhookSecret as HTMLInputElement).value).toBe('whsec_stored');
    });
    fireEvent.change(screen.getByLabelText('settings.stripeConnectWebhookSecret'), {
      target: { value: 'whsec_connect' },
    });
    fireEvent.change(webhookSecret, { target: { value: '' } });
    fireEvent.submit(await stripeForm());

    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    const body = putMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).toMatchObject({ connectWebhookSecret: 'whsec_connect', webhookSecret: '' });
    expect(body).not.toHaveProperty('secretKey');
  });

  describe('without settings.system:read (secrets withheld by the API)', () => {
    async function hiddenSecretKey(): Promise<HTMLInputElement> {
      const input = asInput(await screen.findByLabelText('settings.stripeSecretKey'));
      await waitFor(() => {
        expect(input.placeholder).toBe('settings.secretStoredPlaceholder');
      });
      return input;
    }

    it('shows the stored state with an empty field', async () => {
      stripeSettings = STRIPE_SETTINGS_HIDDEN;
      mockGets();
      renderSettings();
      const secretKey = await hiddenSecretKey();
      expect(secretKey.value).toBe('');
      expect(asInput(screen.getByLabelText('settings.stripeWebhookSecret')).value).toBe('');
      // Two stored secrets are hidden; the unset Connect secret keeps its hint.
      expect(screen.getAllByText('settings.secretStoredHint')).toHaveLength(2);
      expect(screen.getByText('settings.stripeConnectWebhookSecretHint')).toBeTruthy();
      expect(screen.queryByText('settings.stripeSecretKeyHint')).toBeNull();
    });

    it('keeps a hidden secret when its field is left empty', async () => {
      stripeSettings = STRIPE_SETTINGS_HIDDEN;
      mockGets();
      putMock.mockResolvedValue({ success: true });
      renderSettings();
      await hiddenSecretKey();
      fireEvent.change(screen.getByLabelText('settings.stripePublishableKey'), {
        target: { value: 'pk_test_2' },
      });
      fireEvent.submit(await stripeForm());

      await waitFor(() => {
        expect(putMock).toHaveBeenCalledWith('/v1/settings/stripe', {
          publishableKey: 'pk_test_2',
        });
      });
    });

    it('replaces a hidden secret with a typed value', async () => {
      stripeSettings = STRIPE_SETTINGS_HIDDEN;
      mockGets();
      putMock.mockResolvedValue({ success: true });
      renderSettings();
      const secretKey = await hiddenSecretKey();
      fireEvent.change(secretKey, { target: { value: ' sk_test_new ' } });
      fireEvent.submit(await stripeForm());

      await waitFor(() => {
        expect(putMock).toHaveBeenCalledTimes(1);
      });
      const body = putMock.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(body).toMatchObject({ secretKey: 'sk_test_new' });
      expect(body).not.toHaveProperty('webhookSecret');
      expect(body).not.toHaveProperty('connectWebhookSecret');
    });

    it('clears a hidden secret only through Remove, and Keep it undoes the remove', async () => {
      stripeSettings = STRIPE_SETTINGS_HIDDEN;
      mockGets();
      putMock.mockResolvedValue({ success: true });
      renderSettings();
      const secretKey = await hiddenSecretKey();
      const [removeSecretKey, removeWebhookSecret] = screen.getAllByRole('button', {
        name: 'settings.secretRemove',
      });
      if (removeSecretKey == null || removeWebhookSecret == null) throw new Error('no remove');
      fireEvent.click(removeSecretKey);
      expect(secretKey.disabled).toBe(true);
      expect(screen.getByText('settings.secretRemovePending')).toBeTruthy();
      fireEvent.click(removeWebhookSecret);
      const undoWebhookSecret = screen.getAllByRole('button', {
        name: 'settings.secretRemoveUndo',
      })[1];
      if (undoWebhookSecret == null) throw new Error('no undo');
      fireEvent.click(undoWebhookSecret);
      fireEvent.submit(await stripeForm());

      await waitFor(() => {
        expect(putMock).toHaveBeenCalledTimes(1);
      });
      const body = putMock.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(body).toMatchObject({ secretKey: '' });
      expect(body).not.toHaveProperty('webhookSecret');
    });

    it('has no Remove without settings.payment:write', async () => {
      stripeSettings = STRIPE_SETTINGS_HIDDEN;
      permission.canWriteProvider = false;
      mockGets();
      renderSettings();
      await hiddenSecretKey();
      expect(screen.queryByRole('button', { name: 'settings.secretRemove' })).toBeNull();
    });
  });

  it('hides the Stripe write controls with payments:write but without settings.payment:write', async () => {
    permission.canWriteProvider = false;
    mockGets();
    renderSettings();
    await stripeForm();
    expect(screen.queryByRole('button', { name: /settings\.stripeWebhookCreate/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'settings.stripeTestConnection' })).toBeNull();
    expect(screen.queryByRole('button', { name: /common\.save/ })).toBeNull();
  });

  it('has an Adyen tab', async () => {
    mockGets();
    renderSettings('/settings?sub=adyen');
    expect(await screen.findByText('adyen-tab')).toBeTruthy();
  });

  it('shows the payout account card for the selected site', async () => {
    mockGets();
    renderSettings('/settings?sub=siteConfigs');
    fireEvent.click(await screen.findByText('Main Street'));
    expect(await screen.findByText('payout-card:sit_1')).toBeTruthy();
  });

  it('reads and sends the site connected account as payoutAccountId', async () => {
    mockGets();
    putMock.mockResolvedValue({});
    renderSettings('/settings?sub=siteConfigs');
    fireEvent.click(await screen.findByText('Main Street'));
    const input = asInput(await screen.findByLabelText('payments.connectedAccountId'));
    await waitFor(() => {
      expect(input.value).toBe('acct_site_1');
    });

    fireEvent.change(input, { target: { value: 'acct_site_2' } });
    const form = input.closest('form');
    if (form == null) throw new Error('form not found');
    fireEvent.submit(form);

    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith(
        '/v1/sites/sit_1/payment-config',
        expect.objectContaining({ payoutAccountId: 'acct_site_2' }),
      );
    });
    const body = putMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('stripeConnectedAccountId');
    // Only the switch turns payments on or off.
    expect(body).not.toHaveProperty('isEnabled');
  });
});

describe('the hold a site without payment settings of its own starts with', () => {
  const HOLD = 'settings.stripePreAuthAmount';
  async function openHold(settings?: Record<string, unknown>): Promise<HTMLInputElement> {
    renderSettings('/settings?sub=siteConfigs', settings);
    fireEvent.click(await screen.findByText('Main Street'));
    return asInput(await screen.findByLabelText(HOLD));
  }

  it('is the hold of the company, and the first save stores it', async () => {
    siteConfig = null;
    mockGets();
    putMock.mockResolvedValue({});
    const hold = await openHold();
    await waitFor(() => {
      expect(hold.value).toBe('37.50');
    });
    fireEvent.change(screen.getByLabelText('payments.connectedAccountId'), {
      target: { value: 'acct_first' },
    });
    fireEvent.submit(hold.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/sites/sit_1/payment-config', {
        create: true,
        payoutAccountId: 'acct_first',
        preAuthAmountCents: 3750,
        platformFeePercent: null,
      });
    });
  });

  it('comes from the settings for someone who may not read the payment provider settings', async () => {
    siteConfig = null;
    permission.hasAllSiteAccess = false;
    mockGets();
    const hold = await openHold({ 'payments.preAuthAmountCents': 4200 });
    await waitFor(() => {
      expect(hold.value).toBe('42.00');
    });
    expect(getMock).not.toHaveBeenCalledWith('/v1/settings/payments');
  });

  it.each([undefined, {}, { 'payments.preAuthAmountCents': 'many' }])(
    'is empty and asked for when the hold of the company cannot be read: %o',
    async (settings) => {
      siteConfig = null;
      permission.hasAllSiteAccess = false;
      mockGets();
      const hold = await openHold(settings);
      expect(hold.value).toBe('');
      fireEvent.change(screen.getByLabelText('payments.connectedAccountId'), {
        target: { value: 'acct_first' },
      });
      fireEvent.submit(hold.closest('form') as HTMLFormElement);
      expect(await screen.findByText('validation.required')).toBeTruthy();
      expect(putMock).not.toHaveBeenCalled();
    },
  );

  it('keeps what another person saved first, and what was typed here', async () => {
    siteConfig = null;
    mockGets();
    const hold = await openHold();
    await waitFor(() => {
      expect(hold.value).toBe('37.50');
    });
    putMock.mockImplementationOnce(() => {
      siteConfig = {
        ...SITE_CONFIG,
        payoutAccountId: 'acct_other',
        preAuthAmountCents: 12000,
        platformFeePercent: null,
      };
      return Promise.reject(
        new ApiError(409, { code: 'SITE_PAYMENT_CONFIG_EXISTS', error: 'Another person saved' }),
      );
    });
    const fee = asInput(screen.getByLabelText('settings.sitePlatformFeeOverride'));
    fireEvent.change(fee, { target: { value: '3' } });
    fireEvent.submit(hold.closest('form') as HTMLFormElement);
    // The mocked t knows no text of the code, so the message of the API shows, without the
    // sentence that nothing was saved.
    expect(await screen.findByText('Another person saved')).toBeTruthy();
    await waitFor(() => {
      expect(hold.value).toBe('120.00');
    });
    expect(asInput(screen.getByLabelText('payments.connectedAccountId')).value).toBe('acct_other');
    expect(fee.value).toBe('3');
    // The next save changes the fee alone.
    putMock.mockResolvedValue({});
    fireEvent.submit(hold.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(putMock).toHaveBeenLastCalledWith('/v1/sites/sit_1/payment-config', {
        platformFeePercent: 3,
      });
    });
  });

  it('never replaces the stored hold of a site', async () => {
    siteConfig = { ...SITE_CONFIG, preAuthAmountCents: 12000 };
    mockGets();
    const hold = await openHold({ 'payments.preAuthAmountCents': 4200 });
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/settings/payments');
    });
    expect(hold.value).toBe('120.00');
  });
});

describe("PaymentSettings switch of a site's own payment settings", () => {
  const NOTES = [
    'settings.siteOwnPaymentsOff',
    'settings.siteOwnPaymentsNone',
    'settings.siteOwnPaymentsStarted',
  ];
  const shown = (): string[] => NOTES.filter((note) => screen.queryByText(note) != null);
  async function openSite(): Promise<HTMLInputElement> {
    renderSettings('/settings?sub=siteConfigs');
    fireEvent.click(await screen.findByText('Main Street'));
    expect(screen.getByText('settings.siteOwnPaymentsHelp')).toBeTruthy();
    const input = asInput(await screen.findByLabelText('payments.connectedAccountId'));
    return input;
  }

  it('says that the values are not used while the switch is off, and nothing while it is on', async () => {
    siteConfig = { ...SITE_CONFIG, isEnabled: false };
    mockGets();
    await openSite();
    await waitFor(() => {
      expect(shown()).toEqual(['settings.siteOwnPaymentsOff']);
    });
    cleanup();
    siteConfig = { ...SITE_CONFIG, isEnabled: true };
    await openSite();
    await waitFor(() => {
      expect(
        screen
          .getByRole('switch', { name: 'settings.sitePaymentsEnabled' })
          .getAttribute('aria-checked'),
      ).toBe('true');
    });
    expect(shown()).toEqual([]);
  });

  it('says before and after the first save that it turns the own settings on', async () => {
    siteConfig = null;
    mockGets();
    putMock.mockImplementation(() => {
      siteConfig = { ...SITE_CONFIG, payoutAccountId: 'acct_first' };
      return Promise.resolve({});
    });
    const input = await openSite();
    await waitFor(() => {
      expect(shown()).toEqual(['settings.siteOwnPaymentsNone']);
    });
    fireEvent.change(input, { target: { value: 'acct_first' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(shown()).toEqual(['settings.siteOwnPaymentsStarted']);
    });
    fireEvent.change(input, { target: { value: 'acct_second' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(await screen.findByText('settings.siteOwnPaymentsSaved')).toBeTruthy();
    expect(shown()).toEqual([]);
  });

  it('says that the site was not saved, and why', async () => {
    mockGets();
    putMock.mockRejectedValue(new ApiError(400, { error: 'The account does not exist' }));
    const input = await openSite();
    await waitFor(() => {
      expect(input.value).not.toBe('');
    });
    fireEvent.change(input, { target: { value: 'acct_wrong' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(
      await screen.findByText('settings.siteOwnPaymentsSaveFailed The account does not exist'),
    ).toBeTruthy();
  });

  it('says what is missing to a user with access to some sites who may read none of it', () => {
    permission.hasAllSiteAccess = false;
    permission.canReadSystem = false;
    permission.canWrite = false;
    mockGets();
    renderSettings('/settings?sub=siteConfigs');
    expect(screen.getByText('settings.paymentNothingToRead')).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
  });
});

describe('PaymentSettings settings reload', () => {
  async function reload(client: QueryClient, url: string, queryKey: unknown[]): Promise<void> {
    const calls = getMock.mock.calls.filter(([u]) => u === url).length;
    await client.invalidateQueries({ queryKey });
    await waitFor(() => {
      expect(getMock.mock.calls.filter(([u]) => u === url).length).toBe(calls + 1);
    });
  }

  async function publishableKey(): Promise<HTMLInputElement> {
    const input = asInput(await screen.findByLabelText('settings.stripePublishableKey'));
    await waitFor(() => {
      expect(input.value).not.toBe('');
    });
    return input;
  }

  async function connectedAccount(): Promise<HTMLInputElement> {
    fireEvent.click(await screen.findByText('Main Street'));
    const input = asInput(await screen.findByLabelText('payments.connectedAccountId'));
    await waitFor(() => {
      expect(input.value).toBe('acct_site_1');
    });
    return input;
  }

  it('keeps unsaved Stripe edits when the settings reload, takes them while clean', async () => {
    mockGets();
    const client = renderSettings();
    const input = await publishableKey();
    stripeSettings = { ...STRIPE_SETTINGS_WITH_SECRETS, publishableKey: 'pk_test_reloaded' };
    await reload(client, '/v1/settings/stripe', ['stripe-settings']);
    expect(input.value).toBe('pk_test_reloaded');
    fireEvent.change(input, { target: { value: 'pk_test_edit' } });
    stripeSettings = { ...STRIPE_SETTINGS_WITH_SECRETS, publishableKey: 'pk_test_other' };
    await reload(client, '/v1/settings/stripe', ['stripe-settings']);
    expect(input.value).toBe('pk_test_edit');
    expect(screen.getByText('settings.unsavedChanges')).toBeTruthy();
  });

  it('takes the stored Stripe values after its own save', async () => {
    mockGets();
    putMock.mockImplementation(() => {
      stripeSettings = { ...STRIPE_SETTINGS_WITH_SECRETS, publishableKey: 'pk_test_saved' };
      return Promise.resolve({ success: true });
    });
    const client = renderSettings();
    const input = await publishableKey();
    fireEvent.change(input, { target: { value: '  pk_test_saved  ' } });
    fireEvent.submit(await stripeForm());
    await waitFor(() => {
      expect(input.value).toBe('pk_test_saved');
    });
    expect(screen.queryByText('settings.unsavedChanges')).toBeNull();
    stripeSettings = { ...STRIPE_SETTINGS_WITH_SECRETS, publishableKey: 'pk_test_later' };
    await reload(client, '/v1/settings/stripe', ['stripe-settings']);
    expect(input.value).toBe('pk_test_later');
  });

  it('keeps unsaved site config edits when the config reloads, takes them while clean', async () => {
    mockGets();
    const client = renderSettings('/settings?sub=siteConfigs');
    const input = await connectedAccount();
    const url = '/v1/sites/payment-configs';
    siteConfig = { ...SITE_CONFIG, payoutAccountId: 'acct_reloaded' };
    await reload(client, url, ['all-payment-configs']);
    expect(input.value).toBe('acct_reloaded');
    fireEvent.change(input, { target: { value: 'acct_edit' } });
    siteConfig = { ...SITE_CONFIG, payoutAccountId: 'acct_other' };
    await reload(client, url, ['all-payment-configs']);
    expect(input.value).toBe('acct_edit');
  });

  it('keeps the stored site values when a later read fails, never the values of a new site', async () => {
    siteConfig = { ...SITE_CONFIG, preAuthAmountCents: 12000 };
    mockGets();
    const client = renderSettings('/settings?sub=siteConfigs');
    const input = await connectedAccount();
    const answer = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
    getMock.mockImplementation((url: string) =>
      url.includes('payment-config') ? Promise.reject(new Error('500')) : answer(url),
    );
    await client.invalidateQueries();
    expect(input.value).toBe('acct_site_1');
    expect(asInput(screen.getByLabelText('settings.stripePreAuthAmount')).value).toBe('120.00');
  });

  it('takes the stored site config after its own save', async () => {
    mockGets();
    putMock.mockImplementation(() => {
      siteConfig = { ...SITE_CONFIG, preAuthAmountCents: 6000 };
      return Promise.resolve({});
    });
    const client = renderSettings('/settings?sub=siteConfigs');
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const input = await connectedAccount();
    const preAuth = asInput(screen.getByLabelText('settings.stripePreAuthAmount'));
    fireEvent.change(preAuth, { target: { value: '60' } });
    const form = input.closest('form');
    if (form == null) throw new Error('form not found');
    fireEvent.submit(form);
    await waitFor(() => {
      expect(preAuth.value).toBe('60.00');
    });
    // The Payout Account card above the form reads its account again.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sites', 'sit_1', 'payout-account'] });
  });
});

describe('PaymentSettings Apple Pay and Google Pay', () => {
  const REGISTRATION = {
    id: 'pmd_1',
    domain: 'portal.example.com',
    enabled: true,
    applePay: { status: 'inactive', errorMessage: 'The domain did not answer over https.' },
    googlePay: { status: 'active', errorMessage: null },
  };

  it('registers the portal domain and shows the wallet states', async () => {
    mockGets();
    postMock.mockResolvedValue({ ...walletDomain, registration: REGISTRATION });
    renderSettings();
    expect(await screen.findByText('settings.stripeWalletDomainNotRegistered')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /settings\.stripeWalletDomainRegister/ }));

    expect(await screen.findByText('The domain did not answer over https.')).toBeTruthy();
    expect(postMock).toHaveBeenCalledWith(WALLET_DOMAIN_PATH, {});
    expect(screen.getByText('settings.stripeWalletInactive')).toBeTruthy();
    expect(screen.getByText('settings.stripeWalletActive')).toBeTruthy();
    expect(screen.getByRole('button', { name: /settings\.stripeWalletDomainCheck/ })).toBeTruthy();
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'settings.stripeWalletDomainRegistered' }),
    );
  });

  it('explains a PORTAL_URL Stripe cannot verify and offers no button', async () => {
    walletDomain = { portalUrl: 'http://localhost:7101', domain: null, registration: null };
    mockGets();
    renderSettings();
    expect(await screen.findByText('settings.stripeWalletDomainUnusable')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /settings\.stripeWalletDomainRegister/ }),
    ).toBeNull();
  });

  it('shows the missing permission when Stripe refuses the registration', async () => {
    mockGets();
    postMock.mockRejectedValue(
      new ApiError(400, {
        code: 'PAYMENT_PROVIDER_PERMISSION_MISSING',
        permission: 'Payment Method Domains: write',
      }),
    );
    renderSettings();
    fireEvent.click(
      await screen.findByRole('button', { name: /settings\.stripeWalletDomainRegister/ }),
    );
    expect(await screen.findByText(/Payment Method Domains: write/)).toBeTruthy();
  });
});
