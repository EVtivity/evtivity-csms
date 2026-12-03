// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';

vi.mock('react-i18next', () => ({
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
  it('locks the § 14 blocks and hides another one', () => {
    const onChange = vi.fn();
    render(<BlockList document={doc()} onChange={onChange} />);
    const totals = within(screen.getByTestId('invoice-block-totals')).getByRole('checkbox');
    expect(totals).toHaveProperty('disabled', true);
    expect(screen.getAllByText('invoiceTemplates.lockedBlock').length).toBeGreaterThan(0);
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
  it('locks the § 14 columns and adds another at the end', () => {
    const onChange = vi.fn();
    render(<ColumnList document={doc()} onChange={onChange} />);
    const net = within(screen.getByTestId('invoice-column-net')).getByRole('checkbox');
    expect(net).toHaveProperty('disabled', true);
    fireEvent.click(within(screen.getByTestId('invoice-column-date')).getByRole('checkbox'));
    const next = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(next.columns.at(-1)).toBe('date');
  });

  it('removes an unlocked column', () => {
    const onChange = vi.fn();
    render(<ColumnList document={doc()} onChange={onChange} />);
    fireEvent.click(within(screen.getByTestId('invoice-column-unitPrice')).getByRole('checkbox'));
    const next = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(next.columns).not.toContain('unitPrice');
  });

  it('allows no more than 10 columns', () => {
    const full = doc();
    full.columns = [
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
    ];
    render(<ColumnList document={full} onChange={vi.fn()} />);
    expect(screen.getByText('invoiceTemplates.columnsMax')).toBeTruthy();
    const evse = within(screen.getByTestId('invoice-column-evse')).getByRole('checkbox');
    expect(evse).toHaveProperty('disabled', true);
  });
});
