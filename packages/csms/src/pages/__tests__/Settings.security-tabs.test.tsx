// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router';

const { perms } = vi.hoisted(() => {
  // jsdom has no matchMedia; the theme store reads it on import.
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return { perms: { list: ['settings.security:read', 'settings.security:write'] as string[] } };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: vi.fn().mockResolvedValue({}) } };
});

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    useAuth: (select: (s: { permissions: string[] }) => unknown) =>
      select({ permissions: perms.list }),
    useHasAllSiteAccess: () => true,
  };
});

vi.mock('@/hooks/use-qr-icon', () => ({ useQrIcon: () => ({ svgDataUri: undefined }) }));
vi.mock('@/components/SystemInfoDialog', () => ({ SystemInfoDialog: () => null }));
vi.mock('@/components/settings/SecurityRecaptchaSettings', () => ({
  SecurityRecaptchaSettings: () => <div data-testid="recaptcha-panel" />,
}));
vi.mock('@/components/settings/SecurityMfaSettings', () => ({
  SecurityMfaSettings: () => <div data-testid="mfa-panel" />,
}));
vi.mock('@/components/settings/SecuritySsoSettings', () => ({
  SecuritySsoSettings: () => <div data-testid="sso-panel" />,
}));
vi.mock('@/components/settings/SecurityPasswordSessionSettings', () => ({
  SecurityPasswordSessionSettings: ({ canWrite }: { canWrite: boolean }) => (
    <div data-testid="passwords-panel" data-can-write={String(canWrite)} />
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

import { Settings } from '../Settings';

afterEach(() => {
  cleanup();
  perms.list = ['settings.security:read', 'settings.security:write'];
});

function Address(): React.JSX.Element {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{`${pathname}${search}`}</output>;
}

function renderAt(url: string): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Settings />
        <Address />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Settings security sub-tabs', () => {
  it('opens Passwords and Sessions from its deep link', () => {
    renderAt('/settings?tab=security&sub=passwords');
    expect(screen.getByRole('tab', { name: 'settings.passwordSessions.tab' })).toBeTruthy();
    expect(screen.getByTestId('passwords-panel').getAttribute('data-can-write')).toBe('true');
    expect(screen.queryByTestId('recaptcha-panel')).toBeNull();
  });

  it('keeps the existing sub-tab ids', async () => {
    renderAt('/settings?tab=security&sub=sso');
    expect(await screen.findByTestId('sso-panel')).toBeTruthy();
  });

  it('falls back to the first sub-tab for an unknown id', async () => {
    renderAt('/settings?tab=security&sub=nope');
    expect(await screen.findByTestId('recaptcha-panel')).toBeTruthy();
  });

  it('names other tabs in its introduction only to a person who has them', () => {
    renderAt('/settings?tab=security&sub=passwords');
    expect(screen.getByText('settings.subtitleLimited')).toBeTruthy();
    cleanup();
    perms.list = ['system', 'payment', 'integrations', 'security', 'apiKeys'].map(
      (area) => `settings.${area}:read`,
    );
    renderAt('/settings?tab=security&sub=passwords');
    expect(screen.getByText('settings.subtitle')).toBeTruthy();
  });

  it('opens it read-only without the write permission', () => {
    perms.list = ['settings.security:read'];
    renderAt('/settings?tab=security&sub=passwords');
    expect(screen.getByTestId('passwords-panel').getAttribute('data-can-write')).toBe('false');
  });

  it('opens the first tab, also in the address, for a tab this person does not have', async () => {
    perms.list = ['settings.security:read'];
    renderAt('/settings?tab=integrations');
    expect(await screen.findByTestId('recaptcha-panel')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('address').textContent).toBe('/settings');
    });
    cleanup();
    renderAt('/settings?tab=security&sub=passwords');
    expect(screen.getByTestId('address').textContent).toBe('/settings?tab=security&sub=passwords');
  });
});
