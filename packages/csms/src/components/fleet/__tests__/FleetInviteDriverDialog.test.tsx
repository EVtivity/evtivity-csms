// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import en from '@/i18n/locales/en.json';

const h = vi.hoisted(() => ({ post: vi.fn(), toast: vi.fn() }));

// Keys come back as keys (with their options), error codes as their English text (the real
// lookup of getErrorMessage).
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key.startsWith('errors.')) {
        const text = (en.errors as Record<string, string>)[key.slice('errors.'.length)];
        return text ?? key;
      }
      return opts == null ? key : `${key}:${JSON.stringify(opts)}`;
    },
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return { api: { post: h.post }, ApiError };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (d: Date) => d.toISOString(),
}));

import { ApiError } from '@/lib/api';
import { FleetInviteDriverDialog } from '../FleetInviteDriverDialog';

function renderDialog(): { onOpenChange: ReturnType<typeof vi.fn> } {
  const onOpenChange = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <FleetInviteDriverDialog fleetId="flt_1" open onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  );
  return { onOpenChange };
}

function send(email: string): void {
  fireEvent.change(screen.getByTestId('fleet-invite-email'), { target: { value: email } });
  fireEvent.click(screen.getByTestId('fleet-invite-submit'));
}

afterEach(() => {
  cleanup();
  h.post.mockReset();
  h.toast.mockReset();
});

describe('FleetInviteDriverDialog', () => {
  it.each(['', '   ', 'driver', 'driver@', 'driver@example', 'a b@example.com'])(
    'refuses %j as an email without calling the API',
    (email) => {
      renderDialog();
      send(email);
      expect(screen.getByText('fleets.invitations.invalidEmail')).toBeTruthy();
      expect(screen.getByTestId('fleet-invite-email').getAttribute('aria-invalid')).toBe('true');
      expect(h.post).not.toHaveBeenCalled();
    },
  );

  it('takes an address of 254 characters and names the length of a longer one', () => {
    const domain = `@${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(55)}.example.com`;
    const longest = `${'a'.repeat(64)}${domain}`;
    expect(longest).toHaveLength(254);
    h.post.mockResolvedValue({ success: true, expiresAt: '2026-12-08T00:00:00Z' });
    renderDialog();
    send(`${longest}m`);
    expect(screen.getByText('validation.maxLength:{"max":254}')).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
    send(longest);
    expect(screen.queryByText('validation.maxLength:{"max":254}')).toBeNull();
  });

  it('posts only the trimmed email and shows the same success for every address', async () => {
    h.post.mockResolvedValue({ success: true, expiresAt: '2026-12-08T00:00:00Z' });
    const { onOpenChange } = renderDialog();
    send('  driver@example.com ');
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.post).toHaveBeenCalledWith('/v1/fleets/flt_1/invitations', {
      email: 'driver@example.com',
    });
    // One generic message: the reply never tells whether the address has an account.
    expect(h.toast).toHaveBeenCalledWith({ title: 'fleets.invitations.sent', variant: 'success' });
  });

  it('shows the rate limit message on a 429 and keeps the dialog open', async () => {
    h.post.mockRejectedValue(
      new ApiError(429, { error: 'Too many invitations', code: 'FLEET_INVITATION_RATE_LIMITED' }),
    );
    const { onOpenChange } = renderDialog();
    send('driver@example.com');
    expect(await screen.findByText(en.errors.FLEET_INVITATION_RATE_LIMITED)).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it.each([
    ['address', 5],
    ['user', 20],
    ['fleet', 100],
  ] as const)('names the %s limit, its size and when it frees', async (limit, max) => {
    h.post.mockRejectedValue(
      new ApiError(429, {
        error: 'Too many invitations',
        code: 'FLEET_INVITATION_RATE_LIMITED',
        details: { limit, max, retryAfterSeconds: 1800 },
      }),
    );
    renderDialog();
    send('driver@example.com');
    const text = await screen.findByText((content) =>
      content.startsWith(`fleets.invitations.rateLimited.${limit}:`),
    );
    const opts = JSON.parse(
      text.textContent.slice(`fleets.invitations.rateLimited.${limit}:`.length),
    ) as { max: number; time: string };
    expect(opts.max).toBe(max);
    expect(opts.time).not.toBe('');
  });

  it('keeps the general rate limit text for a reply with unknown details', async () => {
    h.post.mockRejectedValue(
      new ApiError(429, {
        error: 'Too many invitations',
        code: 'FLEET_INVITATION_RATE_LIMITED',
        details: { limit: 'galaxy', max: 1, retryAfterSeconds: 60 },
      }),
    );
    renderDialog();
    send('driver@example.com');
    expect(await screen.findByText(en.errors.FLEET_INVITATION_RATE_LIMITED)).toBeTruthy();
  });

  it('falls back to the send failure text for a reply without a known code', async () => {
    h.post.mockRejectedValue(new ApiError(500, {}));
    renderDialog();
    send('driver@example.com');
    expect(await screen.findByText('fleets.invitations.sendFailed')).toBeTruthy();
  });

  it('closes on Cancel without sending', () => {
    const { onOpenChange } = renderDialog();
    fireEvent.change(screen.getByTestId('fleet-invite-email'), {
      target: { value: 'driver@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(h.post).not.toHaveBeenCalled();
  });
});
