// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  post: vi.fn<() => Promise<unknown>>(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/error-message', async (original) => ({
  ...(await original<typeof import('@/lib/error-message')>()),
  getErrorMessage: (err: { body?: { code?: string } }) => err.body?.code ?? 'error',
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (permission: string) => permission === 'users:write',
  useAuth: (select: (state: unknown) => unknown) =>
    select({ user: { id: 'usr_me' }, permissions: ['users:write', 'sites:read'] }),
}));
vi.mock('@/lib/api', async (original) => {
  const real = await original<typeof import('@/lib/api')>();
  return {
    ...real,
    api: {
      post: h.post,
      get: (url: string) => {
        if (url === '/v1/users/usr_1') {
          return h.user == null
            ? Promise.reject(new real.ApiError(404, { code: 'USER_NOT_FOUND' }))
            : Promise.resolve(h.user);
        }
        return Promise.resolve(url === '/v1/roles' ? [] : {});
      },
    },
  };
});
vi.mock('@/lib/timezone', () => ({
  formatDateTime: (value: string) => value,
  useUserTimezone: () => 'UTC',
}));
vi.mock('@/hooks/use-password-policy', () => ({
  usePasswordPolicy: () => ({
    minLength: 8,
    requireUppercase: false,
    requireLowercase: false,
    requireNumber: false,
    requireSymbol: false,
  }),
  useWeakPasswordReply: () => () => null,
}));
vi.mock('@/components/user/UserDetailsTab', () => ({ UserDetailsTab: () => null }));
vi.mock('@/components/user/UserPermissionsTab', () => ({ UserPermissionsTab: () => null }));
vi.mock('@/components/user/UserAccessCards', () => ({ UserAccessCards: () => null }));
vi.mock('@/components/user/AccountProofDialog', () => ({ AccountProofDialog: () => null }));
vi.mock('@/components/AccountAvatar', () => ({ AccountAvatar: () => null }));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));
vi.mock('@/components/copyable-id', () => ({ CopyableId: () => null }));
vi.mock('@/components/back-button', () => ({ BackButton: () => null }));

import { ApiError } from '@/lib/api';
import { queryClient } from '@/lib/query';
import { UserDetail } from '../UserDetail';

// jsdom has no ResizeObserver; the Tabs list observes its width for scroll buttons.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

async function resetPassword(): Promise<void> {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/users/usr_1?tab=security']}>
        <Routes>
          <Route path="/users/:id" element={<UserDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText('users.newPassword'), {
    target: { value: 'LongEnough1!' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'users.resetPassword' }));
}

const defaults = queryClient.getDefaultOptions();
queryClient.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retry: false } });

beforeEach(() => {
  h.user = {
    id: 'usr_1',
    email: 'uma@example.com',
    isActive: true,
    permissions: ['sites:read'],
    signInLockedUntil: '2026-12-29T09:32:48Z',
  };
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.clearAllMocks();
});

it('takes the lock banner away once the reset lifted the lock', async () => {
  h.post.mockImplementation(() => {
    h.user = { ...h.user, signInLockedUntil: null };
    return Promise.resolve({ success: true });
  });
  await resetPassword();
  expect(await screen.findByText('users.passwordResetSuccess')).toBeTruthy();
  await waitFor(() => {
    expect(screen.queryByTestId('user-locked')).toBeNull();
  });
  expect(screen.getByText('users.passwordResetSuccess')).toBeTruthy();
});

it('keeps the refusal on the page when the user has more rights now and the tab goes away', async () => {
  h.post.mockImplementation(() => {
    h.user = { ...h.user, permissions: ['settings.system:write'] };
    return Promise.reject(new ApiError(404, { code: 'USER_NOT_FOUND' }));
  });
  await resetPassword();
  await waitFor(() => {
    expect(screen.queryByLabelText('users.newPassword')).toBeNull();
  });
  expect(screen.getByText('USER_NOT_CHANGEABLE').getAttribute('role')).toBe('alert');
  expect(screen.queryByText('USER_NOT_FOUND')).toBeNull();
});

it('says that a user who is gone cannot be found', async () => {
  h.post.mockImplementation(() => {
    h.user = null;
    return Promise.reject(new ApiError(404, { code: 'USER_NOT_FOUND' }));
  });
  await resetPassword();
  await waitFor(() => {
    expect(screen.queryByText('uma@example.com')).toBeNull();
  });
});
