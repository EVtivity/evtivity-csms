// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return { api: { get: h.get, post: h.post }, ApiError };
});
vi.mock('@/lib/timezone', () => ({ useDriverTimezone: () => 'UTC' }));
vi.mock('@/components/AuthBranding', () => ({
  AuthBranding: () => null,
  AuthFooter: () => null,
  useAuthBranding: () => ({ companyName: null, companyLogo: null, branding: undefined }),
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      key.startsWith('errors.')
        ? `translated:${key}`
        : opts == null || key.startsWith('validation.')
          ? key
          : `${key}:${Object.values(opts).map(String).join(',')}`,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

import { ApiError } from '@/lib/api';
import { JoinFleet } from '../JoinFleet';

const TOKEN = 'a'.repeat(64);
const PASSWORD = 'Correct-Horse-42';

function view(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'inv_1',
    fleetName: 'Northwind Vans',
    companyName: 'Northwind Logistics',
    operatorName: 'EV Network',
    inviterName: 'Fleet Lead',
    expiresAt: '2026-12-08T10:00:00.000Z',
    billing: { mode: 'card', fleetName: null, invoicedTo: null },
    email: 'new.driver@example.com',
    accountExists: false,
    ...over,
  };
}

/** Answers the invitation read with `read` and the registration with `register`. */
function mockPosts(read: () => Promise<unknown>, register?: () => Promise<unknown>): void {
  h.post.mockImplementation((url: string) => {
    if (url === '/v1/portal/auth/fleet-invitation') return read();
    if (url === '/v1/portal/auth/register-invitation' && register != null) return register();
    return Promise.reject(new Error(`unexpected POST ${url}`));
  });
}

function renderPage(token: string | null = TOKEN): void {
  h.get.mockResolvedValue({});
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const path = token == null ? '/join-fleet' : `/join-fleet?invitation=${token}`;
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/join-fleet" element={<JoinFleet />} />
          <Route path="/login" element={<p>login page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function fillForm(): void {
  fireEvent.change(screen.getByLabelText('auth.firstName'), { target: { value: ' Ana ' } });
  fireEvent.change(screen.getByLabelText('auth.lastName'), { target: { value: 'Lee' } });
  fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: PASSWORD } });
  fireEvent.change(screen.getByLabelText('auth.confirmPassword'), {
    target: { value: PASSWORD },
  });
}

function submit(): void {
  fireEvent.click(screen.getByRole('button', { name: 'fleetInvitations.createAndJoin' }));
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.post.mockReset();
});

describe('JoinFleet', () => {
  it('reads the invitation with the token in a POST body and fixes the email', async () => {
    mockPosts(() => Promise.resolve(view()));
    renderPage();
    const email = await screen.findByLabelText<HTMLInputElement>('auth.email');
    expect(h.post).toHaveBeenCalledWith('/v1/portal/auth/fleet-invitation', { token: TOKEN });
    expect(email.value).toBe('new.driver@example.com');
    expect(email.readOnly).toBe(true);
    expect(email.disabled).toBe(true);
    expect(screen.getByText('Northwind Vans')).toBeTruthy();
    expect(screen.getByText('fleetInvitations.billingCard')).toBeTruthy();
  });

  it.each([
    ['without a token', null],
    ['with a token that is not 64 hex characters', 'abc'],
    ['with an upper-case token', 'A'.repeat(64)],
  ])('shows the invalid link message %s and sends nothing', (_case, token) => {
    renderPage(token);
    expect(screen.getByText('fleetInvitations.invalidLink')).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
  });

  it('shows the same invalid link message when the API refuses the token', async () => {
    mockPosts(() =>
      Promise.reject(new ApiError(400, { error: 'Invalid token', code: 'INVALID_TOKEN' })),
    );
    renderPage();
    expect(await screen.findByText('fleetInvitations.invalidLink')).toBeTruthy();
    expect(screen.queryByLabelText('auth.email')).toBeNull();
  });

  it('shows the load failure for any other read error', async () => {
    mockPosts(() => Promise.reject(new ApiError(500, {})));
    renderPage();
    expect(await screen.findByText('fleetInvitations.loadFailed')).toBeTruthy();
  });

  it('registers with the token, names, password and language, never an email', async () => {
    mockPosts(
      () => Promise.resolve(view()),
      () => Promise.resolve({ success: true }),
    );
    renderPage();
    await screen.findByLabelText('auth.email');
    fillForm();
    submit();
    expect(await screen.findByText('fleetInvitations.registered:Northwind Vans')).toBeTruthy();
    expect(h.post).toHaveBeenCalledWith('/v1/portal/auth/register-invitation', {
      token: TOKEN,
      firstName: 'Ana',
      lastName: 'Lee',
      password: PASSWORD,
      language: 'en',
    });
  });

  it('refuses to send without names or with passwords that differ', async () => {
    mockPosts(() => Promise.resolve(view()));
    renderPage();
    await screen.findByLabelText('auth.email');
    submit();
    expect(await screen.findByText('fleetInvitations.firstNameRequired')).toBeTruthy();
    expect(screen.getByText('fleetInvitations.lastNameRequired')).toBeTruthy();
    fillForm();
    fireEvent.change(screen.getByLabelText('auth.confirmPassword'), {
      target: { value: `${PASSWORD}x` },
    });
    submit();
    expect(await screen.findByText('auth.passwordsMustMatch')).toBeTruthy();
    expect(h.post).toHaveBeenCalledTimes(1);
  });

  it('turns a 409 account exists answer into the sign-in step', async () => {
    mockPosts(
      () => Promise.resolve(view()),
      () =>
        Promise.reject(
          new ApiError(409, { error: 'Exists', code: 'FLEET_INVITATION_ACCOUNT_EXISTS' }),
        ),
    );
    renderPage();
    await screen.findByLabelText('auth.email');
    fillForm();
    submit();
    expect(
      await screen.findByText('fleetInvitations.signInToAccept:new.driver@example.com'),
    ).toBeTruthy();
    expect(screen.queryByLabelText('auth.password')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));
    expect(await screen.findByText('login page')).toBeTruthy();
  });

  it('shows the sign-in step at once for an address that already has an account', async () => {
    mockPosts(() => Promise.resolve(view({ accountExists: true })));
    renderPage();
    expect(
      await screen.findByText('fleetInvitations.signInToAccept:new.driver@example.com'),
    ).toBeTruthy();
    expect(screen.queryByLabelText('auth.password')).toBeNull();
  });

  it('shows the invalid link message when the token is refused at registration', async () => {
    mockPosts(
      () => Promise.resolve(view()),
      () => Promise.reject(new ApiError(400, { error: 'Invalid token', code: 'INVALID_TOKEN' })),
    );
    renderPage();
    await screen.findByLabelText('auth.email');
    fillForm();
    submit();
    expect(await screen.findByText('fleetInvitations.invalidLink')).toBeTruthy();
  });

  it('shows another registration error in place', async () => {
    mockPosts(
      () => Promise.resolve(view()),
      () => Promise.reject(new ApiError(429, { error: 'Slow down', code: 'RATE_LIMITED' })),
    );
    renderPage();
    await screen.findByLabelText('auth.email');
    fillForm();
    submit();
    expect(await screen.findByText('translated:errors.RATE_LIMITED')).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'fleetInvitations.createAndJoin' })
          .disabled,
      ).toBe(false);
    });
  });
});
