// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { perms, getMock } = vi.hoisted(() => {
  // jsdom has no matchMedia; the theme store reads it on import.
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return {
    getMock: vi.fn().mockResolvedValue({}),
    perms: { list: ['settings.system:read', 'settings.system:write'] as string[] },
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock } };
});

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    useAuth: (select: (s: { permissions: string[] }) => unknown) =>
      select({ permissions: perms.list }),
    useHasPermission: (permission: string) => hasPermission(perms.list, permission),
    useHasAllSiteAccess: () => true,
  };
});

vi.mock('@/hooks/use-qr-icon', () => ({ useQrIcon: () => ({ svgDataUri: undefined }) }));
vi.mock('@/components/SystemInfoDialog', () => ({ SystemInfoDialog: () => null }));
vi.mock('@/components/settings/CompanySettings', () => ({
  CompanySettings: () => <div data-testid="company-panel" />,
}));
vi.mock('@/components/settings/PdfBrandingSettings', () => ({
  PdfBrandingSettings: () => <div data-testid="pdf-branding-panel" />,
}));
vi.mock('@/components/settings/InvoiceSellerSettings', () => ({
  InvoiceSellerSettings: () => <div data-testid="invoice-seller-panel" />,
}));
vi.mock('@/components/settings/InvoicePaymentSettings', () => ({
  InvoicePaymentSettings: () => <div data-testid="invoice-payment-panel" />,
}));
vi.mock('@/components/settings/UpdateCheckSettings', () => ({
  UpdateCheckSettings: ({ canWrite }: { canWrite: boolean }) => (
    <div data-testid="update-check-panel" data-can-write={String(canWrite)} />
  ),
}));

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

import { hasPermission } from '@evtivity/lib/permissions';
import { Settings } from '../Settings';

afterEach(() => {
  cleanup();
  perms.list = ['settings.system:read', 'settings.system:write'];
});

function renderAt(url: string): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Settings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Settings System tab', () => {
  it('shows no form with default values before the stored ones arrive', async () => {
    let answer: (value: unknown) => void = () => undefined;
    getMock.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderAt('/settings?tab=company');
    expect(screen.queryByTestId('company-panel')).toBeNull();
    answer({});
    expect(await screen.findByTestId('company-panel')).toBeTruthy();
    getMock.mockResolvedValue({});
  });

  it('shows the Update Check card on the System tab', async () => {
    renderAt('/settings?tab=system');
    expect(screen.getByRole('tab', { name: 'settings.systemTab' })).toBeTruthy();
    expect((await screen.findByTestId('update-check-panel')).getAttribute('data-can-write')).toBe(
      'true',
    );
  });

  it('no longer shows the Update Check card on Company Info', async () => {
    renderAt('/settings?tab=company');
    expect(await screen.findByTestId('company-panel')).toBeTruthy();
    expect(screen.queryByTestId('update-check-panel')).toBeNull();
  });

  it('opens it read-only without settings.system:write', async () => {
    perms.list = ['settings.system:read'];
    renderAt('/settings?tab=system');
    expect((await screen.findByTestId('update-check-panel')).getAttribute('data-can-write')).toBe(
      'false',
    );
  });

  it.each([
    ['notification', ['settings.notification:read']],
    ['integrations', ['settings.integrations:read']],
    ['smart-charging', ['settings.smartCharging:read', 'smartCharging:read']],
    ['ai', ['settings.ai:read']],
  ])('names the missing permission on the %s tab, without Retry', async (tab, permissions) => {
    perms.list = permissions;
    getMock.mockClear();
    getMock.mockResolvedValue({ data: [], total: 0 });
    renderAt(`/settings?tab=${tab}`);
    expect(await screen.findByTestId('missing-permission')).toBeTruthy();
    expect(screen.queryByText('common.loadError')).toBeNull();
    expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull();
    expect(getMock.mock.calls.map(([url]) => String(url))).not.toContain('/v1/settings');
    getMock.mockResolvedValue({});
  });

  it('names what the history leaves out for a person who may not read it', async () => {
    perms.list = ['audit:read', 'legalDocuments:read'];
    getMock.mockResolvedValue({ data: [], total: 0 });
    renderAt('/settings?tab=history');
    expect(await screen.findAllByTestId('missing-permission')).toHaveLength(2);
    getMock.mockResolvedValue({});
  });

  it('offers System Information only with settings.system:read', () => {
    renderAt('/settings?tab=system');
    expect(screen.getByRole('button', { name: 'systemInfo.button' })).toBeTruthy();
    cleanup();
    perms.list = ['settings.payment:read'];
    // The payment settings never answer: this test is about the button only.
    getMock.mockReturnValue(new Promise(() => undefined));
    renderAt('/settings?tab=payment');
    expect(screen.queryByRole('button', { name: 'systemInfo.button' })).toBeNull();
    getMock.mockResolvedValue({});
  });

  it('opens the first tab of the person for a tab it does not have', async () => {
    renderAt('/settings?tab=payment');
    expect(await screen.findByTestId('company-panel')).toBeTruthy();
    cleanup();
    renderAt('/settings?tab=nope');
    expect(await screen.findByTestId('company-panel')).toBeTruthy();
  });

  it('opens Payment on its Invoices tab with settings.invoiceTemplates:read alone', async () => {
    perms.list = ['settings.invoiceTemplates:read'];
    getMock.mockClear();
    renderAt('/settings');
    const tab = await screen.findByRole('tab', { name: 'settings.invoiceSettings' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('tab', { name: 'settings.paymentSubTabStripe' })).toBeNull();
    const asked = getMock.mock.calls.map(([url]) => String(url));
    expect(asked).not.toContain('/v1/settings/stripe');
    expect(asked).not.toContain('/v1/settings/payments');
  });

  it('hides the System tab without settings.system:read', () => {
    perms.list = ['settings.security:read'];
    renderAt('/settings?tab=system');
    expect(screen.queryByRole('tab', { name: 'settings.systemTab' })).toBeNull();
    expect(screen.queryByTestId('update-check-panel')).toBeNull();
  });
});

describe('Settings Company tab', () => {
  it('keeps PDF Branding and leaves the invoice seller and payment cards to Payment', async () => {
    renderAt('/settings?tab=company');
    expect(await screen.findByTestId('company-panel')).toBeTruthy();
    expect(screen.getByTestId('pdf-branding-panel')).toBeTruthy();
    expect(screen.queryByTestId('invoice-seller-panel')).toBeNull();
    expect(screen.queryByTestId('invoice-payment-panel')).toBeNull();
  });

  it('opens the Payment tab with settings.payment:read alone and asks for no other setting', async () => {
    perms.list = ['settings.payment:read'];
    getMock.mockClear();
    getMock.mockReturnValue(new Promise(() => undefined));
    renderAt('/settings?tab=payment');
    expect(await screen.findByRole('tab', { name: 'paymentProviders.general.tab' })).toBeTruthy();
    const asked = getMock.mock.calls.map(([url]) => String(url));
    expect(asked).toContain('/v1/settings/payments');
    expect(asked).not.toContain('/v1/settings');
    expect(asked.some((url) => url.startsWith('/v1/sites'))).toBe(false);
    for (const name of [
      'settings.prepaidSettings',
      'settings.invoiceSettings',
      'settings.paymentSubTabSiteConfigs',
    ]) {
      expect(screen.queryByRole('tab', { name })).toBeNull();
    }
    getMock.mockResolvedValue({});
  });
});
