// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
} from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: { name?: string }) =>
      opts?.name != null ? `${key}:${opts.name}` : key,
  }),
}));

import { BlockList } from '../BlockList';
import { ColumnList } from '../ColumnList';

afterEach(cleanup);

const doc = (): InvoiceTemplateDocument => structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);

describe('BlockList', () => {
  it('hides any block, the rules profile decides what the invoice needs', () => {
    const onChange = vi.fn();
    render(<BlockList document={doc()} onChange={onChange} />);
    const totals = within(screen.getByTestId('invoice-block-totals')).getByRole('checkbox');
    expect(totals).toHaveProperty('disabled', false);
    fireEvent.click(totals);
    const hidden = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(hidden.blocks.find((b) => b.type === 'totals')?.visible).toBe(false);
    onChange.mockClear();
    const intro = within(screen.getByTestId('invoice-block-introText')).getByRole('checkbox');
    fireEvent.click(intro);
    const next = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(next.blocks.find((b) => b.type === 'introText')?.visible).toBe(false);
  });

  it('moves a block down, never past the end', () => {
    const onChange = vi.fn();
    render(<BlockList document={doc()} onChange={onChange} />);
    const first = screen.getByTestId('invoice-block-introText');
    fireEvent.click(within(first).getByRole('button', { name: 'invoiceTemplates.moveDown' }));
    const next = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(next.blocks.slice(0, 2).map((b) => b.type)).toEqual(['sessionTable', 'introText']);
    const last = screen.getByTestId('invoice-block-closingText');
    expect(within(last).getByRole('button', { name: 'invoiceTemplates.moveDown' })).toHaveProperty(
      'disabled',
      true,
    );
  });
});

describe('ColumnList', () => {
  it('removes any column and adds another at the end', () => {
    const onChange = vi.fn();
    render(<ColumnList document={doc()} onChange={onChange} language="en" />);
    const net = within(screen.getByTestId('invoice-column-net')).getByRole('checkbox');
    expect(net).toHaveProperty('disabled', false);
    fireEvent.click(net);
    const removed = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(removed.columns.map((c) => c.key)).not.toContain('net');
    onChange.mockClear();
    fireEvent.click(within(screen.getByTestId('invoice-column-date')).getByRole('checkbox'));
    const next = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(next.columns.at(-1)?.key).toBe('date');
  });

  it('removes the unit price column', () => {
    const onChange = vi.fn();
    render(<ColumnList document={doc()} onChange={onChange} language="en" />);
    fireEvent.click(within(screen.getByTestId('invoice-column-unitPrice')).getByRole('checkbox'));
    const next = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(next.columns.map((c) => c.key)).not.toContain('unitPrice');
  });

  it('allows no more than 10 columns', () => {
    const full = doc();
    full.columns = (
      [
        'description',
        'quantity',
        'taxRate',
        'net',
        'date',
        'startTime',
        'endTime',
        'duration',
        'site',
        'station',
      ] as const
    ).map(defaultInvoiceColumn);
    render(<ColumnList document={full} onChange={vi.fn()} language="en" />);
    expect(screen.getByText('invoiceTemplates.columnsMax')).toBeTruthy();
    const evse = within(screen.getByTestId('invoice-column-evse')).getByRole('checkbox');
    expect(evse).toHaveProperty('disabled', true);
  });
});
