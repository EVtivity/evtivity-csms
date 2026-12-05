// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply } from 'fastify';
import {
  EInvoiceDataIncompleteError,
  decidedEInvoiceFormat,
  einvoiceFile,
} from '@evtivity/services/einvoice-store';
import type { InvoiceDetail } from '@evtivity/services/invoice.service';

/**
 * Answers the stored e-invoice of an issued invoice in the format frozen on its
 * snapshot at issue (made and stored on the first download): 404
 * EINVOICE_NOT_AVAILABLE when the invoice has none or is a draft, 422
 * EINVOICE_DATA_INCOMPLETE with the missing terms.
 */
export async function sendEInvoice(reply: FastifyReply, detail: InvoiceDetail): Promise<void> {
  const format = decidedEInvoiceFormat(detail.snapshot);
  if (format == null || detail.invoice.status === 'draft') {
    await reply.status(404).send({
      error: 'This invoice has no e-invoice',
      code: 'EINVOICE_NOT_AVAILABLE',
    });
    return;
  }
  let file;
  try {
    file = await einvoiceFile(detail, format);
  } catch (err: unknown) {
    if (!(err instanceof EInvoiceDataIncompleteError)) throw err;
    await reply.status(422).send({
      error: err.message,
      code: 'EINVOICE_DATA_INCOMPLETE',
      details: { problems: err.problems },
    });
    return;
  }
  await reply
    .header('Content-Type', file.contentType)
    .header('Content-Disposition', `attachment; filename="${file.fileName}"`)
    .header('X-Content-Type-Options', 'nosniff')
    .send(file.bytes);
}
