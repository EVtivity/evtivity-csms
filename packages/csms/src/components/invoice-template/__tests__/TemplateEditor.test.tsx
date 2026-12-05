// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDetail } from '@/lib/invoice-templates';

const { putMock, getMock, wide, previewRequests } = vi.hoisted(() => ({
  putMock: vi.fn(),
  getMock: vi.fn(),
  wide: { value: true },
  previewRequests: [] as unknown[],
}));

const uiLanguage = vi.hoisted(() => ({ value: 'en' }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: uiLanguage.value },
  }),
}));
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super('api');
    }
  }
  return {
    api: { put: putMock, get: getMock, post: vi.fn() },
    ApiError,
    getApiErrorCode: () => null,
  };
});
vi.mock('@/lib/auth', () => ({ useHasPermission: () => true }));
vi.mock('@/hooks/use-company-currency', () => ({
  useCompanyCurrency: () => ({ currency: 'EUR', isLoading: false, refetch: vi.fn() }),
}));
vi.mock('@/hooks/use-media-query', () => ({
  LG_MEDIA_QUERY: 'lg',
  useMediaQuery: () => wide.value,
}));
vi.mock('../LivePdfPreview', () => ({
  LivePdfPreview: ({ request }: { request: unknown }) => {
    previewRequests.push(request);
    return <div data-testid="live-preview" />;
  },
}));
vi.mock('../TextsFields', () => ({ TextsFields: () => <div data-testid="texts" /> }));
vi.mock('../LabelsFields', () => ({
  LabelsFields: () => <div data-testid="labels" />,
  uiInvoiceLanguage: (language: string) =>
    ['en', 'de', 'es', 'zh', 'zh-TW'].includes(language) ? language : 'en',
}));

import { TemplateEditor } from '../TemplateEditor';
import { ApiError } from '@/lib/api';

function template(overrides: Partial<InvoiceTemplateDetail> = {}): InvoiceTemplateDetail {
  return {
    id: 'ivt_custom',
    name: 'Fleet Blue',
    isSystem: false,
    isDefault: false,
    archivedAt: null,
    revision: 3,
    style: 'classic',
    updatedAt: '2026-12-01T00:00:00Z',
    currentRevision: {
      id: 'ivr_3',
      revision: 3,
      document: structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic),
      letterheadSha256: null,
    },
    warnings: [],
    zeroRateInUse: false,
    companyCountry: 'DE',
    companyCurrency: 'EUR',
    assignedFleets: 0,
    assignedDrivers: 0,
    ...overrides,
  };
}

function renderEditor(tpl = template(), canWrite = true): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TemplateEditor template={tpl} canWrite={canWrite} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  uiLanguage.value = 'en';
  cleanup();
  vi.clearAllMocks();
  wide.value = true;
  previewRequests.length = 0;
});

describe('TemplateEditor', () => {
  it('saves the whole document with the name and shows the revision', async () => {
    putMock.mockResolvedValue(template());
    renderEditor();
    expect(screen.getByText('invoiceTemplates.revisionValue:{"revision":3}')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), {
      target: { value: 'Fleet Green' },
    });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    const [path, body] = putMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe('/v1/invoice-templates/ivt_custom');
    expect(body.name).toBe('Fleet Green');
    expect(body.letterheadSha256).toBeNull();
    expect((body.document as { style: string }).style).toBe('classic');
  });

  it('blocks Save on a problem the save rules find', () => {
    const tpl = template();
    tpl.currentRevision.document.letterheadCarriesSellerDetails = true;
    renderEditor(tpl);
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    const problems = screen.getByTestId('template-problems');
    expect(within(problems).getByText(/seller_details_need_letterhead/)).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('blocks Save on a missing item of the company country rules profile, only warns for General', () => {
    const tpl = template();
    tpl.currentRevision.document.blocks = tpl.currentRevision.document.blocks.map((b) =>
      b.type === 'taxSummary' ? { ...b, visible: false } : b,
    );
    renderEditor(tpl);
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    const problems = screen.getByTestId('template-problems');
    expect(within(problems).getByText(/rules_missing/)).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
    cleanup();
    const general = template({ companyCountry: 'US' });
    general.currentRevision.document = tpl.currentRevision.document;
    renderEditor(general);
    expect(screen.queryByTestId('template-problems')).toBeNull();
    expect(
      within(screen.getByTestId('template-warnings')).getAllByText(/rules_warning/).length,
    ).toBe(1);
  });

  it('checks the draft against the chosen rules profile in the Invoice Rules card', () => {
    renderEditor();
    expect(within(screen.getByTestId('rules-checklist')).getAllByRole('listitem')).toHaveLength(21);
    fireEvent.change(screen.getByLabelText('invoiceTemplates.rules.profile'), {
      target: { value: 'general' },
    });
    expect(within(screen.getByTestId('rules-checklist')).getAllByRole('listitem')).toHaveLength(6);
  });

  it('shows the problems a refused save returns', async () => {
    putMock.mockRejectedValue(
      new ApiError(400, {
        code: 'VALIDATION_ERROR',
        details: { problems: ['document_too_large'] },
      }),
    );
    renderEditor();
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), { target: { value: 'Y' } });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    expect(await screen.findByText(/invoiceTemplates\.codes\.document_too_large/)).toBeTruthy();
  });

  it('shows warnings without blocking Save', () => {
    const tpl = template();
    tpl.currentRevision.document.addressPreset = 'din5008A';
    renderEditor(tpl);
    expect(
      within(screen.getByTestId('template-warnings')).getByText(/din_preset_unverified/),
    ).toBeTruthy();
  });

  it('asks once for the empty exemption notes, naming the languages, while 0 % tax is in use', () => {
    renderEditor(template({ zeroRateInUse: true }));
    const items = within(screen.getByTestId('template-warnings')).getAllByText(
      /zero_rate_note_empty/,
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain('invoiceTemplates.languages.en');
    expect(items[0]?.textContent).toContain('invoiceTemplates.languages.zh-TW');
  });

  it('refuses Save with empty exemption notes under DE while 0 % tax is in use', () => {
    renderEditor(template({ zeroRateInUse: true }));
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), { target: { value: 'Z' } });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    expect(within(screen.getByTestId('template-problems')).getByText(/exemptionNote/)).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('rules-item-exemptionNote').dataset['status']).toBe('missing');
  });

  it('warns about the currency when an EU company bills in another currency', () => {
    renderEditor(template({ companyCountry: 'FR', companyCurrency: 'USD' }));
    expect(
      within(screen.getByTestId('template-warnings')).getAllByText(/rules_warning/).length,
    ).toBe(1);
    expect(screen.getByTestId('rules-item-currency').dataset['status']).toBe('missing');
    expect(screen.queryByTestId('template-problems')).toBeNull();
  });

  it('does not ask for exemption notes while no tariff bills at 0 % tax', () => {
    renderEditor(template({ zeroRateInUse: false }));
    expect(screen.queryByText(/zero_rate_note_empty/)).toBeNull();
  });

  it('follows a UI language switch until the user picks an invoice language', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <TemplateEditor template={template()} canWrite />
      </QueryClientProvider>
    );
    const view = render(tree());
    const select = (): HTMLSelectElement =>
      screen.getByLabelText<HTMLSelectElement>('invoiceTemplates.language');
    expect(select().value).toBe('en');
    uiLanguage.value = 'de';
    view.rerender(tree());
    expect(select().value).toBe('de');
    fireEvent.change(select(), { target: { value: 'es' } });
    uiLanguage.value = 'zh';
    view.rerender(tree());
    expect(select().value).toBe('es');
  });

  it('blocks Save on a modern accent too light for its text and on a blank label', () => {
    const tpl = template();
    tpl.currentRevision.document.style = 'modern';
    tpl.currentRevision.document.accentColor = '#ffff00';
    tpl.currentRevision.document.labels.en.total = ' ';
    renderEditor(tpl);
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    const problems = screen.getByTestId('template-problems');
    expect(within(problems).getByText(/accent_low_contrast/)).toBeTruthy();
    expect(within(problems).getByText(/label_empty/)).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('previews the draft beside the form from lg and behind a tab below it', () => {
    renderEditor();
    expect(screen.getByTestId('live-preview')).toBeTruthy();
    expect(previewRequests.at(-1)).toMatchObject({ language: 'en', sample: 'driver' });
    cleanup();
    wide.value = false;
    renderEditor();
    expect(screen.getByRole('tab', { name: 'invoiceTemplates.tabs.preview' })).toBeTruthy();
  });

  it('previews and saves the page number corner, seller and recipient fields', async () => {
    putMock.mockResolvedValue(template());
    renderEditor();
    fireEvent.click(screen.getByLabelText('invoiceTemplates.pageNumberPositions.bottomLeft'));
    fireEvent.change(
      within(screen.getByTestId('invoice-seller-field-phone')).getByRole('combobox'),
      { target: { value: 'footer' } },
    );
    fireEvent.click(
      within(screen.getByTestId('invoice-recipient-field-email')).getByRole('checkbox'),
    );
    const previewed = (previewRequests.at(-1) as { document: InvoiceTemplateDocument }).document;
    expect(previewed.pageNumber.position).toBe('bottomLeft');
    expect(previewed.sellerFields.find((f) => f.field === 'phone')?.placement).toBe('footer');
    expect(previewed.recipientFields.find((f) => f.field === 'email')?.visible).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    const [, body] = putMock.mock.calls[0] as [string, { document: InvoiceTemplateDocument }];
    expect(body.document.pageNumber.position).toBe('bottomLeft');
    expect(body.document.recipientFields.find((f) => f.field === 'email')?.visible).toBe(false);
  });

  it('previews and saves a column format and the description parts', async () => {
    putMock.mockResolvedValue(template());
    renderEditor();
    const net = screen.getByTestId('invoice-column-net');
    fireEvent.click(
      within(net).getByRole('button', { name: /invoiceTemplates.columnFormat.title/ }),
    );
    fireEvent.click(within(net).getByLabelText('invoiceTemplates.columnFormat.bold'));
    fireEvent.click(
      within(screen.getByTestId('invoice-description-part-transactionId')).getByRole('checkbox'),
    );
    const previewed = (previewRequests.at(-1) as { document: InvoiceTemplateDocument }).document;
    expect(previewed.columns.find((c) => c.key === 'net')?.format.weight).toBe('bold');
    expect(previewed.description.parts).toContain('transactionId');
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    const [, body] = putMock.mock.calls[0] as [string, { document: InvoiceTemplateDocument }];
    expect(body.document.columns.find((c) => c.key === 'net')?.format.weight).toBe('bold');
    expect(body.document.description.parts).toContain('transactionId');
  });

  it('is read-only without write permission', () => {
    renderEditor(template(), false);
    expect(screen.queryByRole('button', { name: /common.save/ })).toBeNull();
    expect(screen.getByLabelText('invoiceTemplates.name').matches(':disabled')).toBe(true);
  });
});
