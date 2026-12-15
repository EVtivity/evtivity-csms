// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: { put: vi.fn() },
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { PortalRegistrationSettings } from '../PortalRegistrationSettings';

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

const KEY = 'portal.registrationEnabled';

function setup(settings: Record<string, unknown>): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PortalRegistrationSettings settings={settings} />
    </QueryClientProvider>,
  );
}

function toggle(): HTMLElement {
  return screen.getByRole('switch', { name: 'settings.portalRegistration.enabled' });
}

beforeEach(() => {
  apiMock.put.mockResolvedValue({ key: KEY, value: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Driver Sign-Up settings', () => {
  it('reads a missing setting as on, and a stored false as off', () => {
    setup({});
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    cleanup();
    setup({ [KEY]: false });
    expect(toggle().getAttribute('aria-checked')).toBe('false');
  });

  it('asks before turning it off, then saves false', async () => {
    setup({ [KEY]: true });
    fireEvent.click(toggle());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('confirm-toggle-off-effect').textContent).toBe(
      'settings.portalRegistration.offEffect',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.toggleOff.confirm' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(`/v1/settings/${KEY}`, { value: false });
    });
  });

  it('turns it on at once and shows it off again when the save fails', async () => {
    apiMock.put.mockRejectedValueOnce(new Error('down'));
    setup({ [KEY]: false });
    fireEvent.click(toggle());
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(`/v1/settings/${KEY}`, { value: true });
    });
    await waitFor(() => {
      expect(toggle().getAttribute('aria-checked')).toBe('false');
    });
    expect(toastMock).toHaveBeenCalled();
  });
});
