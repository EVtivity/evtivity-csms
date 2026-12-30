// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { putMock } = vi.hoisted(() => ({ putMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: vi.fn().mockResolvedValue({}), put: putMock, post: vi.fn() },
}));

import { NotificationSettings } from '../NotificationSettings';

// The viewer holds the write permissions of the controls under test, at every site.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = new Set<string>(['settings.system:write', 'notifications:write']);
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// No GET returns a stored secret (security case 759): `*Enc` is null and the
// `Configured` flag says whether one is stored.
const STORED = {
  'smtp.host': 'smtp.example.com',
  'smtp.port': 587,
  'smtp.username': 'mailer',
  'smtp.passwordEnc': null,
  'smtp.passwordConfigured': true,
  'smtp.from': 'noreply@example.com',
  'twilio.accountSid': 'AC123',
  'twilio.authTokenEnc': null,
  'twilio.authTokenConfigured': true,
  'twilio.fromNumber': '+15551234567',
};

function renderTab(sub: 'smtp' | 'twilio', settings: Record<string, unknown> = STORED): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/settings?sub=${sub}`]}>
        <NotificationSettings settings={settings} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function input(id: string): HTMLInputElement {
  const el = document.getElementById(id);
  if (el == null) throw new Error(`no field ${id}`);
  return el as HTMLInputElement;
}

function putKeys(): string[] {
  return putMock.mock.calls.map((call) => String(call[0]));
}

describe('NotificationSettings stored secrets (case 759)', () => {
  it('shows a stored Twilio token as configured and leaves it out of a save', async () => {
    putMock.mockResolvedValue({});
    renderTab('twilio');
    const token = await waitFor(() => input('twilio-token'));
    expect(token.value).toBe('');
    expect(token.placeholder).toBe('settings.secretStoredPlaceholder');
    fireEvent.change(input('twilio-sid'), { target: { value: 'AC999' } });
    fireEvent.click(screen.getAllByRole('button', { name: /save/i })[0] as HTMLElement);
    await waitFor(() => {
      expect(putKeys()).toContain('/v1/settings/twilio.accountSid');
    });
    expect(putKeys()).not.toContain('/v1/settings/twilio.authTokenEnc');
  });

  it('sends a typed Twilio token, and an empty one only on Remove', async () => {
    putMock.mockResolvedValue({});
    renderTab('twilio');
    fireEvent.change(await waitFor(() => input('twilio-token')), {
      target: { value: 'new-token' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: /save/i })[0] as HTMLElement);
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/settings/twilio.authTokenEnc', {
        value: 'new-token',
      });
    });
    await waitFor(() => {
      expect(input('twilio-token').value).toBe('');
    });
    putMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'settings.secretRemove' }));
    fireEvent.click(screen.getAllByRole('button', { name: /save/i })[0] as HTMLElement);
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/settings/twilio.authTokenEnc', { value: '' });
    });
  });

  it('keeps the stored SMTP password on an unchanged host and warns that a new host drops it', async () => {
    putMock.mockResolvedValue({});
    renderTab('smtp');
    const password = await waitFor(() => input('smtp-password'));
    expect(password.value).toBe('');
    expect(password.placeholder).toBe('settings.secretStoredPlaceholder');
    expect(screen.queryByText('settings.smtpPasswordClearedOnMove')).toBeNull();
    fireEvent.change(input('smtp-username'), { target: { value: 'other' } });
    fireEvent.click(screen.getAllByRole('button', { name: /save/i })[0] as HTMLElement);
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/settings/smtp', expect.any(Object));
    });
    expect(putMock.mock.calls.at(-1)?.[1]).not.toHaveProperty('password');

    fireEvent.change(input('smtp-host'), { target: { value: 'smtp.other.example' } });
    expect(screen.getByText('settings.smtpPasswordClearedOnMove')).toBeTruthy();
    fireEvent.change(input('smtp-password'), { target: { value: 'typed' } });
    expect(screen.queryByText('settings.smtpPasswordClearedOnMove')).toBeNull();
  });
});
