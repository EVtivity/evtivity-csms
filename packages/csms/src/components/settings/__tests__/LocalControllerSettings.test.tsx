// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn() },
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

import { LocalControllerSettings } from '../LocalControllerSettings';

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

function setup(settings: Record<string, unknown> | undefined): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LocalControllerSettings settings={settings} />
    </QueryClientProvider>,
  );
}

function toggle(): HTMLElement {
  return screen.getByRole('switch', { name: 'settings.localController.enabled' });
}

beforeEach(() => {
  apiMock.put.mockResolvedValue({ key: 'localController.enabled', value: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Station settings: Enable Local Controllers', () => {
  it('reads a missing setting as off and shows the help text', () => {
    setup({});
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('settings.localController.enabledDesc')).toBeTruthy();
  });

  it('turns it on at once', async () => {
    setup({ 'localController.enabled': false });
    fireEvent.click(toggle());
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/localController.enabled', {
        value: true,
      });
    });
  });

  it('installs certificates on new controllers unless it is turned off, and only while they are on', async () => {
    const name = 'settings.localController.installCertificates';
    setup({ 'localController.enabled': false });
    expect(screen.queryByRole('switch', { name })).toBeNull();
    cleanup();
    setup({ 'localController.enabled': true });
    expect(screen.getByRole('switch', { name }).getAttribute('aria-checked')).toBe('true');
    cleanup();
    setup({ 'localController.enabled': true, 'localController.installCertificates': false });
    fireEvent.click(screen.getByRole('switch', { name }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/localController.installCertificates', {
        value: true,
      });
    });
    expect(toggle().getAttribute('aria-checked')).toBe('true');
  });

  it('asks before turning it off, naming what stops, then saves false', async () => {
    setup({ 'localController.enabled': true });
    fireEvent.click(toggle());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('confirm-toggle-off-effect').textContent).toBe(
      'settings.localController.offEffect',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.toggleOff.confirm' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/localController.enabled', {
        value: false,
      });
    });
  });
});
