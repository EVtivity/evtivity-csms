// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, permission } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn() },
  permission: { canWrite: true },
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasCompanyWidePermission: () => permission.canWrite };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { SessionsAtOnceSettings } from '../SessionsAtOnceSettings';

function setup(settings: Record<string, unknown> | undefined): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SessionsAtOnceSettings settings={settings} />
    </QueryClientProvider>,
  );
}

function field(): HTMLInputElement {
  return screen.getByLabelText('settings.sessionsAtOncePerCard');
}

function save(): void {
  fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
}

beforeEach(() => {
  permission.canWrite = true;
  apiMock.put.mockResolvedValue({ key: 'rfid.sessionsAtOncePerCard', value: 3 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Sessions at Once settings', () => {
  it('reads a missing setting as 1', () => {
    setup({});
    expect(field().value).toBe('1');
  });

  it('shows the stored value', () => {
    setup({ 'rfid.sessionsAtOncePerCard': 4 });
    expect(field().value).toBe('4');
  });

  it('saves a whole number from 1 to 100', async () => {
    setup({ 'rfid.sessionsAtOncePerCard': 1 });
    fireEvent.change(field(), { target: { value: '3' } });
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/rfid.sessionsAtOncePerCard', {
        value: 3,
      });
    });
    expect(await screen.findByText('common.saved')).toBeTruthy();
  });

  it.each([['0'], ['101'], ['1.5'], ['']])('refuses %j without sending it', async (value) => {
    setup({ 'rfid.sessionsAtOncePerCard': 1 });
    fireEvent.change(field(), { target: { value } });
    save();
    expect(await screen.findByText('settings.sessionsAtOnceInvalid')).toBeTruthy();
    expect(apiMock.put).not.toHaveBeenCalled();
  });

  it('is read-only without settings.system:write on every site', () => {
    permission.canWrite = false;
    setup({ 'rfid.sessionsAtOncePerCard': 2 });
    expect(field().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /common.save/ })).toBeNull();
  });
});
