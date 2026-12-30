// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const { avatarState, reservations } = vi.hoisted(() => {
  const state: { value: unknown } = { value: null };
  return { avatarState: state, reservations: { enabled: true, open: 0, asked: 0 } };
});

vi.mock('@/lib/api', () => ({
  api: {
    get: vi.fn((url: string) => {
      if (url === '/v1/portal/driver/avatar') return Promise.resolve({ avatar: avatarState.value });
      if (url.endsWith('unread-count')) return Promise.resolve({ count: 0 });
      if (url === '/v1/portal/features') {
        return Promise.resolve({ reservationEnabled: reservations.enabled, supportEnabled: true });
      }
      if (url.startsWith('/v1/portal/reservations')) {
        reservations.asked += 1;
        return Promise.resolve({ data: [], total: reservations.open });
      }
      return Promise.resolve([]);
    }),
  },
}));
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: unknown) => unknown) =>
    select({ driver: { firstName: 'Ana', lastName: 'Lee', emailVerified: true } }),
}));
vi.mock('@/hooks/use-portal-events', () => ({ usePortalEvents: () => undefined }));
vi.mock('../AuthBranding', () => ({
  useAuthBranding: () => ({ companyName: null, companyLogo: null }),
}));
vi.mock('../NotificationDrawer', () => ({ NotificationDrawer: () => null }));

import { Layout } from '../Layout';

function renderLayout(path = '/'): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Layout />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('Portal header avatar', () => {
  it("shows the driver's avatar in the account button once one is set", async () => {
    avatarState.value = {
      kind: 'generated',
      style: 'avataaars',
      seed: 'abc',
      options: { topVariant: 'bob' },
      updatedAt: null,
    };
    renderLayout();
    const account = await screen.findByLabelText('nav.account', { selector: 'button' });
    const img = await screen.findByAltText('account.avatarAlt');
    expect(account.contains(img)).toBe(true);
    expect(img.getAttribute('src')?.startsWith('data:image/svg+xml')).toBe(true);
  });

  it('shows the initials without an avatar', async () => {
    avatarState.value = null;
    renderLayout();
    const account = await screen.findByLabelText('nav.account', { selector: 'button' });
    expect(account.textContent).toBe('AL');
  });

  it('keeps Account marked on the pages reached from it', () => {
    avatarState.value = null;
    const tab = () => document.querySelector('nav a[href="/account"]')?.className ?? '';
    for (const path of ['/support/new', '/payment-methods', '/rfid-cards', '/vehicles']) {
      renderLayout(path);
      expect(tab(), path).toContain('text-link');
      cleanup();
    }
    renderLayout('/start');
    expect(tab()).toContain('text-muted-foreground');
  });
});

describe('Reservations entry', () => {
  const entry = (): Element | null => document.querySelector('nav a[href="/reservations"]');

  afterEach(() => {
    Object.assign(reservations, { enabled: true, open: 0, asked: 0 });
  });

  it('shows while reservations are on, without asking for open ones', async () => {
    renderLayout();
    await screen.findByLabelText('nav.account', { selector: 'button' });
    expect(entry()).not.toBeNull();
    expect(reservations.asked).toBe(0);
  });

  it.each([
    [0, false],
    [1, true],
  ])('with reservations off and %i open ones, shown is %s', async (open, shown) => {
    Object.assign(reservations, { enabled: false, open });
    renderLayout();
    await waitFor(() => {
      expect(reservations.asked).toBe(1);
      expect(entry() != null).toBe(shown);
    });
  });
});
