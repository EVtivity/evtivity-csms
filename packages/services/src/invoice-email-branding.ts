// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { EmailAttachment, ServiceLogger } from '@evtivity/lib';
import { getInvoiceAttachPdfToDriverEmail } from '@evtivity/database';
import type { InvoiceDetail } from './invoice.service.js';
import { invoicePdfBytes, loadInvoiceAsset } from './invoice-pdf-store.js';
import type { InvoicePdfDeps } from './invoice-pdf-store.js';
import {
  decidedEInvoiceFormat,
  invoiceEmailAttachments,
  invoiceFileStem,
} from './einvoice-store.js';
import { ensureInvoiceSnapshot } from './invoice-snapshot.js';
import { loadTemplateRevision } from './invoice-template.service.js';

/** The content id the email layout shows the invoice logo by (`cid:invoice-logo`). */
export const INVOICE_LOGO_CID = 'invoice-logo';

const ACCENT_COLOR = /^#[0-9a-f]{6}$/i;
const INLINE_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif']);

export interface InvoiceEmailBranding {
  /** `invoiceLogo` (true when the logo is attached inline) and `invoiceAccentColor`. */
  variables: { invoiceLogo: boolean; invoiceAccentColor?: string };
  /** The inline logo, when the invoice has one the mail clients can show. */
  attachments: EmailAttachment[];
}

/**
 * The look of an invoice email, from the invoice's own snapshot: the logo it
 * was issued with as an inline image and the accent color of its template
 * revision. Later changes of the settings or the template never reach it.
 */
export async function invoiceEmailBranding(detail: InvoiceDetail): Promise<InvoiceEmailBranding> {
  const snapshot = detail.snapshot ?? (await ensureInvoiceSnapshot(detail.invoice));
  const [logo, revision] = await Promise.all([
    loadInvoiceAsset(snapshot.branding.logoSha256),
    snapshot.templateRevisionId != null
      ? loadTemplateRevision(snapshot.templateRevisionId)
      : Promise.resolve(null),
  ]);
  const accent = revision?.document.accentColor;
  const variables: InvoiceEmailBranding['variables'] = { invoiceLogo: false };
  if (accent != null && ACCENT_COLOR.test(accent)) variables.invoiceAccentColor = accent;
  const attachments: EmailAttachment[] = [];
  if (logo != null && INLINE_LOGO_TYPES.has(logo.contentType)) {
    variables.invoiceLogo = true;
    attachments.push({
      filename: `logo.${logo.contentType === 'image/jpeg' ? 'jpg' : logo.contentType.slice(6)}`,
      content: logo.bytes,
      contentType: logo.contentType,
      cid: INVOICE_LOGO_CID,
    });
  }
  return { variables, attachments };
}

/** The branding, or none when it cannot be read: the email still goes out in the default look. */
export async function invoiceEmailBrandingOrDefault(
  detail: InvoiceDetail,
  log: ServiceLogger,
): Promise<InvoiceEmailBranding> {
  try {
    return await invoiceEmailBranding(detail);
  } catch (err: unknown) {
    log.warn(
      { err, invoiceId: detail.invoice.id },
      'Invoice email branding not read, sending with the default layout',
    );
    return { variables: { invoiceLogo: false }, attachments: [] };
  }
}

/**
 * What a driver invoice or credit note email (invoice.Sent, invoice.CreditNote)
 * carries beyond its text: the branding, the PDF when the
 * invoice.attachPdfToDriverEmail setting is on, and the e-invoice decided at
 * issue for a driver who opted in (security review PP-I1; a ZUGFeRD file is the
 * PDF too). A PDF that cannot be rendered fails the send, so the email never
 * goes out without the PDF it promises; an e-invoice that cannot be made is
 * left out with an error log.
 */
export async function driverInvoiceEmailExtras(
  detail: InvoiceDetail,
  deps: InvoicePdfDeps,
  log: ServiceLogger,
): Promise<InvoiceEmailBranding> {
  const [branding, attachPdf] = await Promise.all([
    invoiceEmailBrandingOrDefault(detail, log),
    getInvoiceAttachPdfToDriverEmail(),
  ]);
  const decided = decidedEInvoiceFormat(detail.snapshot);
  if (!attachPdf && decided == null) return branding;
  const plainPdf = {
    filename: `${invoiceFileStem(detail.invoice.invoiceNumber)}.pdf`,
    content: await invoicePdfBytes(detail, deps),
    contentType: 'application/pdf',
  };
  const files = decided != null ? await invoiceEmailAttachments(detail, plainPdf, log) : [plainPdf];
  return {
    variables: branding.variables,
    attachments: [
      ...branding.attachments,
      ...(attachPdf ? files : files.filter((file) => file !== plainPdf)),
    ],
  };
}
