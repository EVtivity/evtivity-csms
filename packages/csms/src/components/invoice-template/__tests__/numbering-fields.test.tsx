// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null
        ? key
        : `${key}:${Object.entries(opts)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(',')}`,
  }),
}));
vi.mock('@/lib/api', () => ({ api: { post: postMock } }));
vi.mock('@/hooks/use-debounced-value', () => ({ useDebouncedValue: <T,>(v: T) => v }));

import { NumberingFields } from '../NumberingFields';

afterEach(() => {
  cleanup();
  postMock.mockReset();
});

const doc = (): InvoiceTemplateDocument => structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);

function renderFields(document: InvoiceTemplateDocument, onChange = vi.fn(), disabled = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NumberingFields
        document={document}
        onChange={onChange}
        templateId="ivt_1"
        disabled={disabled}
      />
    </QueryClientProvider>,
  );
  return onChange;
}

function changed(onChange: ReturnType<typeof vi.fn>): InvoiceTemplateDocument {
  return onChange.mock.calls.at(-1)?.[0] as InvoiceTemplateDocument;
}

const NEXT = {
  problems: [],
  overlap: null,
  next: { invoice: 'INV-202612-0042', creditNote: 'CN-202612-0007' },
};

describe('NumberingFields', () => {
  it('shows the next numbers the server check returns for the template', async () => {
    postMock.mockResolvedValue(NEXT);
    renderFields(doc());

    expect(await screen.findByText('INV-202612-0042')).toBeTruthy();
    expect(screen.getByText('CN-202612-0007')).toBeTruthy();
    expect(postMock).toHaveBeenCalledWith('/v1/invoice-templates/numbering-check', {
      templateId: 'ivt_1',
      numbering: doc().numbering,
    });
  });

  it('inserts a token at the cursor of the pattern', () => {
    postMock.mockResolvedValue(NEXT);
    const onChange = renderFields(doc());
    const input = screen.getByLabelText<HTMLInputElement>(
      'invoiceTemplates.numbering.invoicePattern',
    );
    input.setSelectionRange(4, 4);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'invoiceTemplates.numbering.insertToken:token={DD},field=invoiceTemplates.numbering.invoicePattern',
      }),
    );
    expect(changed(onChange).numbering.invoicePattern).toBe('INV-{DD}{YYYY}{MM}-{SEQ:4}');
  });

  it('edits the patterns, the reset and the start number', () => {
    postMock.mockResolvedValue(NEXT);
    const onChange = renderFields(doc());
    fireEvent.change(screen.getByLabelText('invoiceTemplates.numbering.creditNotePattern'), {
      target: { value: 'GS-{YYYY}-{SEQ}' },
    });
    expect(changed(onChange).numbering.creditNotePattern).toBe('GS-{YYYY}-{SEQ}');
    fireEvent.change(screen.getByLabelText('invoiceTemplates.numbering.reset'), {
      target: { value: 'yearly' },
    });
    expect(changed(onChange).numbering.reset).toBe('yearly');
    fireEvent.change(screen.getByLabelText('invoiceTemplates.numbering.startAt'), {
      target: { value: '100' },
    });
    expect(changed(onChange).numbering.startAt).toBe(100);
  });

  it('shows the problem under its pattern and does not ask the server', () => {
    const document = doc();
    document.numbering.invoicePattern = 'RE {SEQ}';
    renderFields(document);
    const input = screen.getByLabelText('invoiceTemplates.numbering.invoicePattern');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByText(
        'invoiceTemplates.codes.numbering_invalid_character:subject=invoiceTemplates.numbering.invoicePattern',
      ),
    ).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('shows an overlap with another series inline, with the example', async () => {
    postMock.mockResolvedValue({
      ...NEXT,
      overlap: { pattern: 'RE-1{SEQ:1}', otherPattern: 'RE-{SEQ:1}', example: 'RE-11' },
    });
    renderFields(doc());
    const overlap = await screen.findByTestId('numbering-overlap');
    expect(overlap.textContent).toBe(
      'invoiceTemplates.numbering.overlap:pattern=RE-1{SEQ:1},otherPattern=RE-{SEQ:1},example=RE-11',
    );
  });

  it('marks an invalid start number', async () => {
    const document = doc();
    document.numbering.startAt = 0;
    renderFields(document);
    await waitFor(() => {
      expect(
        screen.getByLabelText('invoiceTemplates.numbering.startAt').getAttribute('aria-invalid'),
      ).toBe('true');
    });
    expect(postMock).not.toHaveBeenCalled();
  });

  it('is disabled while the editor is read-only', () => {
    postMock.mockResolvedValue(NEXT);
    renderFields(doc(), vi.fn(), true);
    expect(
      screen.getByLabelText<HTMLInputElement>('invoiceTemplates.numbering.invoicePattern').disabled,
    ).toBe(true);
    for (const button of screen.getAllByRole('button')) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });
});
