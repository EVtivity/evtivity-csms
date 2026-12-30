// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A value the document cannot hold stays on screen and stops Save (the settings plan of
// 2026-12-29: a template never stores another value than the one on the screen). Uses the
// real field components; only the preview, the network and the rich text editor are stand-ins.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDetail } from '@/lib/invoice-templates';

const { putMock } = vi.hoisted(() => ({ putMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => ({
  api: { put: putMock, get: vi.fn(), post: vi.fn() },
  ApiError: class ApiError extends Error {},
  getApiErrorCode: () => null,
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/hooks/use-company-currency', () => ({
  useCompanyCurrency: () => ({ currency: 'EUR', isLoading: false, refetch: vi.fn() }),
}));
vi.mock('@/hooks/use-media-query', () => ({ LG_MEDIA_QUERY: 'lg', useMediaQuery: () => true }));
vi.mock('../LivePdfPreview', () => ({ LivePdfPreview: () => null }));
vi.mock('@/components/wysiwyg-editor', () => ({
  WysiwygEditor: ({ value, onChange }: { value: string; onChange: (html: string) => void }) => (
    <textarea
      data-testid="editor"
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    />
  ),
}));

import { TemplateEditor } from '../TemplateEditor';
import type { EditorSection } from '../editor-sections';

function template(edit?: (document: InvoiceTemplateDocument) => void): InvoiceTemplateDetail {
  const document = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
  edit?.(document);
  return {
    id: 'ivt_custom',
    name: 'Fleet Blue',
    isSystem: false,
    isDefault: false,
    archivedAt: null,
    revision: 3,
    style: 'classic',
    updatedAt: '2026-12-01T00:00:00Z',
    currentRevision: { id: 'ivr_3', revision: 3, document, letterheadSha256: 'a'.repeat(64) },
    warnings: [],
    zeroRateInUse: false,
    companyCountry: 'DE',
    companyCurrency: 'EUR',
    assignedFleets: 0,
    assignedDrivers: 0,
  };
}

/** Renders the editor; the result shows it again with a template another user saved. */
function renderEditor(first = template()): (next: InvoiceTemplateDetail) => void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (tpl: InvoiceTemplateDetail): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <TemplateEditor template={tpl} canWrite />
    </QueryClientProvider>
  );
  const { rerender } = render(view(first));
  return (next) => {
    rerender(view(next));
  };
}

function toggle(id: EditorSection): HTMLElement {
  const button = within(screen.getByTestId(`template-section-${id}`)).getAllByRole('button')[0];
  if (button == null) throw new Error(`no toggle for ${id}`);
  return button;
}

const isOpen = (id: EditorSection): boolean => toggle(id).getAttribute('aria-expanded') === 'true';
const save = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
};
const type = (field: HTMLElement, value: string): void => {
  fireEvent.change(field, { target: { value } });
};
const topMargin = (): HTMLElement => screen.getByLabelText('invoiceTemplates.letterheadTopMm');
const intro = (): HTMLElement => screen.getAllByTestId('editor')[0] as HTMLElement;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('TemplateEditor with a value the document cannot hold', () => {
  it('stops Save, opens the closed section and shows the typed margin with its error', async () => {
    putMock.mockResolvedValue(template());
    renderEditor();
    fireEvent.click(toggle('style'));
    type(topMargin(), '50');
    type(topMargin(), '101');
    fireEvent.click(toggle('style'));
    expect(isOpen('style')).toBe(false);
    save();
    expect(putMock).not.toHaveBeenCalled();
    expect(isOpen('style')).toBe(true);
    expect(topMargin()).toHaveProperty('value', '101');
    expect(screen.getByText('invoiceTemplates.letterheadMarginInvalid')).toBeTruthy();
    expect(screen.getByTestId('template-problems').textContent).toContain(
      'letterhead_margin_invalid',
    );
    type(topMargin(), '100');
    save();
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    const body = putMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect((body.document as InvoiceTemplateDocument).letterheadTopMm).toBe(100);
    expect(Object.keys(body).sort()).toEqual(['base', 'document', 'letterheadSha256', 'name']);
  });

  it('stops Save for a text it cannot hold and keeps it while its section is closed', () => {
    renderEditor();
    fireEvent.click(toggle('texts'));
    const link = '<p><a href="https://x">link</a></p>';
    type(intro(), link);
    fireEvent.click(toggle('texts'));
    save();
    expect(putMock).not.toHaveBeenCalled();
    expect(isOpen('texts')).toBe(true);
    expect(intro()).toHaveProperty('value', link);
    expect(
      within(screen.getByTestId('invoice-text-en-intro')).getByText(/codes.template_not_allowed/),
    ).toBeTruthy();
  });

  it('shows the error of an unclosed variable at its text', () => {
    renderEditor();
    fireEvent.click(toggle('texts'));
    type(intro(), '<p>Dear {{customerName</p>');
    save();
    expect(putMock).not.toHaveBeenCalled();
    expect(
      within(screen.getByTestId('invoice-text-en-intro')).getByText(/codes.template_not_allowed/),
    ).toBeTruthy();
  });

  it('stops Save for a separator over its limit and names the limit at the field', () => {
    renderEditor();
    fireEvent.click(toggle('descriptionParts'));
    const separator = (): HTMLElement =>
      screen.getByLabelText('invoiceTemplates.descriptionSeparator');
    type(separator(), '-----------');
    fireEvent.click(toggle('descriptionParts'));
    save();
    expect(putMock).not.toHaveBeenCalled();
    expect(isOpen('descriptionParts')).toBe(true);
    expect(separator().getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('validation.maxLength:{"max":10}')).toBeTruthy();
  });

  it('shows what another user saved in the fields nobody edited here', () => {
    const show = renderEditor();
    fireEvent.click(toggle('style'));
    fireEvent.click(toggle('texts'));
    show(
      template((document) => {
        document.letterheadTopMm = 77;
        document.texts.en.intro = [{ type: 'paragraph', children: [{ text: 'Saved by Ana' }] }];
      }),
    );
    expect(topMargin()).toHaveProperty('value', '77');
    expect((intro() as HTMLTextAreaElement).value).toContain('Saved by Ana');
  });

  it('keeps a refused value when another user saves another field', () => {
    const show = renderEditor();
    fireEvent.click(toggle('style'));
    type(topMargin(), '101');
    show(
      template((document) => {
        document.letterheadBottomMm = 33;
      }),
    );
    expect(topMargin()).toHaveProperty('value', '101');
    expect(screen.getByLabelText('invoiceTemplates.letterheadBottomMm')).toHaveProperty(
      'value',
      '33',
    );
    save();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('saves again once the letterhead with the refused margin is removed', async () => {
    putMock.mockResolvedValue(template());
    renderEditor();
    fireEvent.click(toggle('style'));
    type(topMargin(), '101');
    fireEvent.click(screen.getByRole('button', { name: 'invoiceTemplates.letterheadRemove' }));
    save();
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
  });
});
