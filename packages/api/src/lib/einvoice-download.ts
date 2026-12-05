// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { EINVOICE_FORMATS } from '@evtivity/lib/einvoice-countries';
import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { EInvoiceDataIncompleteError, einvoiceFile } from '@evtivity/services/einvoice-store';
import type { InvoiceDetail } from '@evtivity/services/invoice.service';

export const einvoiceQuery = z.object({
  format: z
    .enum(EINVOICE_FORMATS)
    .optional()
    .describe(
      'zugferd, xrechnung_cii, xrechnung_ubl, peppol_bis, pint_anz, pint_sg or jp_pint; left out: the format decided at issue',
    ),
});

/**
 * Answers the stored e-invoice of an issued invoice in a format (made and
 * stored on the first download): 404 EINVOICE_NOT_AVAILABLE without a format
 * or for a draft, 422 EINVOICE_DATA_INCOMPLETE with the missing terms.
 */
export async function sendEInvoice(
  reply: FastifyReply,
  detail: InvoiceDetail,
  format: EInvoiceFormat | null,
): Promise<void> {
  if (format == null || detail.invoice.status === 'draft') {
    await reply.status(404).send({
      error: 'This invoice has no e-invoice in that format',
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
