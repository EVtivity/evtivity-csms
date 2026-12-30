// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, toastMock, granted } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
  toastMock: vi.fn(),
  granted: new Set<string>(['settings.system:read', 'settings.system:write']),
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
// The fresh proof step: the account proves itself with its password.
vi.mock('@/components/depot-systems/use-proof-step', () => ({
  useProofStep: () => ({
    needed: true,
    proof: { kind: 'password', password: 'pw' },
    reset: vi.fn(),
    ready: () => true,
    failed: vi.fn(),
    field: () => null,
  }),
  proofBody: () => ({ proof: { kind: 'password', password: 'pw' } }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { LocalControllerCaSettings } from '../LocalControllerCaSettings';
import { LocalControllerRootCaSettings } from '../LocalControllerRootCaSettings';

const CONFIGURED = {
  configured: true,
  source: 'generated',
  createdAt: '2026-12-15T00:00:00.000Z',
  dnsSuffix: 'lc.example.com',
  subject: 'CN=Local Controller CA 2026-12-15',
  serialNumber: '0a',
  validFrom: '2026-12-15T00:00:00.000Z',
  validTo: '2036-12-15T00:00:00.000Z',
  certificate: '-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----',
  weakCurve: false,
};
const NOT_CONFIGURED = {
  configured: false,
  source: null,
  createdAt: null,
  dnsSuffix: null,
  subject: null,
  serialNumber: null,
  validFrom: null,
  validTo: null,
  certificate: null,
  weakCurve: false,
};

function setup(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LocalControllerCaSettings />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  granted.add('settings.system:write');
});

describe('Local Controller CA card', () => {
  it('shows the CA certificate details, never a key field', async () => {
    apiMock.get.mockResolvedValue(CONFIGURED);
    setup();
    expect(await screen.findByText('settings.localControllerCa.configured')).toBeTruthy();
    expect(screen.getByText(CONFIGURED.subject)).toBeTruthy();
    expect(screen.queryByLabelText('settings.localControllerCa.privateKeyPem')).toBeNull();
  });

  it.each([true, false])('advises to replace a P-256 CA only (weakCurve %s)', async (weakCurve) => {
    apiMock.get.mockResolvedValue({ ...CONFIGURED, weakCurve });
    setup();
    await screen.findByText('settings.localControllerCa.configured');
    expect(screen.queryByText('settings.localControllerCa.weakCurve') != null).toBe(weakCurve);
  });

  it('generates a CA with the fresh proof', async () => {
    apiMock.get.mockResolvedValue(NOT_CONFIGURED);
    apiMock.post.mockResolvedValue(CONFIGURED);
    setup();
    fireEvent.click(
      await screen.findByRole('button', { name: 'settings.localControllerCa.generate' }),
    );
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', {
      name: 'settings.localControllerCa.generate',
    });
    fireEvent.click(confirm);
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/settings.localControllerCa.dnsSuffix/), {
      target: { value: ' lc.example.com ' },
    });
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/settings/local-controller-ca/generate', {
        dnsSuffix: 'lc.example.com',
        proof: { kind: 'password', password: 'pw' },
      });
    });
  });

  it('uploads a certificate and key, sending nothing while a field is empty', async () => {
    apiMock.get.mockResolvedValue(NOT_CONFIGURED);
    apiMock.put.mockResolvedValue({ ...CONFIGURED, source: 'uploaded' });
    setup();
    fireEvent.click(
      await screen.findByRole('button', { name: 'settings.localControllerCa.upload' }),
    );
    const dialog = await screen.findByRole('dialog');
    const submit = within(dialog).getByRole('button', {
      name: 'settings.localControllerCa.upload',
    });
    expect(within(dialog).queryByText('validation.required')).toBeNull();
    fireEvent.click(submit);
    // DNS suffix, certificate and private key each say that they are missing.
    expect(within(dialog).getAllByText('validation.required')).toHaveLength(3);
    expect(apiMock.put).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/settings.localControllerCa.certificatePem/), {
      target: { value: 'CERT' },
    });
    fireEvent.change(within(dialog).getByLabelText(/settings.localControllerCa.privateKeyPem/), {
      target: { value: 'KEY' },
    });
    fireEvent.change(within(dialog).getByLabelText(/settings.localControllerCa.dnsSuffix/), {
      target: { value: 'lc.example.com' },
    });
    fireEvent.click(submit);
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/local-controller-ca', {
        certificate: 'CERT',
        privateKey: 'KEY',
        dnsSuffix: 'lc.example.com',
        proof: { kind: 'password', password: 'pw' },
      });
    });
  });

  it('hides Generate and Upload without settings.system:write', async () => {
    granted.delete('settings.system:write');
    apiMock.get.mockResolvedValue(CONFIGURED);
    setup();
    await screen.findByText('settings.localControllerCa.configured');
    expect(
      screen.queryByRole('button', { name: 'settings.localControllerCa.generate' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'settings.localControllerCa.upload' })).toBeNull();
  });
});

describe('CSMS Root CA card', () => {
  it('saves the certificates with the fresh proof', async () => {
    apiMock.get.mockResolvedValue({ certificates: '' });
    apiMock.put.mockResolvedValue({ certificates: 'PEM' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <LocalControllerRootCaSettings />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('settings.localControllerCa.notConfigured')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/settings.localControllerRootCa.certificates/), {
      target: { value: 'PEM' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/local-controller-ca/csms-root', {
        certificates: 'PEM',
        proof: { kind: 'password', password: 'pw' },
      });
    });
    expect(await screen.findByText('settings.localControllerCa.configured')).toBeTruthy();
  });
});
