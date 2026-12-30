// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDetail } from '@/lib/invoice-templates';

const { putMock, getMock, wide, previewRequests, preview } = vi.hoisted(() => ({
  putMock: vi.fn(),
  getMock: vi.fn(),
  wide: { value: true },
  previewRequests: [] as unknown[],
  preview: { onProblems: null as ((problems: string[]) => void) | null },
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
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/hooks/use-company-currency', () => ({
  useCompanyCurrency: () => ({ currency: 'EUR', isLoading: false, refetch: vi.fn() }),
}));
vi.mock('@/hooks/use-media-query', () => ({
  LG_MEDIA_QUERY: 'lg',
  useMediaQuery: () => wide.value,
}));
vi.mock('../LivePdfPreview', () => ({
  LivePdfPreview: ({
    request,
    onProblems,
  }: {
    request: unknown;
    onProblems?: (problems: string[]) => void;
  }) => {
    previewRequests.push(request);
    preview.onProblems = onProblems ?? null;
    return <div data-testid="live-preview" />;
  },
}));
vi.mock('../TextsFields', () => ({
  TextsFields: ({ language }: { language: string }) => (
    <div data-testid="texts" data-language={language} />
  ),
}));
vi.mock('../LabelsFields', () => ({
  LabelsFields: ({ language }: { language: string }) => (
    <div data-testid="labels" data-language={language} />
  ),
  uiInvoiceLanguage: (language: string) =>
    ['en', 'de', 'es', 'zh', 'zh-TW'].includes(language) ? language : 'en',
}));

import { TemplateEditor } from '../TemplateEditor';
import { EDITOR_SECTIONS, type EditorSection } from '../editor-sections';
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

function sectionToggle(id: EditorSection): HTMLElement {
  const toggle = within(screen.getByTestId(`template-section-${id}`)).getAllByRole('button')[0];
  if (toggle == null) throw new Error(`no toggle for ${id}`);
  return toggle;
}

/** Every section starts closed; most tests open them all first. */
function renderEditor(tpl = template(), canWrite = true, openSections = true): void {
  // The save reads the stored template first.
  getMock.mockResolvedValue(tpl);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TemplateEditor template={tpl} canWrite={canWrite} />
    </QueryClientProvider>,
  );
  if (!openSections) return;
  for (const id of EDITOR_SECTIONS) fireEvent.click(sectionToggle(id));
}

afterEach(() => {
  uiLanguage.value = 'en';
  cleanup();
  vi.clearAllMocks();
  wide.value = true;
  previewRequests.length = 0;
  preview.onProblems = null;
});

const topPicker = (): HTMLSelectElement =>
  document.getElementById('invoice-template-language') as HTMLSelectElement;
const previewPicker = (): HTMLSelectElement =>
  document.getElementById('invoice-preview-language') as HTMLSelectElement;
const optionText = (select: HTMLSelectElement, language: string): string =>
  select.querySelector(`option[value="${language}"]`)?.textContent ?? '';

function submit(): void {
  fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), { target: { value: 'X' } });
  fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
}

function openNetFormat(): HTMLElement {
  const net = screen.getByTestId('invoice-column-net');
  fireEvent.click(within(net).getByRole('button', { name: /invoiceTemplates.columnFormat.title/ }));
  return net;
}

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

  it('names the loaded template, so the API keeps what another user saved meanwhile', async () => {
    putMock.mockResolvedValue(template());
    renderEditor();
    const loaded = template();
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), {
      target: { value: 'Fleet Green' },
    });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    expect(putMock.mock.calls[0]?.[1]).toMatchObject({
      name: 'Fleet Green',
      document: loaded.currentRevision.document,
      base: {
        name: loaded.name,
        document: loaded.currentRevision.document,
        letterheadSha256: loaded.currentRevision.letterheadSha256,
      },
    });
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
    tpl.currentRevision.letterheadSha256 = 'a'.repeat(64);
    tpl.currentRevision.document.letterheadCarriesSellerDetails = true;
    renderEditor(tpl);
    expect(
      within(screen.getByTestId('template-warnings')).getByText(/seller_details_on_letterhead/),
    ).toBeTruthy();
  });

  it('asks for the empty exemption note of the picked language and names the others, while 0 % tax is in use', () => {
    renderEditor(template({ zeroRateInUse: true }));
    const warnings = screen.getByTestId('template-warnings');
    const items = within(warnings).getAllByText(/zero_rate_note_empty/);
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain('invoiceTemplates.languages.en');
    expect(items[0]?.textContent).not.toContain('invoiceTemplates.languages.zh-TW');
    const others = within(warnings).getByTestId('template-warnings-other-languages');
    expect(others.textContent).toContain('invoiceTemplates.languages.zh-TW');
    expect(others.textContent).not.toContain('invoiceTemplates.languages.en');
  });

  it('refuses Save with empty exemption notes under DE while 0 % tax is in use', () => {
    renderEditor(template({ zeroRateInUse: true }));
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), { target: { value: 'Z' } });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    expect(within(screen.getByTestId('template-problems')).getByText(/exemptionNote/)).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('rules-item-exemptionNote').dataset['state']).toBe('problem');
  });

  it('warns about the currency when an EU company bills in another currency', () => {
    renderEditor(template({ companyCountry: 'FR', companyCurrency: 'USD' }));
    expect(
      within(screen.getByTestId('template-warnings')).getAllByText(/rules_warning/).length,
    ).toBe(1);
    expect(screen.getByTestId('rules-item-currency').dataset['state']).toBe('warning');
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
    const select = topPicker;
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

  it('pins the preview beside the form from lg so its pages scroll on their own', () => {
    renderEditor();
    const column = screen.getByTestId('template-preview-column');
    expect(column.className.split(' ')).toEqual(
      expect.arrayContaining(['sticky', 'top-0', 'max-h-dvh', 'overflow-y-auto']),
    );
    expect(within(column).getByTestId('live-preview')).toBeTruthy();
    cleanup();
    wide.value = false;
    renderEditor();
    expect(screen.queryByTestId('template-preview-column')).toBeNull();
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

  it('puts one invoice language picker at the top that drives every per-language section and the preview', () => {
    renderEditor();
    const net = openNetFormat();
    expect(net.querySelector('#invoice-column-net-caption-en')).not.toBeNull();
    fireEvent.change(topPicker(), { target: { value: 'de' } });
    expect(screen.getByTestId('texts').dataset['language']).toBe('de');
    expect(screen.getByTestId('labels').dataset['language']).toBe('de');
    expect(net.querySelector('#invoice-column-net-caption-de')).not.toBeNull();
    expect(net.querySelector('#invoice-column-net-caption-en')).toBeNull();
    expect(previewRequests.at(-1)).toMatchObject({ language: 'de' });
    expect(previewPicker().value).toBe('de');
  });

  it('shares the language between the preview picker and the editor fields', () => {
    renderEditor();
    fireEvent.change(previewPicker(), { target: { value: 'es' } });
    expect(topPicker().value).toBe('es');
    expect(screen.getByTestId('texts').dataset['language']).toBe('es');
    expect(previewRequests.at(-1)).toMatchObject({ language: 'es' });
  });

  it('keeps the edits of every language while switching and saves them all', async () => {
    putMock.mockResolvedValue(template());
    renderEditor();
    const net = openNetFormat();
    fireEvent.change(net.querySelector('#invoice-column-net-caption-en') as Element, {
      target: { value: 'Net EN' },
    });
    fireEvent.change(topPicker(), { target: { value: 'de' } });
    fireEvent.change(net.querySelector('#invoice-column-net-caption-de') as Element, {
      target: { value: 'Netto DE' },
    });
    fireEvent.change(topPicker(), { target: { value: 'en' } });
    expect(net.querySelector<HTMLInputElement>('#invoice-column-net-caption-en')?.value).toBe(
      'Net EN',
    );
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    const [, body] = putMock.mock.calls[0] as [string, { document: InvoiceTemplateDocument }];
    expect(body.document.labels.en['columns.net']).toBe('Net EN');
    expect(body.document.labels.de['columns.net']).toBe('Netto DE');
  });

  it('shows the problems of the picked language only and names the languages that have others', () => {
    const tpl = template();
    tpl.currentRevision.document.labels.de.title = ' ';
    tpl.currentRevision.document.letterheadCarriesSellerDetails = true;
    renderEditor(tpl);
    submit();
    expect(putMock).not.toHaveBeenCalled();
    const problems = screen.getByTestId('template-problems');
    expect(within(problems).queryByText(/label_empty/)).toBeNull();
    expect(within(problems).getByText(/seller_details_need_letterhead/)).toBeTruthy();
    const others = within(problems).getByTestId('template-problems-other-languages');
    expect(others.textContent).toContain('invoiceTemplates.languages.de');
    expect(others.textContent).not.toContain('invoiceTemplates.languages.es');
    fireEvent.change(topPicker(), { target: { value: 'de' } });
    const german = screen.getByTestId('template-problems');
    expect(within(german).getByText(/label_empty/)).toBeTruthy();
    expect(within(german).queryByTestId('template-problems-other-languages')).toBeNull();
  });

  it('names the other languages when every problem is in another language', () => {
    const tpl = template();
    tpl.currentRevision.document.labels.zh.title = '';
    renderEditor(tpl);
    submit();
    expect(putMock).not.toHaveBeenCalled();
    const problems = screen.getByTestId('template-problems');
    expect(within(problems).queryAllByRole('listitem')).toHaveLength(0);
    expect(within(problems).getByTestId('template-problems-other-languages').textContent).toContain(
      'invoiceTemplates.languages.zh',
    );
  });

  it('marks each other language in both pickers with its problems and warnings', () => {
    const tpl = template({ zeroRateInUse: true });
    tpl.currentRevision.document.labels.de.title = ' ';
    tpl.currentRevision.document.labels.de.total = ' ';
    for (const language of ['en', 'es', 'zh', 'zh-TW'] as const) {
      tpl.currentRevision.document.texts[language].zeroRateNote = 'Exempt';
    }
    renderEditor(tpl);
    for (const select of [topPicker(), previewPicker()]) {
      const german = optionText(select, 'de');
      expect(german).toContain('invoiceTemplates.languagePicker.marked');
      // Two blank labels and the exemption note rules item; the empty note warning.
      expect(german).toContain('languagePicker.problems:{\\"count\\":3}');
      expect(german).toContain('languagePicker.warnings:{\\"count\\":1}');
      expect(optionText(select, 'es')).toBe('invoiceTemplates.languages.es');
      // The picked language is not marked: its codes show in the lists.
      expect(optionText(select, 'en')).toBe('invoiceTemplates.languages.en');
    }
    fireEvent.change(topPicker(), { target: { value: 'de' } });
    expect(optionText(topPicker(), 'de')).toBe('invoiceTemplates.languages.de');
    expect(optionText(previewPicker(), 'en')).toBe('invoiceTemplates.languages.en');
  });

  it('shows the column width problems of the live preview as soon as it renders', () => {
    renderEditor();
    expect(screen.queryByTestId('template-preview-problems')).toBeNull();
    act(() => {
      preview.onProblems?.(['column_too_narrow:net']);
    });
    const shown = screen.getByTestId('template-preview-problems');
    expect(within(shown).getByText(/column_too_narrow/)).toBeTruthy();
    expect(within(shown).getByText('invoiceTemplates.previewProblemsTitle')).toBeTruthy();
    act(() => {
      preview.onProblems?.([]);
    });
    expect(screen.queryByTestId('template-preview-problems')).toBeNull();
  });

  it('shows a width problem once when the refused save names it too', async () => {
    putMock.mockRejectedValue(
      new ApiError(400, {
        code: 'VALIDATION_ERROR',
        details: { problems: ['column_too_narrow:net'] },
      }),
    );
    renderEditor();
    act(() => {
      preview.onProblems?.(['column_too_narrow:net']);
    });
    submit();
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    await screen.findByTestId('template-problems');
    expect(screen.queryByTestId('template-preview-problems')).toBeNull();
    expect(screen.getAllByText(/column_too_narrow/)).toHaveLength(1);
  });
});

describe('TemplateEditor sections', () => {
  const expanded = (id: EditorSection): string | null =>
    sectionToggle(id).getAttribute('aria-expanded');

  it('starts every section below the Invoice Language card closed and opens one on click', () => {
    renderEditor(template(), true, false);
    for (const id of EDITOR_SECTIONS) expect(expanded(id)).toBe('false');
    expect(screen.queryByLabelText('invoiceTemplates.name')).toBeNull();
    expect(screen.queryByTestId('texts')).toBeNull();
    // The language card and the preview stay as they were.
    expect(document.getElementById('invoice-template-language')).not.toBeNull();
    expect(screen.getByTestId('live-preview')).toBeTruthy();
    fireEvent.click(sectionToggle('texts'));
    expect(expanded('texts')).toBe('true');
    expect(screen.getByTestId('texts')).toBeTruthy();
    expect(expanded('style')).toBe('false');
    fireEvent.click(sectionToggle('texts'));
    expect(screen.queryByTestId('texts')).toBeNull();
  });

  it('lets a reader without write permission open a section', () => {
    renderEditor(template(), false, false);
    // A browser fires no click on a disabled button, so the header must stay enabled.
    expect(sectionToggle('style').matches(':disabled')).toBe(false);
    fireEvent.click(sectionToggle('style'));
    expect(screen.getByLabelText('invoiceTemplates.name').matches(':disabled')).toBe(true);
  });

  it('lets a reader open the format of a column, with its fields off', () => {
    renderEditor(template(), false, false);
    fireEvent.click(sectionToggle('columns'));
    const format = within(screen.getByTestId('invoice-column-description-details')).getByRole(
      'button',
    );
    expect(format.matches(':disabled')).toBe(false);
    fireEvent.click(format);
    const fields = within(screen.getByTestId('column-list')).getAllByRole('combobox');
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.every((field) => field.matches(':disabled'))).toBe(true);
  });

  it('marks a closed section with the problems and warnings of the picked language', () => {
    const tpl = template();
    tpl.currentRevision.letterheadSha256 = 'a'.repeat(64);
    tpl.currentRevision.document.letterheadCarriesSellerDetails = true;
    tpl.currentRevision.document.labels.de.title = ' ';
    tpl.currentRevision.document.numbering.invoicePattern = 'INV';
    renderEditor(tpl, true, false);
    const style = screen.getByTestId('template-section-style-marker');
    expect(style.textContent).toContain('languagePicker.warnings:{"count":1}');
    expect(style.textContent).not.toContain('languagePicker.problems');
    const numbering = screen.getByTestId('template-section-numbering-marker');
    expect(numbering.textContent).toContain('languagePicker.problems:{"count":1}');
    // The blank German label counts only while German is picked.
    expect(screen.queryByTestId('template-section-texts-marker')).toBeNull();
    fireEvent.change(document.getElementById('invoice-template-language') as HTMLElement, {
      target: { value: 'de' },
    });
    expect(screen.getByTestId('template-section-texts-marker').textContent).toContain(
      'languagePicker.problems:{"count":1}',
    );
    expect(screen.queryByTestId('template-section-columns-marker')).toBeNull();
  });

  it('marks the columns section with a width problem of the live preview', () => {
    renderEditor(template(), true, false);
    act(() => {
      preview.onProblems?.(['column_too_narrow:net']);
    });
    expect(screen.getByTestId('template-section-columns-marker').textContent).toContain(
      'languagePicker.problems:{"count":1}',
    );
  });

  it('opens the sections that hold the problems of a refused save', () => {
    const tpl = template();
    tpl.currentRevision.document.letterheadCarriesSellerDetails = true;
    tpl.currentRevision.document.numbering.invoicePattern = 'INV';
    renderEditor(tpl, true, false);
    // Save is off until a change; Enter in a field submits the form the same way.
    const form = screen.getByRole('button', { name: /common.save/ }).closest('form');
    if (form == null) throw new Error('no form');
    fireEvent.submit(form);
    expect(putMock).not.toHaveBeenCalled();
    expect(expanded('style')).toBe('true');
    expect(expanded('numbering')).toBe('true');
    expect(expanded('texts')).toBe('false');
    expect(expanded('columns')).toBe('false');
  });

  it('opens the style section for a missing name', () => {
    renderEditor(template(), true, false);
    fireEvent.click(sectionToggle('style'));
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), { target: { value: ' ' } });
    fireEvent.click(sectionToggle('style'));
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    expect(expanded('style')).toBe('true');
    expect(screen.getByText('invoiceTemplates.nameRequired')).toBeTruthy();
  });

  it('opens the section that holds a problem the server refused', async () => {
    putMock.mockRejectedValue(
      new ApiError(400, {
        code: 'VALIDATION_ERROR',
        details: { problems: ['column_too_narrow:net'] },
      }),
    );
    renderEditor(template(), true, false);
    fireEvent.click(sectionToggle('style'));
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), { target: { value: 'Z' } });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(expanded('columns')).toBe('true');
    });
    expect(expanded('numbering')).toBe('false');
  });
});
