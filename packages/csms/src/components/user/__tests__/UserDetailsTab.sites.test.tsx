// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock('react-i18next', async (orig) => ({
  ...(await orig<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  api: apiMock,
}));
// The pickers have their own tests: here one button gives a site or picks All Sites.
vi.mock('../UserAccessField', async (orig) => ({
  ...(await orig<typeof import('../UserAccessField')>()),
  UserAccessField: ({
    siteIds,
    onSiteIdsChange,
    onKindChange,
  }: {
    siteIds: string[];
    onSiteIdsChange: (ids: string[]) => void;
    onKindChange: (kind: 'all') => void;
  }) => (
    <>
      <button
        type="button"
        onClick={() => {
          onSiteIdsChange([...siteIds, 'sit_3']);
        }}
      >
        add site
      </button>
      <button
        type="button"
        onClick={() => {
          onKindChange('all');
        }}
      >
        all sites
      </button>
    </>
  ),
}));

import { useAuth } from '@/lib/auth';
import { UserDetailsTab } from '../UserDetailsTab';

const user = {
  id: 'usr_1',
  email: 'op@example.com',
  firstName: 'Op',
  lastName: 'One',
  phone: null,
  roleId: 'rol_1',
  isActive: true,
  hasAllSiteAccess: false,
  siteIds: ['sit_1', 'sit_2'],
  accessScope: 'sites',
  lastLoginAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

beforeEach(() => {
  apiMock.get.mockResolvedValue({});
  apiMock.patch.mockResolvedValue({});
  useAuth.setState({
    isAuthenticated: true,
    permissions: ['users:write'],
    hasAllSiteAccess: true,
  } as never);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <UserDetailsTab
          user={user as never}
          userId="usr_1"
          roles={[{ id: 'rol_1', name: 'operator' }]}
          canAdminister
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const save = (): void => {
  fireEvent.submit(document.getElementById('edit-email')?.closest('form') as HTMLFormElement);
};

describe('the names of a user', () => {
  it('cannot be taken away, and are sent trimmed', async () => {
    const first = screen.getByLabelText('users.firstName');
    fireEvent.change(first, { target: { value: '  ' } });
    save();
    expect(await screen.findByText('validation.required')).toBeTruthy();
    expect(apiMock.patch).not.toHaveBeenCalled();
    fireEvent.change(first, { target: { value: ' Ana ' } });
    save();
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/users/usr_1', { firstName: 'Ana' });
    });
  });
});

describe('the site access of a user', () => {
  it('goes with the sites that were loaded, so one taken away meanwhile does not come back', async () => {
    fireEvent.click(screen.getByText('add site'));
    save();
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/users/usr_1', {
        siteIds: ['sit_1', 'sit_2', 'sit_3'],
        base: { siteIds: ['sit_1', 'sit_2'] },
      });
    });
  });

  it('is replaced as a whole with another kind of access', async () => {
    fireEvent.click(screen.getByText('all sites'));
    save();
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/users/usr_1', {
        accessScope: 'sites',
        hasAllSiteAccess: true,
        siteIds: [],
      });
    });
  });
});
