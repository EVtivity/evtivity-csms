// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it, vi } from 'vitest';
import { INVOICE_TABLE_LAYOUT } from '@evtivity/lib/invoice-table-layout';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';

const { renderInvoicePdf } = vi.hoisted(() => ({
  renderInvoicePdf: vi.fn(() => Promise.resolve(Buffer.from('pdf'))),
}));
vi.mock('../invoice-render.js', () => ({ renderInvoicePdf }));
vi.mock('../invoice-pdf-store.js', () => ({ loadInvoiceAsset: () => Promise.resolve(null) }));

import type { InvoiceDetail } from '../invoice.service.js';
import type { StoredInvoiceSnapshot } from '../invoice-snapshot.js';
import { previewTemplateOnInvoice } from '../invoice-template-preview.js';
import { sampleInvoiceDetail } from '../invoice-sample.js';
import { testSnapshot } from './helpers/render-invoice.js';

it('previews an earlier invoice in the table layout of the next one', async () => {
  const document = DEFAULT_INVOICE_DOCUMENTS.classic;
  const { detail } = sampleInvoiceDetail('driver', 'EUR', document.numbering);
  const invoice = { ...detail, driver: null, creditNote: null } as unknown as InvoiceDetail;
  const snapshot = testSnapshot(invoice, { tableLayout: null }) as StoredInvoiceSnapshot;
  await previewTemplateOnInvoice(
    { document, language: 'en', letterheadSha256: null, settingsOverride: {} },
    { ...invoice, snapshot },
  );
  expect(renderInvoicePdf).toHaveBeenCalledWith(
    expect.objectContaining({
      snapshot: expect.objectContaining({ tableLayout: INVOICE_TABLE_LAYOUT }) as unknown,
    }),
  );
});
