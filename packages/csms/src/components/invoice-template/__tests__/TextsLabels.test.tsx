// Copyright (c) 2024-2027 EVtivity. All rights reserved.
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

const NO_PROBLEMS = { refused: {}, onRefused: vi.fn(), problems: [] };

const doc = (): InvoiceTemplateDocument => structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);

describe('TextsFields', () => {
  it('stores editor HTML as rich text of the chosen language', () => {
    const onChange = vi.fn();
    render(<TextsFields {...NO_PROBLEMS} document={doc()} onChange={onChange} language="de" />);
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

  it('hands HTML the invoice text cannot hold to the editor, keeps the document and shows it', () => {
    const onChange = vi.fn();
    const onRefused = vi.fn();
    const code = 'template_not_allowed:en.intro';
    const link = '<p><a href="https://x">link</a></p>';
    const fields = (refused: Record<string, string>): React.JSX.Element => (
      <TextsFields
        document={doc()}
        onChange={onChange}
        language="en"
        refused={refused}
        onRefused={onRefused}
        problems={Object.keys(refused)}
      />
    );
    const { rerender } = render(fields({}));
    const intro = (): HTMLElement => screen.getAllByTestId('editor')[0] as HTMLElement;
    fireEvent.change(intro(), { target: { value: link } });
    expect(onChange).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenLastCalledWith(code, link);
    rerender(fields({ [code]: link }));
    expect(intro()).toHaveProperty('value', link);
    // The mocked t has no text for the code, so the code itself shows at the field.
    expect(screen.getByText(code)).toBeTruthy();
    fireEvent.change(intro(), { target: { value: '<p>plain</p>' } });
    expect(onRefused).toHaveBeenLastCalledWith(code, null);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('shows the text another user saved meanwhile', () => {
    const { rerender } = render(
      <TextsFields {...NO_PROBLEMS} document={doc()} onChange={vi.fn()} language="en" />,
    );
    const next = doc();
    next.texts.en.intro = [{ type: 'paragraph', children: [{ text: 'Saved by Ana' }] }];
    rerender(<TextsFields {...NO_PROBLEMS} document={next} onChange={vi.fn()} language="en" />);
    expect((screen.getAllByTestId('editor')[0] as HTMLTextAreaElement).value).toContain(
      'Saved by Ana',
    );
  });

  it('shows the limit at a text and a note that are too long', () => {
    render(
      <TextsFields
        {...NO_PROBLEMS}
        problems={['text_too_long:en.closing', 'text_too_long:en.zeroRateNote']}
        document={doc()}
        onChange={vi.fn()}
        language="en"
      />,
    );
    expect(screen.getAllByText('validation.maxLength')).toHaveLength(2);
    expect(
      screen.getByLabelText('invoiceTemplates.zeroRateNote').getAttribute('aria-describedby'),
    ).toBe('invoice-zero-rate-en-error invoice-zero-rate-en-help');
  });

  it('inserts a variable from the picker', () => {
    render(<TextsFields {...NO_PROBLEMS} document={doc()} onChange={vi.fn()} language="en" />);
    const picker = screen.getAllByRole('combobox')[0] as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'invoiceNumber' } });
    expect(inserted).toEqual(['{{invoiceNumber}}']);
  });

  it('edits the 0% tax note', () => {
    const onChange = vi.fn();
    render(<TextsFields {...NO_PROBLEMS} document={doc()} onChange={onChange} language="es" />);
    fireEvent.change(screen.getByLabelText('invoiceTemplates.zeroRateNote'), {
      target: { value: 'Exento' },
    });
    expect((onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument).texts.es.zeroRateNote).toBe(
      'Exento',
    );
  });
});

describe('LabelsFields', () => {
  it('shows the limit at a label that is too long, in its own language only', () => {
    const problems = ['text_too_long:de.period'];
    render(<LabelsFields document={doc()} onChange={vi.fn()} language="de" problems={problems} />);
    const field = screen.getByLabelText(INVOICE_LABELS.en.period);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('validation.maxLength').id).toBe('invoice-label-de-period-error');
    cleanup();
    render(<LabelsFields document={doc()} onChange={vi.fn()} language="en" problems={problems} />);
    expect(screen.queryByText('validation.maxLength')).toBeNull();
  });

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
