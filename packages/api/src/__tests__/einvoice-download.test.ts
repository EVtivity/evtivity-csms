// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => {
  class EInvoiceDataIncompleteError extends Error {
    readonly problems: string[];
    constructor(problems: string[]) {
      super(`missing ${problems.join(', ')}`);
      this.problems = problems;
    }
  }
  return {
    einvoiceFile: vi.fn(),
    EInvoiceDataIncompleteError,
    decidedEInvoiceFormat: (snapshot: { einvoice?: { format: string } | null } | null) =>
      snapshot?.einvoice?.format ?? null,
  };
});
vi.mock('@evtivity/services/einvoice-store', () => store);

import { sendEInvoice } from '../lib/einvoice-download.js';

function reply() {
  const sent: { status: number; headers: Record<string, string>; body: unknown } = {
    status: 200,
    headers: {},
    body: null,
  };
  const r = {
    status(code: number) {
      sent.status = code;
      return r;
    },
    header(name: string, value: string) {
      sent.headers[name] = value;
      return r;
    },
    send(body: unknown) {
      sent.body = body;
      return Promise.resolve(r);
    },
  };
  return { r, sent };
}

const detail = (status = 'issued', format: string | null = 'zugferd') =>
  ({
    invoice: { id: 'inv_1', invoiceNumber: 'INV-1', status },
    snapshot: { einvoice: format != null ? { format, reason: 'default' } : null },
  }) as never;

describe('sendEInvoice', () => {
  it('answers the stored file with its type and name', async () => {
    store.einvoiceFile.mockResolvedValueOnce({
      format: 'xrechnung_ubl',
      fileName: 'INV-1-xrechnung-ubl.xml',
      contentType: 'application/xml',
      bytes: Buffer.from('<Invoice/>'),
    });
    const { r, sent } = reply();
    await sendEInvoice(r as never, detail('issued', 'xrechnung_ubl'));
    expect(store.einvoiceFile).toHaveBeenCalledWith(
      detail('issued', 'xrechnung_ubl'),
      'xrechnung_ubl',
    );
    expect(sent.status).toBe(200);
    expect(sent.headers).toMatchObject({
      'Content-Type': 'application/xml',
      'Content-Disposition': 'attachment; filename="INV-1-xrechnung-ubl.xml"',
      'X-Content-Type-Options': 'nosniff',
    });
    expect(String(sent.body)).toBe('<Invoice/>');
  });

  it('answers 404 without a frozen format or for a draft, before any generation', async () => {
    for (const d of [detail('issued', null), detail('draft')]) {
      const { r, sent } = reply();
      await sendEInvoice(r as never, d);
      expect(sent).toMatchObject({ status: 404, body: { code: 'EINVOICE_NOT_AVAILABLE' } });
    }
    expect(store.einvoiceFile).not.toHaveBeenCalled();
  });

  it('answers 422 with the missing terms', async () => {
    store.einvoiceFile.mockRejectedValueOnce(
      new store.EInvoiceDataIncompleteError(['seller_country_code']),
    );
    const { r, sent } = reply();
    await sendEInvoice(r as never, detail());
    expect(sent).toMatchObject({
      status: 422,
      body: { code: 'EINVOICE_DATA_INCOMPLETE', details: { problems: ['seller_country_code'] } },
    });
  });

  it('lets other failures reach the error handler', async () => {
    store.einvoiceFile.mockRejectedValueOnce(new Error('database down'));
    const { r } = reply();
    await expect(sendEInvoice(r as never, detail())).rejects.toThrow('database down');
  });
});
