// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_PASSWORD_POLICY } from '@evtivity/lib/password-policy';

const { getMock, patchMock, postMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  patchMock: vi.fn(),
  postMock: vi.fn(),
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
  return {
    api: { get: getMock, patch: patchMock, post: postMock },
    ApiError,
    getApiErrorCode: (err: unknown) =>
      err instanceof ApiError ? ((err.body as { code?: string } | null)?.code ?? null) : null,
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/hooks/use-password-policy', () => ({
  usePasswordPolicy: () => DEFAULT_PASSWORD_POLICY,
  useWeakPasswordReply: () => () => null,
}));

vi.mock('../AccountPasskeys', () => ({ AccountPasskeys: () => null }));
vi.mock('../AccountRecoveryCodes', () => ({ AccountRecoveryCodes: () => null }));

import { ApiError } from '@/lib/api';
import { AccountSecurity } from '../AccountSecurity';

afterEach(() => {
  cleanup();
  getMock.mockReset();
  patchMock.mockReset();
  postMock.mockReset();
});

function renderPage(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AccountSecurity />
    </QueryClientProvider>,
  );
}

describe('AccountSecurity', () => {
  it('shows the MFA load error with a Retry that reads the status again', async () => {
    getMock.mockRejectedValueOnce(new Error('down'));
    renderPage();
    expect(await screen.findByText('profile.mfaLoadError')).toBeTruthy();
    getMock.mockResolvedValue({
      mfaEnabled: false,
      mfaMethod: null,
      availableMethods: ['totp'],
      factorProofKinds: [],
    });
    fireEvent.click(screen.getByRole('button', { name: 'errors.retry' }));
    expect(await screen.findByText('profile.mfaSecurity')).toBeTruthy();
    expect(screen.queryByText('profile.mfaLoadError')).toBeNull();
  });

  it('shows a changed password in the success color and clears it on the next edit', async () => {
    getMock.mockResolvedValue({ mfaEnabled: false, availableMethods: [], factorProofKinds: [] });
    patchMock.mockResolvedValue({ success: true });
    renderPage();
    fireEvent.change(screen.getByLabelText('profile.currentPassword'), {
      target: { value: 'Old-password-1' },
    });
    fireEvent.change(screen.getByLabelText('profile.newPassword'), {
      target: { value: 'New-password-12345' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'profile.changePassword' }));
    const done = await screen.findByText('profile.passwordChanged');
    expect(done.className).toContain('text-success');
    fireEvent.change(screen.getByLabelText('profile.currentPassword'), {
      target: { value: 'x' },
    });
    expect(screen.queryByText('profile.passwordChanged')).toBeNull();
  });

  it('refuses the current password as the new one', async () => {
    getMock.mockResolvedValue({ mfaEnabled: false, availableMethods: [], factorProofKinds: [] });
    renderPage();
    for (const field of ['profile.currentPassword', 'profile.newPassword']) {
      fireEvent.change(screen.getByLabelText(field), { target: { value: 'Same-password-12345' } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'profile.changePassword' }));
    expect(await screen.findByText('profile.passwordUnchanged')).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();
  });

  async function openSetup(kinds: string[]): Promise<void> {
    getMock.mockResolvedValue({
      mfaEnabled: false,
      mfaMethod: null,
      availableMethods: ['totp'],
      factorProofKinds: kinds,
    });
    postMock.mockResolvedValueOnce({ secret: 'ABC', qrDataUri: 'data:image/png;base64,AA' });
    renderPage();
    await screen.findByText('profile.mfaSecurity');
    fireEvent.change(document.querySelector('#mfa-setup-proof-password') ?? new Image(), {
      target: { value: 'my password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'profile.mfaSetUp' }));
    await screen.findByLabelText('profile.mfaEnterCode');
  }

  it('keeps the setup open after a wrong code, with the same key and the password', async () => {
    await openSetup(['password']);
    // Typed in groups, as authenticator apps show it.
    fireEvent.change(screen.getByLabelText('profile.mfaEnterCode'), {
      target: { value: '123 456' },
    });
    postMock.mockRejectedValueOnce(new ApiError(400, { code: 'MFA_CODE_INVALID' }));
    fireEvent.click(screen.getByRole('button', { name: 'profile.mfaVerify' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenLastCalledWith(
        '/v1/portal/driver/mfa/confirm',
        expect.objectContaining({ code: '123456' }),
      );
    });
    expect(await screen.findByText('ABC')).toBeTruthy();
    expect(document.querySelector('#mfa-confirm-proof-password')).toBeNull();

    postMock.mockResolvedValueOnce({ success: true });
    fireEvent.change(screen.getByLabelText('profile.mfaEnterCode'), {
      target: { value: '654321' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'profile.mfaVerify' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenLastCalledWith(
        '/v1/portal/driver/mfa/confirm',
        expect.objectContaining({
          code: '654321',
          proof: { kind: 'password', password: 'my password' },
        }),
      );
    });
  });

  it('asks for the password again in the same step when it was wrong', async () => {
    await openSetup(['password']);
    fireEvent.change(screen.getByLabelText('profile.mfaEnterCode'), {
      target: { value: '123456' },
    });
    postMock.mockRejectedValueOnce(new ApiError(400, { code: 'INVALID_PASSWORD' }));
    fireEvent.click(screen.getByRole('button', { name: 'profile.mfaVerify' }));
    expect(await screen.findByText('profile.mfaProofAgain')).toBeTruthy();
    expect(screen.getByText('ABC')).toBeTruthy();
  });

  it('says where the emailed code went and answers a resend', async () => {
    getMock.mockResolvedValue({
      mfaEnabled: false,
      mfaMethod: null,
      availableMethods: ['email'],
      factorProofKinds: [],
    });
    postMock.mockResolvedValue({ challengeId: 1, sentTo: 'a***@example.com' });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'profile.mfaSetUp' }));
    expect(await screen.findByText('auth.mfaCodeSent')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'auth.mfaResend' }));
    expect(await screen.findByText('auth.mfaCodeResentTo')).toBeTruthy();
    expect(postMock).toHaveBeenCalledTimes(2);
  });
});
