// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { forwardRef, useImperativeHandle } from 'react';
import { INVOICE_LABELS } from '@evtivity/lib/invoice-labels';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';

const { inserted } = vi.hoisted(() => ({ inserted: [] as string[] }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
// A plain field stands in for the editor: the test drives its HTML directly.
vi.mock('@/components/wysiwyg-editor', () => ({
  WysiwygEditor: forwardRef<
    { insertText: (text: string) => void },
    { value: string; onChange: (html: string) => void }
  >(function Editor({ value, onChange }, ref) {
    useImperativeHandle(ref, () => ({
      insertText: (text: string) => {
        inserted.push(text);
      },
    }));
    return (
      <textarea
        data-testid="editor"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    );
  }),
}));

import { TextsFields } from '../TextsFields';
import { LabelsFields } from '../LabelsFields';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  inserted.length = 0;
});

const doc = (): InvoiceTemplateDocument => structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);

describe('TextsFields', () => {
  it('stores editor HTML as rich text of the chosen language', () => {
    const onChange = vi.fn();
    render(<TextsFields document={doc()} onChange={onChange} language="de" />);
    fireEvent.change(screen.getAllByTestId('editor')[0] as HTMLElement, {
      target: { value: '<p><strong>Hallo</strong> {{customerName}}</p>' },
    });
    const next = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(next.texts.de.intro).toEqual([
      {
        type: 'paragraph',
        children: [{ text: 'Hallo', bold: true }, { text: ' {{customerName}}' }],
      },
    ]);
    expect(next.texts.en.intro).toEqual([]);
  });

  it('refuses HTML the invoice text cannot hold and keeps the document', () => {
    const onChange = vi.fn();
    render(<TextsFields document={doc()} onChange={onChange} language="en" />);
    fireEvent.change(screen.getAllByTestId('editor')[0] as HTMLElement, {
      target: { value: '<p><a href="https://x">link</a></p>' },
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText('invoiceTemplates.codes.template_not_allowed')).toBeTruthy();
  });

  it('inserts a variable from the picker', () => {
    render(<TextsFields document={doc()} onChange={vi.fn()} language="en" />);
    const picker = screen.getAllByRole('combobox')[0] as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'invoiceNumber' } });
    expect(inserted).toEqual(['{{invoiceNumber}}']);
  });

  it('edits the 0% tax note', () => {
    const onChange = vi.fn();
    render(<TextsFields document={doc()} onChange={onChange} language="es" />);
    fireEvent.change(screen.getByLabelText('invoiceTemplates.zeroRateNote'), {
      target: { value: 'Exento' },
    });
    expect((onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument).texts.es.zeroRateNote).toBe(
      'Exento',
    );
  });
});

describe('LabelsFields', () => {
  it('edits a label and resets it to the standard wording', () => {
    const onChange = vi.fn();
    const document = doc();
    document.labels.de.period = 'Abrechnungszeitraum';
    render(<LabelsFields document={document} onChange={onChange} language="de" />);
    const field = screen.getByLabelText(INVOICE_LABELS.en.period);
    expect(field).toHaveProperty('value', 'Abrechnungszeitraum');
    expect(field).toHaveProperty('placeholder', INVOICE_LABELS.de.period);
    fireEvent.click(
      screen.getByRole('button', {
        name: `invoiceTemplates.resetLabel: ${INVOICE_LABELS.en.period}`,
      }),
    );
    expect((onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument).labels.de.period).toBe(
      INVOICE_LABELS.de.period,
    );
  });
});
