// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('@/lib/api', () => ({
  api,
  getApiErrorFieldDetails: (err: unknown) =>
    (
      (err as { body?: { details?: { field?: string; message?: string }[] } } | null)?.body
        ?.details ?? []
    ).reduce<Record<string, string>>(
      (all, d) => ({ ...all, [d.field ?? '']: d.message ?? '' }),
      {},
    ),
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      public body: unknown,
    ) {
      super('api');
    }
  },
}));

// The proof field: a stand-in that reports a password proof when its button is pressed.
vi.mock('@/components/FactorProofField', () => ({
  FactorProofField: ({ onChange }: { onChange: (p: unknown) => void }) => (
    <button
      type="button"
      onClick={() => {
        onChange({ kind: 'password', password: 'secret' });
      }}
    >
      give-proof
    </button>
  ),
  proofRejection: () => ({ code: null }),
}));

import { ApiError } from '@/lib/api';
import { SecuritySsoSettings } from '../SecuritySsoSettings';

// The viewer holds the write permissions of the controls under test, at every site.
const grantedPermissions = vi.hoisted(
  () => new Set<string>(['settings.security:write', 'users:read']),
);
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = grantedPermissions;
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

const STORED = {
  'sso.enabled': true,
  'sso.provider': 'okta',
  'sso.entryPoint': 'https://idp.example.com/sso',
  'sso.issuer': 'evtivity-csms',
  // No GET returns the certificate (security case 759): null plus a flag.
  'sso.certEnc': null,
  'sso.certConfigured': true,
  'sso.autoProvision': false,
  'sso.defaultRoleId': '',
  'sso.attributeMapping': '{"email":"email","firstName":"firstName","lastName":"lastName"}',
};

beforeEach(() => {
  api.get.mockImplementation((url: string) => {
    if (url === '/v1/users/me/mfa') {
      return Promise.resolve({ factorProofKinds: ['password'], mfaMethod: null });
    }
    if (url === '/v1/sso/settings') return Promise.resolve(stored);
    return Promise.resolve([]);
  });
  api.put.mockResolvedValue({ success: true });
});

afterEach(() => {
  stored = STORED;
  cleanup();
  vi.clearAllMocks();
});

function renderForm(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <SecuritySsoSettings settings={undefined} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return client;
}

let stored: Record<string, unknown> = STORED;

describe('SecuritySsoSettings', () => {
  it('saves the provider hint alone without a proof', async () => {
    renderForm();
    await screen.findByDisplayValue('https://idp.example.com/sso');
    expect(screen.queryByText('give-proof')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(api.put).toHaveBeenCalled();
    });
    const body = api.put.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body['proof']).toBeUndefined();
    expect(body['cert']).toBeUndefined();
  });

  it('shows no form when the settings do not load, and Retry brings it', async () => {
    let works = false;
    const answers = api.get.getMockImplementation() as (url: string) => Promise<unknown>;
    api.get.mockImplementation((url: string) =>
      url === '/v1/sso/settings' && !works ? Promise.reject(new Error('down')) : answers(url),
    );
    renderForm();
    const retry = await screen.findByRole('button', { name: /retry/i });
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
    works = true;
    fireEvent.click(retry);
    expect(await screen.findByDisplayValue('https://idp.example.com/sso')).toBeTruthy();
  });

  it.each([
    [403, 'common.noAccess'],
    [404, 'common.allSiteAccessRequired'],
  ])('says after a %s why the settings no longer open', async (status, text) => {
    api.get.mockRejectedValue(new ApiError(status, null));
    renderForm();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  it('asks for the proof when the identity provider changes and sends it', async () => {
    renderForm();
    const entry = await screen.findByDisplayValue('https://idp.example.com/sso');
    fireEvent.change(entry, { target: { value: 'https://idp2.example.com/sso' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(api.put).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('give-proof'));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(api.put).toHaveBeenCalled();
    });
    const body = api.put.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body['entryPoint']).toBe('https://idp2.example.com/sso');
    expect(body['proof']).toEqual({ kind: 'password', password: 'secret' });
  });
});

describe('SecuritySsoSettings stored certificate (case 759)', () => {
  it('shows a stored certificate as configured, never its value, and sends only a typed one', async () => {
    stored = { ...STORED, 'sso.certEnc': 'CERT-LEAKED' };
    renderForm();
    await screen.findByDisplayValue('https://idp.example.com/sso');
    const cert = document.getElementById('sso-cert') as HTMLTextAreaElement;
    expect(cert.value).toBe('');
    expect(screen.getByText('settings.ssoCertSet')).toBeTruthy();
    fireEvent.change(cert, { target: { value: 'CERT-TWO' } });
    fireEvent.click(screen.getByText('give-proof'));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(api.put).toHaveBeenCalled();
    });
    expect((api.put.mock.calls[0]?.[1] as Record<string, unknown>)['cert']).toBe('CERT-TWO');
  });

  it('says no certificate is stored when the flag is false', async () => {
    stored = { ...STORED, 'sso.certConfigured': false };
    renderForm();
    await screen.findByDisplayValue('https://idp.example.com/sso');
    expect(screen.queryByText('settings.ssoCertSet')).toBeNull();
  });
});

describe('SecuritySsoSettings default role', () => {
  it('never offers the Fleet Manager or Finance Manager role for auto-provisioned users', async () => {
    stored = { ...STORED, 'sso.autoProvision': true };
    api.get.mockImplementation((url: string) => {
      if (url === '/v1/users/me/mfa') {
        return Promise.resolve({ factorProofKinds: ['password'], mfaMethod: null });
      }
      if (url === '/v1/sso/settings') return Promise.resolve(stored);
      if (url === '/v1/roles') {
        return Promise.resolve([
          { id: 'rol_000000000002', name: 'operator' },
          { id: 'rol_000000000004', name: 'fleet_manager' },
          { id: 'rol_000000000005', name: 'finance_manager' },
        ]);
      }
      return Promise.resolve([]);
    });
    renderForm();
    const select = await screen.findByRole('combobox', { name: /role/i });
    await waitFor(() => {
      expect(select.querySelector('option[value="rol_000000000002"]')).not.toBeNull();
    });
    expect(select.querySelector('option[value="rol_000000000004"]')).toBeNull();
    expect(select.querySelector('option[value="rol_000000000005"]')).toBeNull();
  });

  it('names the missing permission instead of an empty list without users:read', async () => {
    grantedPermissions.delete('users:read');
    try {
      stored = { ...STORED, 'sso.autoProvision': true };
      renderForm();
      expect(await screen.findByTestId('missing-permission')).toBeTruthy();
      expect(api.get).not.toHaveBeenCalledWith('/v1/roles');
    } finally {
      grantedPermissions.add('users:read');
    }
  });
});

describe('SecuritySsoSettings settings reload', () => {
  async function reload(client: QueryClient, next: Record<string, unknown>): Promise<void> {
    stored = next;
    const calls = api.get.mock.calls.filter(([url]) => url === '/v1/sso/settings').length;
    await client.invalidateQueries({ queryKey: ['sso-settings'] });
    await waitFor(() => {
      expect(api.get.mock.calls.filter(([url]) => url === '/v1/sso/settings').length).toBe(
        calls + 1,
      );
    });
  }

  it('keeps unsaved edits when the settings reload', async () => {
    const client = renderForm();
    const entry = await screen.findByDisplayValue('https://idp.example.com/sso');
    fireEvent.change(entry, { target: { value: 'https://edited.example.com/sso' } });
    await reload(client, { ...STORED, 'sso.entryPoint': 'https://other.example.com/sso' });
    expect(screen.getByDisplayValue('https://edited.example.com/sso')).toBeTruthy();
  });

  it('takes the reloaded values while the form is clean', async () => {
    const client = renderForm();
    await screen.findByDisplayValue('https://idp.example.com/sso');
    await reload(client, { ...STORED, 'sso.entryPoint': 'https://reloaded.example.com/sso' });
    expect(await screen.findByDisplayValue('https://reloaded.example.com/sso')).toBeTruthy();
  });

  it('takes the stored values after its own save', async () => {
    api.put.mockImplementation(() => {
      // The server stores the domains as a list.
      stored = { ...STORED, 'sso.allowedDomains': ['a.example', 'b.example'] };
      return Promise.resolve({ success: true });
    });
    const client = renderForm();
    await screen.findByDisplayValue('https://idp.example.com/sso');
    fireEvent.change(screen.getByLabelText('settings.ssoAllowedDomains'), {
      target: { value: 'a.example b.example' },
    });
    fireEvent.click(screen.getByText('give-proof'));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(await screen.findByDisplayValue('a.example, b.example')).toBeTruthy();
    await reload(client, { ...STORED, 'sso.allowedDomains': ['c.example'] });
    expect(await screen.findByDisplayValue('c.example')).toBeTruthy();
  });
});

// Values an older version stored: they never stop the save that switches single sign-on off.
describe('SecuritySsoSettings values of an older version', () => {
  const toggle = (): HTMLElement => screen.getByRole('switch', { name: 'settings.ssoEnabled' });
  const switchOff = async (): Promise<void> => {
    fireEvent.click(toggle());
    fireEvent.click(await screen.findByRole('button', { name: 'common.toggleOff.confirm' }));
  };
  const save = async (): Promise<void> => {
    fireEvent.click(await screen.findByText('give-proof'));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
  };

  it.each([
    ['address', { 'sso.entryPoint': 'not a url' }],
    ['domain', { 'sso.allowedDomains': ['@@'] }],
    ['empty default role', { 'sso.autoProvision': true }],
  ])('switches off with a stored bad %s', async (_name, old) => {
    stored = { ...STORED, ...old };
    renderForm();
    await screen.findByDisplayValue('evtivity-csms');
    await switchOff();
    await save();
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith(
        '/v1/sso/settings',
        expect.objectContaining({ enabled: false }),
      );
    });
  });

  it('keeps a running http address with a warning, and refuses another http address', async () => {
    stored = { ...STORED, 'sso.entryPoint': 'http://idp.example.com/sso' };
    renderForm();
    const address = await screen.findByDisplayValue('http://idp.example.com/sso');
    expect(screen.getByText('settings.ssoEntryPointInsecure')).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue('evtivity-csms'), { target: { value: 'csms-2' } });
    await save();
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: /save/i }).disabled).toBe(false);
    });
    fireEvent.change(address, { target: { value: 'http://other.example.com/sso' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(await screen.findByText('settings.ssoEntryPointInvalid')).toBeTruthy();
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  it('checks everything again when it is switched on', async () => {
    stored = { ...STORED, 'sso.enabled': false, 'sso.entryPoint': 'http://idp.example.com/sso' };
    renderForm();
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/v1/sso/settings');
    });
    fireEvent.click(toggle());
    fireEvent.click(await screen.findByRole('button', { name: /save/i }));
    expect(await screen.findByText('settings.ssoEntryPointInvalid')).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('shows the field of a bad value typed just before switching off', async () => {
    renderForm();
    const address = await screen.findByDisplayValue('https://idp.example.com/sso');
    fireEvent.change(address, { target: { value: 'nonsense' } });
    await switchOff();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(await screen.findByText('settings.ssoEntryPointInvalid')).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();
  });
});
