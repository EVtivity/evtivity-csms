// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// The auth store the shared write buttons read resolves the theme with matchMedia on load.
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  });
});
import {
  DEFAULT_INVOICE_DOCUMENTS,
  defaultInvoiceColumn,
  newCustomInvoiceColumn,
} from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import { INVOICE_COLUMN_START_WEIGHT } from '@evtivity/lib/invoice-table-layout';
import { INVOICE_LABELS } from '@evtivity/lib/invoice-labels';

const i18nState = vi.hoisted(() => ({ language: 'en' }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (typeof opts?.['name'] === 'string') return `${key}:${opts['name']}`;
      if (typeof opts?.['count'] === 'number') return `${key}#${String(opts['count'])}`;
      if (typeof opts?.['languages'] === 'string') return `${key}:${opts['languages']}`;
      return key;
    },
    i18n: i18nState,
  }),
}));

import { ColumnList } from '../ColumnList';
import { DescriptionPartsField } from '../DescriptionPartsField';

afterEach(() => {
  cleanup();
  i18nState.language = 'en';
});

const doc = (): InvoiceTemplateDocument => structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);

function lastDocument(onChange: ReturnType<typeof vi.fn>): InvoiceTemplateDocument {
  return onChange.mock.calls.at(-1)?.[0] as InvoiceTemplateDocument;
}

/** Renders the list in one invoice language and opens the Format section of one column. */
function openFormat(
  document: InvoiceTemplateDocument,
  key: string,
  language: InvoiceLanguage = 'en',
) {
  const onChange = vi.fn();
  render(<ColumnList document={document} onChange={onChange} language={language} />);
  const row = screen.getByTestId(`invoice-column-${key}`);
  fireEvent.click(
    within(row).getByRole('button', { name: new RegExp(`invoiceTemplates.columnFormat.title`) }),
  );
  return { onChange, row };
}

describe('ColumnList', () => {
  it('adds a column at the end with its standard format and removes one', () => {
    const onChange = vi.fn();
    render(<ColumnList document={doc()} onChange={onChange} language="en" />);
    fireEvent.click(within(screen.getByTestId('invoice-column-tariff')).getByRole('checkbox'));
    expect(lastDocument(onChange).columns.at(-1)).toEqual(defaultInvoiceColumn('tariff'));
    fireEvent.click(within(screen.getByTestId('invoice-column-unitPrice')).getByRole('checkbox'));
    expect(lastDocument(onChange).columns.map((c) => c.key)).not.toContain('unitPrice');
  });

  it('adds the custom text column with a caption in every language', () => {
    const onChange = vi.fn();
    render(<ColumnList document={doc()} onChange={onChange} language="en" />);
    fireEvent.click(within(screen.getByTestId('invoice-column-custom')).getByRole('checkbox'));
    expect(lastDocument(onChange).columns.at(-1)).toEqual(newCustomInvoiceColumn());
  });

  it('moves a column with its format', () => {
    const document = doc();
    document.columns[1] = { ...defaultInvoiceColumn('quantity'), width: 3, align: 'center' };
    const onChange = vi.fn();
    render(<ColumnList document={document} onChange={onChange} language="en" />);
    const quantity = screen.getByTestId('invoice-column-quantity');
    fireEvent.click(within(quantity).getByRole('button', { name: 'invoiceTemplates.moveUp' }));
    expect(lastDocument(onChange).columns[0]).toEqual({
      ...defaultInvoiceColumn('quantity'),
      width: 3,
      align: 'center',
    });
  });

  it('keeps at least 2 columns', () => {
    const document = doc();
    document.columns = [defaultInvoiceColumn('tariff'), defaultInvoiceColumn('site')];
    render(<ColumnList document={document} onChange={vi.fn()} language="en" />);
    expect(
      within(screen.getByTestId('invoice-column-tariff')).getByRole('checkbox'),
    ).toHaveProperty('disabled', true);
  });

  it('steps the width from Auto to one above or below the start weight', () => {
    const { onChange, row } = openFormat(doc(), 'description');
    expect(within(row).getByTestId('invoice-column-description-width').textContent).toBe(
      'invoiceTemplates.columnFormat.widthAuto',
    );
    fireEvent.click(
      within(row).getByRole('button', { name: 'invoiceTemplates.columnFormat.wider' }),
    );
    expect(lastDocument(onChange).columns[0]?.width).toBe(INVOICE_COLUMN_START_WEIGHT + 1);
    fireEvent.click(
      within(row).getByRole('button', { name: 'invoiceTemplates.columnFormat.narrower' }),
    );
    expect(lastDocument(onChange).columns[0]?.width).toBe(INVOICE_COLUMN_START_WEIGHT - 1);
  });

  it('stops the width at 1 and 10 and resets it to Auto', () => {
    const narrow = doc();
    narrow.columns[1] = { ...defaultInvoiceColumn('quantity'), width: 1 };
    const { onChange, row } = openFormat(narrow, 'quantity');
    expect(
      within(row).getByRole('button', { name: 'invoiceTemplates.columnFormat.narrower' }),
    ).toHaveProperty('disabled', true);
    fireEvent.click(
      within(row).getByRole('button', { name: 'invoiceTemplates.columnFormat.resetWidth' }),
    );
    expect(lastDocument(onChange).columns[1]?.width).toBe('auto');
    cleanup();
    const wide = doc();
    wide.columns[1] = { ...defaultInvoiceColumn('quantity'), width: 10 };
    const opened = openFormat(wide, 'quantity');
    expect(
      within(opened.row).getByRole('button', { name: 'invoiceTemplates.columnFormat.wider' }),
    ).toHaveProperty('disabled', true);
  });

  it('sets the alignment, bold and small text of a column', () => {
    const { onChange, row } = openFormat(doc(), 'net');
    fireEvent.click(within(row).getByLabelText('invoiceTemplates.columnFormat.aligns.center'));
    expect(lastDocument(onChange).columns[4]?.align).toBe('center');
    fireEvent.click(within(row).getByLabelText('invoiceTemplates.columnFormat.bold'));
    expect(lastDocument(onChange).columns[4]?.format.weight).toBe('bold');
    fireEvent.change(within(row).getByLabelText('invoiceTemplates.columnFormat.size'), {
      target: { value: 'small' },
    });
    expect(lastDocument(onChange).columns[4]?.format.size).toBe('small');
  });

  it('sets italic and underline beside bold, each with its help text', () => {
    const { onChange, row } = openFormat(doc(), 'quantity');
    const italic = within(row).getByLabelText('invoiceTemplates.columnFormat.italic');
    const underline = within(row).getByLabelText('invoiceTemplates.columnFormat.underline');
    expect(italic).toHaveProperty('checked', false);
    expect(underline).toHaveProperty('checked', false);
    expect(italic.getAttribute('aria-describedby')).toBe('invoice-column-quantity-italic-help');
    expect(within(row).getByText('invoiceTemplates.columnFormat.italicHelp')).toBeTruthy();
    expect(within(row).getByText('invoiceTemplates.columnFormat.underlineHelp')).toBeTruthy();
    fireEvent.click(italic);
    expect(lastDocument(onChange).columns[1]?.format).toMatchObject({
      italic: true,
      underline: false,
      weight: 'regular',
    });
    fireEvent.click(underline);
    expect(lastDocument(onChange).columns[1]?.format).toMatchObject({
      italic: false,
      underline: true,
    });
  });

  it('shows a saved italic and underlined column checked', () => {
    const styled = doc();
    styled.columns[1] = {
      ...defaultInvoiceColumn('quantity'),
      format: { ...defaultInvoiceColumn('quantity').format, italic: true, underline: true },
    };
    const { row } = openFormat(styled, 'quantity');
    expect(within(row).getByLabelText('invoiceTemplates.columnFormat.italic')).toHaveProperty(
      'checked',
      true,
    );
    expect(within(row).getByLabelText('invoiceTemplates.columnFormat.underline')).toHaveProperty(
      'checked',
      true,
    );
  });

  it('offers decimals and the unit on number columns only', () => {
    const { onChange, row } = openFormat(doc(), 'net');
    fireEvent.change(within(row).getByLabelText('invoiceTemplates.columnFormat.decimals'), {
      target: { value: '3' },
    });
    expect(lastDocument(onChange).columns[4]?.format.decimals).toBe(3);
    fireEvent.click(within(row).getByLabelText('invoiceTemplates.columnFormat.showUnit'));
    expect(lastDocument(onChange).columns[4]?.format.showUnit).toBe(false);
    cleanup();
    const description = openFormat(doc(), 'description');
    expect(
      within(description.row).queryByLabelText('invoiceTemplates.columnFormat.decimals'),
    ).toBeNull();
    expect(
      within(description.row).queryByLabelText('invoiceTemplates.columnFormat.showUnit'),
    ).toBeNull();
  });

  it('edits the caption of a column in the template labels of each language', () => {
    const { onChange, row } = openFormat(doc(), 'net', 'de');
    fireEvent.change(row.querySelector('#invoice-column-net-caption-de') as Element, {
      target: { value: 'NETTO' },
    });
    const next = lastDocument(onChange);
    expect(next.labels.de['columns.net']).toBe('NETTO');
    expect(next.labels.en['columns.net']).toBe(
      DEFAULT_INVOICE_DOCUMENTS.classic.labels.en['columns.net'],
    );
  });

  it('edits the custom caption and inserts a line variable into the cell text', () => {
    const document = doc();
    document.columns.push({ ...newCustomInvoiceColumn(), text: 'Ref ' });
    const { onChange, row } = openFormat(document, 'custom', 'es');
    fireEvent.change(row.querySelector('#invoice-column-custom-caption-es') as Element, {
      target: { value: 'NOTA' },
    });
    const captioned = lastDocument(onChange).columns.at(-1);
    expect(captioned?.key === 'custom' ? captioned.label.es : null).toBe('NOTA');
    fireEvent.change(
      within(row).getByRole('combobox', { name: /invoiceTemplates.insertVariable/ }),
      { target: { value: 'station' } },
    );
    const inserted = lastDocument(onChange).columns.at(-1);
    expect(inserted?.key === 'custom' ? inserted.text : null).toBe('Ref {{station}}');
  });
  it('offers one more custom column at a time, up to five, each with its own key', () => {
    const document = doc();
    document.columns = [defaultInvoiceColumn('description'), newCustomInvoiceColumn()];
    const onChange = vi.fn();
    const { rerender } = render(
      <ColumnList document={document} onChange={onChange} language="en" />,
    );
    expect(screen.queryByTestId('invoice-column-custom3')).toBeNull();
    const second = screen.getByTestId('invoice-column-custom2');
    expect(within(second).getByText('invoiceTemplates.customColumn.numbered')).toBeTruthy();
    fireEvent.click(within(second).getByRole('checkbox'));
    expect(lastDocument(onChange).columns.at(-1)).toEqual(newCustomInvoiceColumn('custom2'));

    document.columns.push(
      newCustomInvoiceColumn('custom2'),
      newCustomInvoiceColumn('custom3'),
      newCustomInvoiceColumn('custom4'),
      newCustomInvoiceColumn('custom5'),
    );
    rerender(<ColumnList document={document} onChange={onChange} language="en" />);
    for (const key of ['custom', 'custom2', 'custom3', 'custom4', 'custom5']) {
      expect(
        within(screen.getByTestId(`invoice-column-${key}`)).getByRole('checkbox'),
      ).toHaveProperty('checked', true);
    }
    expect(screen.queryByTestId('invoice-column-custom6')).toBeNull();
  });

  it('offers the first free custom key after one is removed', () => {
    const document = doc();
    document.columns = [defaultInvoiceColumn('description'), newCustomInvoiceColumn('custom2')];
    render(<ColumnList document={document} onChange={vi.fn()} language="en" />);
    expect(screen.getByTestId('invoice-column-custom')).toBeTruthy();
    expect(screen.queryByTestId('invoice-column-custom3')).toBeNull();
  });

  it('edits the caption and text of one custom column and leaves the others', () => {
    const document = doc();
    document.columns = [
      defaultInvoiceColumn('description'),
      { ...newCustomInvoiceColumn(), text: 'A ' },
      { ...newCustomInvoiceColumn('custom2'), text: 'B ' },
    ];
    const { onChange, row } = openFormat(document, 'custom2', 'de');
    fireEvent.change(row.querySelector('#invoice-column-custom2-caption-de') as Element, {
      target: { value: 'ZWEI' },
    });
    const captioned = lastDocument(onChange).columns;
    expect(captioned[1]).toEqual(document.columns[1]);
    expect(captioned[2]?.key === 'custom2' ? captioned[2].label.de : null).toBe('ZWEI');
    fireEvent.change(row.querySelector('#invoice-column-custom2-text') as Element, {
      target: { value: 'B {{evse}}' },
    });
    const texted = lastDocument(onChange).columns;
    expect(texted[1]).toEqual(document.columns[1]);
    expect(texted[2]?.key === 'custom2' ? texted[2].text : null).toBe('B {{evse}}');
  });
});

describe('text limits', () => {
  it('opens the column whose cell text or caption is too long and shows the error at the field', () => {
    const document = doc();
    document.columns = [defaultInvoiceColumn('description'), newCustomInvoiceColumn('custom')];
    const list = (problems: string[]): React.JSX.Element => (
      <ColumnList document={document} onChange={vi.fn()} language="en" problems={problems} />
    );
    const { rerender } = render(list([]));
    expect(screen.queryByLabelText('invoiceTemplates.customColumn.text')).toBeNull();
    rerender(list(['text_too_long:custom.text']));
    const cell = screen.getByLabelText('invoiceTemplates.customColumn.text');
    expect(cell.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('validation.maxLength', { selector: '[data-slot]' }).id).toBe(
      'invoice-column-custom-text-error',
    );
    // The column stays open while the text is corrected.
    rerender(list([]));
    expect(screen.getByLabelText('invoiceTemplates.customColumn.text')).toBe(cell);
    rerender(list(['text_too_long:en.columns.description']));
    expect(screen.getByText('validation.maxLength', { selector: '[data-slot]' }).id).toBe(
      'invoice-column-description-caption-en-error',
    );
  });

  it('shows the limit at a separator that is too long', () => {
    render(
      <DescriptionPartsField
        document={doc()}
        onChange={vi.fn()}
        problems={['text_too_long:description.separator']}
      />,
    );
    const field = screen.getByLabelText('invoiceTemplates.descriptionSeparator');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('validation.maxLength')).toBeTruthy();
  });
});

describe('DescriptionPartsField', () => {
  it('adds a part at the end, removes one and keeps the last one', () => {
    const onChange = vi.fn();
    render(<DescriptionPartsField document={doc()} onChange={onChange} />);
    fireEvent.click(
      within(screen.getByTestId('invoice-description-part-transactionId')).getByRole('checkbox'),
    );
    expect(lastDocument(onChange).description.parts).toEqual(['summary', 'place', 'transactionId']);
    fireEvent.click(
      within(screen.getByTestId('invoice-description-part-place')).getByRole('checkbox'),
    );
    expect(lastDocument(onChange).description.parts).toEqual(['summary']);
    cleanup();
    const one = doc();
    one.description = { parts: ['date'], separator: ' · ' };
    render(<DescriptionPartsField document={one} onChange={vi.fn()} />);
    expect(
      within(screen.getByTestId('invoice-description-part-date')).getByRole('checkbox'),
    ).toHaveProperty('disabled', true);
  });

  it('moves a part and sets the separator', () => {
    const onChange = vi.fn();
    render(<DescriptionPartsField document={doc()} onChange={onChange} />);
    fireEvent.click(
      within(screen.getByTestId('invoice-description-part-place')).getByRole('button', {
        name: 'invoiceTemplates.moveUp',
      }),
    );
    expect(lastDocument(onChange).description.parts).toEqual(['place', 'summary']);
    fireEvent.change(screen.getByLabelText('invoiceTemplates.descriptionSeparator'), {
      target: { value: ' | ' },
    });
    expect(lastDocument(onChange).description.separator).toBe(' | ');
  });
});

describe('ColumnCaptionFields', () => {
  it('shows only the caption of the language the editor edits, whatever the UI language', () => {
    i18nState.language = 'de';
    const { row } = openFormat(doc(), 'net', 'es');
    expect(row.querySelector('#invoice-column-net-caption-es')).not.toBeNull();
    for (const language of ['en', 'de', 'zh', 'zh-TW']) {
      expect(row.querySelector(`#invoice-column-net-caption-${language}`)).toBeNull();
    }
    expect(within(row).queryByRole('button', { name: /Languages/ })).toBeNull();
  });

  it('shows the stored caption of that language with its standard wording as placeholder', () => {
    const document = doc();
    document.labels.zh['columns.net'] = 'NET ZH';
    const { row } = openFormat(document, 'net', 'zh');
    const input = row.querySelector<HTMLInputElement>('#invoice-column-net-caption-zh');
    expect(input?.value).toBe('NET ZH');
    expect(input?.placeholder).toBe(INVOICE_LABELS.zh.columns.net);
  });

  it('shows the custom caption of the picked language without a missing caption note', () => {
    const document = doc();
    document.columns.push({
      ...newCustomInvoiceColumn(),
      label: { en: 'Note', de: 'Notiz', es: ' ', zh: '', 'zh-TW': '備註' },
    });
    const { row } = openFormat(document, 'custom', 'de');
    expect(row.querySelector<HTMLInputElement>('#invoice-column-custom-caption-de')?.value).toBe(
      'Notiz',
    );
    expect(within(row).queryByRole('status')).toBeNull();
  });
});
