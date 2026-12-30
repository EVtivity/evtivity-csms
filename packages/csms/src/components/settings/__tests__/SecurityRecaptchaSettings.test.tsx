// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const { putMock, tokenMock } = vi.hoisted(() => ({ putMock: vi.fn(), tokenMock: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { put: putMock },
}));
vi.mock('@/lib/recaptcha', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/recaptcha')>()),
  executeRecaptcha: tokenMock,
}));

import { ApiError } from '@/lib/api';
import { RecaptchaError } from '@/lib/recaptcha';
import { SecurityRecaptchaSettings } from '../SecurityRecaptchaSettings';

// The viewer holds the write permissions of the controls under test, at every site.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = new Set<string>(['settings.security:write']);
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

afterEach(() => {
  putMock.mockReset();
  tokenMock.mockReset();
  cleanup();
});

function renderWith(settings: Record<string, unknown> | undefined): void {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <SecurityRecaptchaSettings settings={settings} />
    </QueryClientProvider>,
  );
}

describe('SecurityRecaptchaSettings', () => {
  it('warns that sign-up relies on IP rate limits while reCAPTCHA is off', () => {
    renderWith({ 'security.recaptcha.enabled': false });
    expect(screen.getByText('settings.recaptchaOffWarning')).toBeTruthy();
  });

  it('shows no warning while reCAPTCHA is on', () => {
    renderWith({ 'security.recaptcha.enabled': true });
    expect(screen.queryByText('settings.recaptchaOffWarning')).toBeNull();
  });

  it('shows no warning before the settings load', () => {
    renderWith(undefined);
    expect(screen.queryByText('settings.recaptchaOffWarning')).toBeNull();
  });

  it('shows a stored secret from the configured flag when the secret itself is withheld', () => {
    renderWith({
      'security.recaptcha.secretKeyEnc': null,
      'security.recaptcha.secretKeyConfigured': true,
    });
    const input = document.getElementById('recaptcha-secret-key') as HTMLInputElement;
    expect(input.placeholder).toBe('••••••••');
    expect(input.value).toBe('');
  });

  it('shows no stored secret placeholder when none is configured', () => {
    renderWith({ 'security.recaptcha.secretKeyConfigured': false });
    const input = document.getElementById('recaptcha-secret-key') as HTMLInputElement;
    expect(input.placeholder).toBe('');
  });

  it('says why reCAPTCHA protects nothing: a missing key, or the switch of the server', () => {
    renderWith({ 'security.recaptcha.enabled': true, recaptchaStatus: 'incomplete' });
    expect(screen.getByText('settings.recaptchaIncomplete')).toBeTruthy();
    cleanup();
    renderWith({ 'security.recaptcha.enabled': true, recaptchaStatus: 'disabled_by_environment' });
    expect(screen.getByText('settings.recaptchaDisabledByEnvironment')).toBeTruthy();
  });
});

describe('switching reCAPTCHA on', () => {
  const stored = {
    'security.recaptcha.siteKey': 'stored-site-key',
    'security.recaptcha.secretKeyConfigured': true,
    'security.recaptcha.threshold': 0.5,
  };
  const type = (id: string, value: string): void => {
    fireEvent.change(document.getElementById(id) as HTMLInputElement, { target: { value } });
  };
  const switchOnAndSave = (): void => {
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
  };

  it('asks for both keys and sends nothing without them', async () => {
    renderWith({});
    switchOnAndSave();
    expect(await screen.findByText('errors.RECAPTCHA_SITE_KEY_REQUIRED')).toBeTruthy();
    expect(screen.getByText('errors.RECAPTCHA_SECRET_REQUIRED')).toBeTruthy();
    expect(tokenMock).not.toHaveBeenCalled();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('says at the field that a key is too long, and sends nothing', async () => {
    renderWith({ 'security.recaptcha.enabled': false });
    for (const id of ['recaptcha-site-key', 'recaptcha-secret-key']) {
      const input = document.getElementById(id) as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'k'.repeat(256) } });
    }
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(await screen.findAllByText('validation.maxLength')).toHaveLength(2);
    expect(putMock).not.toHaveBeenCalled();
  });

  it('refuses a threshold outside 0 to 1 instead of moving it', async () => {
    renderWith(stored);
    type('recaptcha-threshold', '7');
    switchOnAndSave();
    expect(await screen.findByText('validation.numberRange')).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('checks the typed Site Key in this browser and sends the token with the save', async () => {
    tokenMock.mockResolvedValue('browser-token');
    putMock.mockResolvedValue({ success: true });
    renderWith(stored);
    type('recaptcha-site-key', ' typed-key ');
    type('recaptcha-secret-key', 'typed-secret');
    switchOnAndSave();
    expect(await screen.findByText('settings.recaptchaSaved')).toBeTruthy();
    expect(tokenMock).toHaveBeenCalledWith('typed-key', 'settings_check');
    expect(putMock).toHaveBeenCalledWith('/v1/security/recaptcha', {
      enabled: true,
      siteKey: 'typed-key',
      secretKey: 'typed-secret',
      checkToken: 'browser-token',
    });
  });

  it('saves nothing when the browser gets no token', async () => {
    tokenMock.mockRejectedValue(new RecaptchaError('refused'));
    renderWith(stored);
    switchOnAndSave();
    expect(await screen.findByText('settings.recaptchaCheckFailed.siteKey')).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('names what Google answered to the server', async () => {
    tokenMock.mockResolvedValue('browser-token');
    putMock.mockRejectedValue(
      new ApiError(400, { code: 'RECAPTCHA_CHECK_FAILED', details: { reason: 'secret_key' } }),
    );
    renderWith(stored);
    switchOnAndSave();
    expect(await screen.findByText('settings.recaptchaCheckFailed.secret_key')).toBeTruthy();
  });

  it('switches off without a check', async () => {
    putMock.mockResolvedValue({ success: true });
    renderWith({ ...stored, 'security.recaptcha.enabled': true });
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'common.toggleOff.confirm' }));
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(await screen.findByText('settings.recaptchaSaved')).toBeTruthy();
    expect(tokenMock).not.toHaveBeenCalled();
  });
});
