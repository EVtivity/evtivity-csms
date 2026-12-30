// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, postMock, patchMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  patchMock: vi.fn(),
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
    api: { get: getMock, post: postMock, patch: patchMock, delete: vi.fn() },
    ApiError,
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, values?: { count?: number }) =>
      values?.count == null ? key : `${key} ${String(values.count)}`,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/auth', () => ({
  useIsFleetUser: () => false,
  useAuth: (select: (s: { permissions: string[] }) => unknown) =>
    select({ permissions: ['stations:read', 'stations:write', 'settings.apiKeys:write'] }),
}));

vi.mock('@/components/PermissionEditor', () => ({
  PermissionEditor: ({
    onChange,
    allowed,
  }: {
    onChange: (perms: string[]) => void;
    allowed?: readonly string[];
  }) => (
    <div>
      <p data-testid="offered">{allowed?.join(' ')}</p>
      <button
        type="button"
        onClick={() => {
          onChange(['stations:write']);
        }}
      >
        widen
      </button>
      <button
        type="button"
        onClick={() => {
          onChange([]);
        }}
      >
        clear
      </button>
    </div>
  ),
}));

// The proof field has its own tests: this stand-in reports a password proof on click.
vi.mock('@/components/FactorProofField', () => ({
  proofRejection: () => ({ code: null }),
  FactorProofField: ({
    onChange,
    showMissing,
  }: {
    onChange: (proof: { kind: string; password: string } | null) => void;
    showMissing?: boolean;
  }) => (
    <div>
      <button
        type="button"
        onClick={() => {
          onChange({ kind: 'password', password: 'Secret1!' });
        }}
      >
        prove
      </button>
      {showMissing === true && <p>proof-missing</p>}
    </div>
  ),
}));

import { ApiKeysSettings, widensKeyScope } from '../ApiKeysSettings';

function renderPage(keys: unknown[] = []): void {
  getMock.mockImplementation((path: string) => {
    if (path === '/v1/users/me/mfa') {
      return Promise.resolve({
        mfaEnabled: false,
        mfaMethod: null,
        availableMethods: [],
        factorProofKinds: ['password'],
      });
    }
    return Promise.resolve(keys);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ApiKeysSettings />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('widensKeyScope', () => {
  it('counts write as covering read and a key without a scope as every permission', () => {
    expect(widensKeyScope(['stations:write'], ['stations:read'])).toBe(false);
    expect(widensKeyScope(['stations:read'], ['stations:write'])).toBe(true);
    expect(widensKeyScope(null, ['sites:write'])).toBe(false);
  });
});

describe('ApiKeysSettings create form', () => {
  it('keeps Create enabled and names a missing or too long name after a submit', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /settings.createApiKey/ }));
    const dialog = screen.getByRole('dialog');
    const submit = dialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    expect(dialog.querySelector('form')?.noValidate).toBe(true);
    fireEvent.click(submit);
    expect(screen.getByText('validation.required')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('settings.apiKeyName'), {
      target: { value: 'x'.repeat(256) },
    });
    expect(screen.getByText('validation.maxLength')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('refuses more than 3650 days at the field', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /settings.createApiKey/ }));
    fireEvent.change(screen.getByLabelText('settings.apiKeyName'), { target: { value: 'Key' } });
    fireEvent.change(screen.getByDisplayValue('settings.apiKeyDays 90'), {
      target: { value: 'custom' },
    });
    const days = screen.getByLabelText('settings.apiKeyCustomDays');
    fireEvent.change(days, { target: { value: '3651' } });
    const submit = screen.getByRole('dialog').querySelector('button[type="submit"]');
    fireEvent.click(submit as HTMLElement);
    expect(screen.getByText('validation.wholeNumberRange')).toBeTruthy();
    // Half a day is no "at least 1".
    fireEvent.change(days, { target: { value: '1.5' } });
    expect(screen.getByText('validation.wholeNumberRange')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(days, { target: { value: '3650' } });
    expect(screen.queryByText('validation.wholeNumberRange')).toBeNull();
  });

  it('offers only the permissions of the person, with those they include', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /settings.createApiKey/ }));
    const offered = screen.getByTestId('offered').textContent.split(' ');
    expect(offered.sort()).toEqual([
      'settings.apiKeys:read',
      'settings.apiKeys:write',
      'stations:read',
      'stations:search',
      'stations:write',
    ]);
  });
});

describe('ApiKeysSettings list and presets', () => {
  it('says that the keys did not load instead of "no API keys"', async () => {
    getMock.mockRejectedValue(new Error('down'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ApiKeysSettings />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: 'common.retry' })).toBeTruthy();
    expect(screen.queryByText('settings.noApiKeys')).toBeNull();
  });

  it('presets 90 days for a new key and shows the rights of each key', async () => {
    renderPage([
      { ...NARROW_KEY, id: '1', permissions: null },
      { ...NARROW_KEY, id: '2' },
      { ...NARROW_KEY, id: '3', permissions: ['stations:read', 'stations:write', 'users:read'] },
    ]);
    expect(await screen.findByText('settings.apiKeyAllRights')).toBeTruthy();
    expect(screen.getByText('users.readOnlyRights')).toBeTruthy();
    // The dialog ticks Search of the stations too, which their other rights cover.
    expect(screen.getByText('settings.apiKeyRightsCount 4')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /settings.createApiKey/ }));
    expect(screen.getByDisplayValue('settings.apiKeyDays 90')).toBeTruthy();
  });
});

const NARROW_KEY = {
  id: '7',
  name: 'Narrow',
  createdAt: new Date().toISOString(),
  expiresAt: null,
  lastUsedAt: null,
  permissions: ['stations:read'],
  tokenSuffix: null,
};

describe('ApiKeysSettings edit form', () => {
  it('keeps Save enabled and names missing permissions after a submit', async () => {
    renderPage([NARROW_KEY]);
    const edit = await screen.findAllByRole('button', { name: /settings.apiKeyEditPermissions/ });
    fireEvent.click(edit[0] as HTMLElement);
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('form')?.noValidate).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'clear' }));
    const save = screen.getByRole('button', { name: 'common.save' });
    expect(save.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText('settings.apiKeyNoPermissions')).toBeNull();
    fireEvent.click(save);
    expect(screen.getByText('settings.apiKeyNoPermissions')).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();
  });
});

describe('ApiKeysSettings edit of a key wider than its owner', () => {
  it('saves only what the owner still holds', async () => {
    patchMock.mockResolvedValue({ success: true });
    renderPage([{ ...NARROW_KEY, permissions: ['stations:read', 'drivers:write'] }]);
    const edit = await screen.findAllByRole('button', { name: /settings.apiKeyEditPermissions/ });
    fireEvent.click(edit[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/api-keys/7', { permissions: ['stations:read'] });
    });
  });
});

describe('ApiKeysSettings quick start', () => {
  it('switches the code sample with the shared tabs', async () => {
    renderPage();
    const curl = await screen.findByRole('tab', { name: 'cURL' });
    expect(curl.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').textContent).toContain('curl -X GET');
    fireEvent.click(screen.getByRole('tab', { name: 'Python' }));
    expect(screen.getByRole('tab', { name: 'Python' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').textContent).toContain('import requests');
    expect(screen.getByRole('button', { name: 'settings.copyCode' })).toBeTruthy();
  });
});

describe('ApiKeysSettings fresh proof', () => {
  it('asks for the proof before it creates a key, then sends it', async () => {
    postMock.mockResolvedValue({ id: '1', name: 'Script', rawToken: 'x', expiresAt: null });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /settings.createApiKey/ }));
    fireEvent.change(screen.getByLabelText('settings.apiKeyName'), {
      target: { value: 'Script' },
    });
    const dialog = screen.getByRole('dialog');
    const submit = dialog.querySelector('button[type="submit"]') as HTMLButtonElement;
    fireEvent.click(submit);
    expect(await screen.findByText('proof-missing')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'prove' }));
    fireEvent.click(submit);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/api-keys',
        expect.objectContaining({ proof: { kind: 'password', password: 'Secret1!' } }),
      );
    });
  });

  it('asks for the proof only when an edit widens the key', async () => {
    patchMock.mockResolvedValue({ success: true });
    renderPage([NARROW_KEY]);
    const edit = await screen.findAllByRole('button', { name: /settings.apiKeyEditPermissions/ });
    fireEvent.click(edit[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'widen' }));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(await screen.findByText('proof-missing')).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'prove' }));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/api-keys/7', {
        permissions: ['stations:write'],
        proof: { kind: 'password', password: 'Secret1!' },
      });
    });
  });
});
