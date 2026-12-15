// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({ apiMock: { put: vi.fn() } }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { MaintenanceMessageSettings } from '../MaintenanceMessageSettings';

// The viewer holds the write permissions of the controls under test, at every site.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = new Set<string>(['settings.system:write']);
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

const KEY = 'maintenance.defaultMessageTemplate';

function setup(settings: Record<string, unknown>): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MaintenanceMessageSettings settings={settings} />
    </QueryClientProvider>,
  );
}

function field(): HTMLTextAreaElement {
  return screen.getByLabelText('settings.maintenanceMessage.template');
}

function save(): void {
  fireEvent.click(screen.getByRole('button', { name: /common\.save/ }));
}

beforeEach(() => {
  apiMock.put.mockResolvedValue({ key: KEY, value: '' });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Maintenance Message settings', () => {
  it('shows the stored template', () => {
    setup({ [KEY]: 'Closed. {{reason}}' });
    expect(field().value).toBe('Closed. {{reason}}');
  });

  it('saves an edited template', async () => {
    setup({ [KEY]: 'Closed.' });
    fireEvent.change(field(), { target: { value: 'Back at {{endTime}}.' } });
    expect(screen.getByText('settings.unsavedChanges')).toBeTruthy();
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(`/v1/settings/${KEY}`, {
        value: 'Back at {{endTime}}.',
      });
    });
  });

  it('refuses an empty or too long template and sends nothing', async () => {
    setup({ [KEY]: 'Closed.' });
    fireEvent.change(field(), { target: { value: '  ' } });
    save();
    expect(await screen.findByText('validation.required')).toBeTruthy();
    fireEvent.change(field(), { target: { value: 'x'.repeat(2001) } });
    save();
    expect(await screen.findByText('settings.maintenanceMessage.tooLong')).toBeTruthy();
    expect(apiMock.put).not.toHaveBeenCalled();
  });
});
