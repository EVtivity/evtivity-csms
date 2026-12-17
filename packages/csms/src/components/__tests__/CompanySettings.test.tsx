// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { putMock, getMock } = vi.hoisted(() => ({
  putMock: vi.fn(),
  getMock: vi.fn((): Promise<unknown> => Promise.reject(new Error('not mocked'))),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { basis?: string }) =>
      options?.basis != null ? `${key}:${options.basis}` : key,
  }),
}));

vi.mock('@/lib/api', () => ({
  api: { put: putMock, get: getMock, delete: vi.fn() },
  ApiError: class ApiError extends Error {},
}));

vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { CompanySettings } from '../settings/CompanySettings';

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

function renderSettings(settings: Record<string, unknown>): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <CompanySettings settings={settings} svgDataUri={null} hasIcon={false} />
    </QueryClientProvider>,
  );
}

const SETTINGS = {
  'company.name': 'EVtivity',
  'company.currency': 'EUR',
  'company.priceDisplay': 'gross',
  'company.taxBasis': 'net',
};

function taxBasisSelect(): HTMLSelectElement {
  return document.getElementById('company-tax-basis') as HTMLSelectElement;
}

function submit(): void {
  const form = taxBasisSelect().closest('form');
  if (form == null) throw new Error('form not found');
  fireEvent.submit(form);
}

function taxBasisPut(): unknown[] | undefined {
  return putMock.mock.calls.find((c) => c[0] === '/v1/settings/company.taxBasis') as
    | unknown[]
    | undefined;
}

afterEach(() => {
  cleanup();
  putMock.mockReset();
});

describe('CompanySettings tax basis', () => {
  it('shows the saved tax basis with its description', () => {
    renderSettings({ ...SETTINGS, 'company.taxBasis': 'gross' });
    expect(taxBasisSelect().value).toBe('gross');
    expect(screen.getByText('settings.companyTaxBasisHelper')).toBeTruthy();
  });

  it('saves without confirmation when the tax basis is unchanged', async () => {
    putMock.mockResolvedValue({});
    renderSettings(SETTINGS);
    submit();
    await waitFor(() => {
      expect(taxBasisPut()).toEqual(['/v1/settings/company.taxBasis', { value: 'net' }]);
    });
    expect(screen.queryByText('settings.companyTaxBasisConfirmTitle')).toBeNull();
  });

  it('asks for confirmation before saving a changed tax basis', async () => {
    putMock.mockResolvedValue({});
    renderSettings(SETTINGS);
    fireEvent.change(taxBasisSelect(), { target: { value: 'gross' } });
    submit();

    expect(screen.getByText('settings.companyTaxBasisConfirmTitle')).toBeTruthy();
    expect(
      screen.getByText('settings.companyTaxBasisConfirmDescription:settings.companyTaxBasisGross'),
    ).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /settings\.companyTaxBasisConfirm$/ }));
    await waitFor(() => {
      expect(taxBasisPut()).toEqual(['/v1/settings/company.taxBasis', { value: 'gross' }]);
    });
  });

  it('saves nothing when the confirmation is cancelled', () => {
    renderSettings(SETTINGS);
    fireEvent.change(taxBasisSelect(), { target: { value: 'gross' } });
    submit();
    fireEvent.click(screen.getByRole('button', { name: /common\.cancel/ }));
    expect(putMock).not.toHaveBeenCalled();
  });
});

describe('CompanySettings images', () => {
  it('offers Upload with a replace hint and no Remove for each stored image', () => {
    renderSettings({
      ...SETTINGS,
      'company.logo': 'data:image/png;base64,AAAA',
      'company.favicon': 'data:image/png;base64,AAAA',
      'company.ogImage': 'data:image/png;base64,AAAA',
    });
    expect(screen.getByText('settings.uploadLogo')).toBeTruthy();
    expect(screen.getByText('settings.uploadFavicon')).toBeTruthy();
    expect(screen.getByText('settings.uploadOgImage')).toBeTruthy();
    expect(screen.getByText('settings.uploadSvg')).toBeTruthy();
    expect(screen.getAllByText(/settings\.uploadReplacesHint/)).toHaveLength(4);
    expect(screen.queryByText(/settings\.remove/)).toBeNull();
  });
});

describe('CompanySettings week start', () => {
  function weekStartSelect(): HTMLSelectElement {
    return document.getElementById('company-week-start') as HTMLSelectElement;
  }
  function weekStartPut(): unknown[] | undefined {
    return putMock.mock.calls.find((c) => c[0] === '/v1/settings/company.weekStart') as
      | unknown[]
      | undefined;
  }

  it('shows Monday for an unset value and Sunday when stored', () => {
    renderSettings(SETTINGS);
    expect(weekStartSelect().value).toBe('monday');
    cleanup();
    renderSettings({ ...SETTINGS, 'company.weekStart': 'sunday' });
    expect(weekStartSelect().value).toBe('sunday');
    expect(screen.getByText('settings.companyWeekStartHelper')).toBeTruthy();
  });

  it('saves a changed week start', async () => {
    putMock.mockResolvedValue({});
    renderSettings(SETTINGS);
    fireEvent.change(weekStartSelect(), { target: { value: 'sunday' } });
    submit();
    await waitFor(() => {
      expect(weekStartPut()).toEqual(['/v1/settings/company.weekStart', { value: 'sunday' }]);
    });
  });
});

describe('CompanySettings portal URL origin proof (release review AZ-L1)', () => {
  function portalInput(): HTMLInputElement {
    return document.getElementById('company-portal-url') as HTMLInputElement;
  }
  function portalPut(): unknown[] | undefined {
    return putMock.mock.calls.find((c) => c[0] === '/v1/settings/company.portalUrl') as
      | unknown[]
      | undefined;
  }

  it('asks for a fresh proof before it moves the portal URL to another host, and sends it', async () => {
    getMock.mockResolvedValue({ mfaMethod: null, factorProofKinds: ['password'] });
    putMock.mockResolvedValue({});
    renderSettings({ ...SETTINGS, 'company.portalUrl': 'https://portal.example.com' });
    fireEvent.change(portalInput(), { target: { value: 'https://other.example.com' } });
    const password = (await waitFor(() => {
      const el = document.getElementById('company-portal-url-proof-password');
      if (el == null) throw new Error('no proof field');
      return el;
    })) as HTMLInputElement;
    submit();
    expect(putMock).not.toHaveBeenCalled();
    fireEvent.change(password, { target: { value: 'TestPassword1' } });
    submit();
    await waitFor(() => {
      expect(portalPut()).toBeDefined();
    });
    expect(portalPut()?.[1]).toEqual({
      value: 'https://other.example.com',
      proof: { kind: 'password', password: 'TestPassword1' },
    });
  });

  it('asks no proof for a path on the same host', async () => {
    getMock.mockResolvedValue({ mfaMethod: null, factorProofKinds: ['password'] });
    putMock.mockResolvedValue({});
    renderSettings({ ...SETTINGS, 'company.portalUrl': 'https://portal.example.com' });
    fireEvent.change(portalInput(), { target: { value: 'https://portal.example.com/app' } });
    submit();
    await waitFor(() => {
      expect(portalPut()).toBeDefined();
    });
    expect(portalPut()?.[1]).toEqual({ value: 'https://portal.example.com/app' });
    expect(document.getElementById('company-portal-url-proof-password')).toBeNull();
  });
});
