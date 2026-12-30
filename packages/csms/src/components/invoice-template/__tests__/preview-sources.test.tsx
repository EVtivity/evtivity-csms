// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, perms, previewRequests } = vi.hoisted(() => ({
  getMock: vi.fn(),
  perms: { set: new Set<string>(), allSites: true },
  previewRequests: [] as unknown[],
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
}));
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (p: string) => perms.set.has(p),
  useHasAllSiteAccess: () => perms.allSites,
}));
vi.mock('@/hooks/use-debounced-value', () => ({ useDebouncedValue: <T,>(v: T) => v }));
vi.mock('../LivePdfPreview', () => ({
  LivePdfPreview: ({ request }: { request: unknown }) => {
    previewRequests.push(request);
    return <div data-testid="live-preview" />;
  },
}));

import { PreviewSourcePicker, usePreviewSource } from '../PreviewSourcePicker';
import { InvoicePreviewButton } from '../InvoicePreviewButton';
import { InvoiceTemplatesCard } from '../InvoiceTemplatesCard';

function wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  perms.set = new Set();
  perms.allSites = true;
  previewRequests.length = 0;
});

describe('usePreviewSource', () => {
  it('starts on the driver sample', () => {
    const { result } = renderHook(() => usePreviewSource(), { wrapper });
    expect(result.current.source).toEqual({ sample: 'driver' });
  });

  it('finds a real invoice by its exact number', async () => {
    getMock.mockResolvedValue({ data: [{ id: 'inv_7', invoiceNumber: 'INV-202606-0007' }] });
    const { result } = renderHook(() => usePreviewSource(), { wrapper });
    act(() => {
      result.current.setKind('invoice');
    });
    expect(result.current.source).toBeNull();
    act(() => {
      result.current.setNumber('inv-202606-0007');
    });
    await waitFor(() => {
      expect(result.current.source).toEqual({ invoiceId: 'inv_7' });
    });
    expect(getMock).toHaveBeenCalledWith('/v1/invoices?search=inv-202606-0007&limit=10');
  });

  it('says when no invoice has the number', async () => {
    getMock.mockResolvedValue({ data: [{ id: 'inv_8', invoiceNumber: 'INV-202606-0008' }] });
    const { result } = renderHook(() => usePreviewSource(), { wrapper });
    act(() => {
      result.current.setKind('invoice');
      result.current.setNumber('INV-202606-0007');
    });
    await waitFor(() => {
      expect(result.current.notFound).toBe(true);
    });
  });
});

describe('PreviewSourcePicker', () => {
  function Picker(): React.JSX.Element {
    return <PreviewSourcePicker state={usePreviewSource()} />;
  }

  it('offers a real invoice only with invoices:read', () => {
    render(<Picker />, { wrapper });
    expect(
      screen.queryByRole('option', { name: 'invoiceTemplates.preview.samples.invoice' }),
    ).toBeNull();
    cleanup();
    perms.set = new Set(['payments:read']);
    render(<Picker />, { wrapper });
    expect(
      screen.queryByRole('option', { name: 'invoiceTemplates.preview.samples.invoice' }),
    ).toBeNull();
    cleanup();
    perms.set = new Set(['invoices:read']);
    render(<Picker />, { wrapper });
    expect(
      screen.getByRole('option', { name: 'invoiceTemplates.preview.samples.invoice' }),
    ).toBeTruthy();
  });
});

describe('InvoicePreviewButton', () => {
  it('previews the default template on a driver sample with the unsaved values', async () => {
    perms.set = new Set(['settings.invoiceTemplates:read']);
    getMock.mockImplementation((path: string) =>
      Promise.resolve(
        path === '/v1/invoice-templates'
          ? [
              { id: 'ivt_a', name: 'A', isDefault: false },
              { id: 'ivt_b', name: 'B', isDefault: true },
            ]
          : {
              id: 'ivt_b',
              currentRevision: { document: { style: 'modern' }, letterheadSha256: null },
            },
      ),
    );
    render(<InvoicePreviewButton sourcesOverride={{ 'pdf.footer': 'Hi' }} />, { wrapper });
    fireEvent.click(screen.getByRole('button', { name: /invoiceTemplates.preview.open/ }));
    await screen.findByTestId('live-preview');
    expect(getMock).toHaveBeenCalledWith('/v1/invoice-templates/ivt_b');
    expect(previewRequests.at(-1)).toEqual({
      document: { style: 'modern' },
      letterheadSha256: null,
      language: 'de',
      sample: 'driver',
      sourcesOverride: { 'pdf.footer': 'Hi' },
    });
  });

  it('is hidden for a user without access to every site, whom the API refuses', () => {
    perms.set = new Set(['settings.invoiceTemplates:read']);
    perms.allSites = false;
    render(<InvoicePreviewButton sourcesOverride={{}} />, { wrapper });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is hidden without the template read permission', () => {
    render(<InvoicePreviewButton sourcesOverride={{}} />, { wrapper });
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('InvoiceTemplatesCard', () => {
  it('links to the templates with the read permission only', () => {
    render(<InvoiceTemplatesCard />, { wrapper });
    expect(screen.queryByTestId('invoice-templates-card')).toBeNull();
    cleanup();
    perms.set = new Set(['settings.invoiceTemplates:read']);
    render(<InvoiceTemplatesCard />, { wrapper });
    expect(
      screen.getByRole('link', { name: /invoiceTemplates.settingsCard.open/ }).getAttribute('href'),
    ).toBe('/settings/invoice-templates');
  });
});
