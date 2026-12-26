// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { get, put } = vi.hoisted(() => ({
  get: vi.fn(() => Promise.resolve({})),
  put: vi.fn(() => Promise.resolve({})),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({
  api: { get, put, post: vi.fn(), delete: vi.fn() },
  getApiErrorFieldDetails: () => ({}),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { CompanySettings } from '../CompanySettings';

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

afterEach(() => {
  cleanup();
  put.mockClear();
});

describe('Company settings: QR code icon', () => {
  it('saves an uploaded SVG under company.qrCodeIcon', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <CompanySettings settings={{}} svgDataUri={null} hasIcon={false} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    const input = container.querySelector('input[type="file"][accept=".svg,image/svg+xml"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('no SVG file input');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    fireEvent.change(input, {
      target: { files: [new File([svg], 'icon.svg', { type: 'image/svg+xml' })] },
    });
    await waitFor(() => {
      expect(put).toHaveBeenCalledWith('/v1/settings/company.qrCodeIcon', { value: svg });
    });
    expect(put).not.toHaveBeenCalledWith('/v1/settings/qr_code_icon', expect.anything());
  });
});
