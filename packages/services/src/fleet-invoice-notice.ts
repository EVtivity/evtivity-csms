// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  claimFleetManagerInvoiceNotice,
  client,
  getSystemTimezone,
  isFleetEnabled,
  loadFleetBillingContacts,
  loadFleetManagerRecipients,
  FLEET_MANAGER_INVOICE_NOTICE_PERMISSION,
  announceInvoiceChange,
} from '@evtivity/database';
import {
  dispatchDriverNotification,
  dispatchSystemNotification,
  notificationMoney,
} from '@evtivity/lib';
import { invoicePaymentState } from '@evtivity/lib/invoice-payment-state';
import type { EmailAttachment, NotificationDelivery, ServiceLogger } from '@evtivity/lib';
import { createLogger } from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { invoiceEmailAttachments } from './einvoice-store.js';
import { getInvoice } from './invoice.service.js';
import type { InvoiceDetail } from './invoice.service.js';
import {
  formatPeriod,
  generateInvoicePdf,
  resolveInvoicePdfLanguage,
} from './invoice-pdf.service.js';
import { INVOICE_LABELS } from './invoice-labels.js';
import { invoiceEmailBrandingOrDefault } from './invoice-email-branding.js';
import { writeInvoiceSentAudit } from './invoice-audit.js';
import type { InvoiceAuditActor, InvoiceAuditLogger } from './invoice-audit.js';
import type { ObjectStorage } from './storage/object-storage.js';

const logger = createLogger('fleet-invoice-notice');

export const FLEET_INVOICE_EVENT = 'invoice.FleetInvoice';
export const FLEET_CREDIT_NOTE_EVENT = 'invoice.FleetCreditNote';
/** Driver events of a member invoice (`invoices.member_billed`): always on, email and push. */
export const MEMBER_INVOICE_EVENT = 'invoice.MemberInvoice';
export const MEMBER_CREDIT_NOTE_EVENT = 'invoice.MemberCreditNote';
export const MEMBER_OVERDUE_EVENT = 'invoice.MemberOverdue';
export type MemberInvoiceEvent =
  | typeof MEMBER_INVOICE_EVENT
  | typeof MEMBER_CREDIT_NOTE_EVENT
  | typeof MEMBER_OVERDUE_EVENT;

/**
 * How a send treats an invoice that was emailed before: `once` sends only
 * when it never was (the issue of an invoice or credit note, P7), `resend`
 * always sends (the operator's Send action).
 */
export type AccountInvoiceSendMode = 'once' | 'resend';

/**
 * What a send did. `no_contacts`: a fleet invoice whose fleet has no billing
 * contact. `no_driver`: a member invoice whose driver row is gone.
 * `no_email`: a member invoice whose driver has no email address. None of
 * them marks the invoice sent.
 */
export type AccountInvoiceSendResult =
  | { status: 'sent'; recipients: number }
  | {
      status:
        | 'already_sent'
        | 'no_contacts'
        | 'no_driver'
        | 'no_email'
        | 'not_fleet'
        | 'not_found'
        | 'fleets_off';
    };

export interface AccountInvoiceSendDeps {
  /** Notification template directories of the calling process. */
  templatesDirs: string[];
  /** The object storage the invoice PDF is stored in once; none when omitted. */
  loadStorage?: (() => Promise<ObjectStorage | null>) | undefined;
}

/** Who the `invoice_sent` audit row names, and where a failed write is logged. */
export interface AccountInvoiceSendAudit {
  actor: InvoiceAuditActor;
  log?: InvoiceAuditLogger | undefined;
}

/**
 * The template variables of a fleet or member invoice, credit note or overdue
 * notice. `invoiceId` lets the app open the invoice from a member push.
 */
export function fleetInvoiceVariables(detail: InvoiceDetail): Record<string, unknown> {
  const { invoice, fleet, creditedInvoice, lineItems } = detail;
  const language = resolveInvoicePdfLanguage(invoice.language);
  const periodLabel = formatPeriod(invoice.periodStart, INVOICE_LABELS[language].locale) ?? '';
  const amountCents = Math.abs(invoice.totalCents);
  const common = {
    invoiceId: invoice.id,
    fleetName: fleet?.name ?? '',
    periodLabel,
    issuedAt: invoice.issuedAt?.toISOString() ?? '',
    // Formatted in the recipient's language by the dispatcher.
    total: notificationMoney(amountCents, invoice.currency),
    totalCents: amountCents,
    currency: invoice.currency,
  };
  if (invoice.kind === 'credit_note') {
    return {
      ...common,
      creditNoteNumber: invoice.invoiceNumber,
      invoiceNumber: creditedInvoice?.invoiceNumber ?? '',
      creditReason: invoice.creditReason ?? '',
      wasPaid: creditedInvoice?.paidAt != null,
    };
  }
  const sessions = new Set(lineItems.map((item) => item.sessionId).filter((id) => id != null));
  // What is still owed, so an overdue notice of a partially paid invoice never asks for the paid part.
  const { outstandingCents } = invoicePaymentState(invoice);
  const amountPaidCents = Math.max(invoice.totalCents - outstandingCents, 0);
  return {
    ...common,
    invoiceNumber: invoice.invoiceNumber,
    dueAt: invoice.dueAt?.toISOString() ?? '',
    sessionCount: sessions.size,
    outstanding: notificationMoney(outstandingCents, invoice.currency),
    outstandingCents,
    amountPaid: notificationMoney(amountPaidCents, invoice.currency),
    amountPaidCents,
    partiallyPaid: outstandingCents > 0 && amountPaidCents > 0,
  };
}

/** Marks the invoice sent; for `once` only when it never was. True when this call may send. */
async function markSent(invoiceId: string, mode: AccountInvoiceSendMode): Promise<boolean> {
  const rows =
    mode === 'once'
      ? await client`
          UPDATE invoices SET sent_at = now() WHERE id = ${invoiceId} AND sent_at IS NULL
          RETURNING id`
      : await client`UPDATE invoices SET sent_at = now() WHERE id = ${invoiceId} RETURNING id`;
  // The invoice lists show the sent time.
  if (rows.length > 0) announceInvoiceChange();
  return rows.length > 0;
}

/** The PDF of an invoice or credit note as an email attachment. */
function pdfAttachment(invoiceNumber: string, pdf: Buffer): EmailAttachment {
  return { filename: `${invoiceNumber}.pdf`, content: pdf, contentType: 'application/pdf' };
}

/**
 * The driver a member invoice goes to: the invoice's driver when the row
 * still exists and has an email address (owner decision: the driver only,
 * never the fleet contacts).
 */
export function memberInvoiceRecipient(
  detail: InvoiceDetail,
): { driverId: string } | { status: 'no_driver' | 'no_email' } {
  const { driver } = detail;
  if (driver == null) return { status: 'no_driver' };
  if (driver.email == null || driver.email === '') return { status: 'no_email' };
  return { driverId: driver.id };
}

/**
 * Sends one member invoice notice (invoice.MemberInvoice,
 * invoice.MemberCreditNote or invoice.MemberOverdue) to the driver through
 * dispatchDriverNotification (P2), with the PDF attached to the email and no
 * SMS: the SMS template is the push text. The events are required, so the
 * operator switch and the driver's preferences do not apply. Fail-open: the
 * dispatcher never throws and returns what a provider accepted.
 */
export async function dispatchMemberInvoiceNotice(
  detail: InvoiceDetail,
  eventType: MemberInvoiceEvent,
  driverId: string,
  pdf: Buffer,
  deps: AccountInvoiceSendDeps,
): Promise<NotificationDelivery[]> {
  const branding = await invoiceEmailBrandingOrDefault(detail, logger);
  // The e-invoice frozen at issue replaces or joins the PDF (security review PP-I1).
  const files = await invoiceEmailAttachments(
    detail,
    pdfAttachment(detail.invoice.invoiceNumber, pdf),
    logger,
  );
  const { delivered } = await dispatchDriverNotification(
    client,
    eventType,
    driverId,
    { ...fleetInvoiceVariables(detail), ...branding.variables },
    deps.templatesDirs,
    getPubSub(),
    {
      attachments: [...files, ...branding.attachments],
      sms: false,
    },
  );
  return delivered;
}

/** Emails a member invoice or its credit note to the driver (sendAccountInvoiceEmail). */
async function sendMemberInvoiceEmail(
  detail: InvoiceDetail,
  mode: AccountInvoiceSendMode,
  deps: AccountInvoiceSendDeps,
  audit: AccountInvoiceSendAudit,
): Promise<AccountInvoiceSendResult> {
  const { invoice } = detail;
  const recipient = memberInvoiceRecipient(detail);
  if ('status' in recipient) return recipient;
  // Fleets off: no member invoice notice, and the invoice stays unsent.
  if (!(await isFleetEnabled({ failClosed: true }))) return { status: 'fleets_off' };

  const pdf = await generateInvoicePdf(detail, deps);
  if (!(await markSent(invoice.id, mode))) return { status: 'already_sent' };

  const eventType =
    invoice.kind === 'credit_note' ? MEMBER_CREDIT_NOTE_EVENT : MEMBER_INVOICE_EVENT;
  const delivered = await dispatchMemberInvoiceNotice(
    detail,
    eventType,
    recipient.driverId,
    pdf,
    deps,
  );
  await writeInvoiceSentAudit(
    {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      eventType,
      delivered,
      resend: invoice.sentAt != null,
      actor: audit.actor,
    },
    audit.log,
  );
  return { status: 'sent', recipients: 1 };
}

/** A new fleet invoice told to the fleet's fleet users with payments:read. */
export const FLEET_MANAGER_INVOICE_EVENT = 'fleet.ManagerInvoiceIssued';

export interface FleetManagerInvoiceNoticeDeps extends AccountInvoiceSendDeps {
  /** The CSMS address the invoice link points at; defaults to CSMS_URL. */
  csmsUrl?: string | undefined;
}

/**
 * Tells the fleet's fleet users with payments:read that a fleet invoice was
 * issued (a fleet invoice only: never a credit note or a member invoice), in
 * their own language and time zone, with a link to the invoice. Sent once per
 * invoice (the `fleet_managers_notified_at` claim, P7); skipped while Fleets is
 * off. Returns the number of fleet users told. Fail-open (P9): a failure is
 * logged at warn and returns 0.
 */
export async function notifyFleetManagersOfInvoice(
  invoiceId: string,
  deps: FleetManagerInvoiceNoticeDeps,
  log: ServiceLogger,
): Promise<number> {
  try {
    if (!(await isFleetEnabled())) return 0;
    const detail = await getInvoice(invoiceId);
    const invoice = detail?.invoice;
    if (detail == null || invoice == null || invoice.fleetId == null) return 0;
    if (invoice.memberBilled || invoice.kind !== 'invoice') return 0;
    const managers = await loadFleetManagerRecipients(
      client,
      invoice.fleetId,
      FLEET_MANAGER_INVOICE_NOTICE_PERMISSION,
    );
    if (managers.length === 0) return 0;
    if (!(await claimFleetManagerInvoiceNotice(client, invoice.id))) return 0;
    const base = (deps.csmsUrl ?? process.env['CSMS_URL'] ?? 'http://localhost:7100').replace(
      /\/$/,
      '',
    );
    const variables = {
      ...fleetInvoiceVariables(detail),
      invoiceUrl: `${base}/invoices/${encodeURIComponent(invoice.id)}`,
    };
    for (const manager of managers) {
      await dispatchSystemNotification(
        client,
        FLEET_MANAGER_INVOICE_EVENT,
        manager,
        variables,
        deps.templatesDirs,
      );
    }
    return managers.length;
  } catch (err) {
    log.warn({ err, invoiceId }, 'Fleet manager invoice notice failed; continuing');
    return 0;
  }
}

/**
 * Emails an account invoice or its credit note with the PDF attached, routed
 * by `invoices.member_billed`:
 *
 * - Fleet invoice: invoice.FleetInvoice or invoice.FleetCreditNote to each
 *   billing contact of the fleet through dispatchSystemNotification (P2), in
 *   the language stored on the invoice and the system timezone. A fleet
 *   without billing contacts sends nothing (`no_contacts`).
 * - Member invoice: invoice.MemberInvoice or invoice.MemberCreditNote to the
 *   driver only, through dispatchDriverNotification (email and push, no SMS),
 *   in the driver's language. A driver that is gone (`no_driver`) or has no
 *   email (`no_email`) sends nothing.
 *
 * `invoices.sent_at` is the marker: mode `once` claims it only while it is
 * null, so an issue is emailed once (P7); `resend` sends again and sets it.
 * The PDF is rendered before the claim, so a render failure leaves the
 * invoice unsent. The dispatchers are fail-open per recipient (each attempt
 * is in the notification history). A send that at least one provider
 * accepted is audited as `invoice_sent` by `audit.actor` (a resend when the
 * invoice was emailed before).
 */
export async function sendAccountInvoiceEmail(
  invoiceId: string,
  mode: AccountInvoiceSendMode,
  deps: AccountInvoiceSendDeps,
  audit: AccountInvoiceSendAudit,
): Promise<AccountInvoiceSendResult> {
  const detail = await getInvoice(invoiceId);
  if (detail == null) return { status: 'not_found' };
  const { invoice } = detail;
  if (invoice.fleetId == null) return { status: 'not_fleet' };
  if (invoice.memberBilled) return sendMemberInvoiceEmail(detail, mode, deps, audit);

  const contacts = await loadFleetBillingContacts(client, invoice.fleetId);
  if (contacts.emails.length === 0) return { status: 'no_contacts' };

  const pdf = await generateInvoicePdf(detail, deps);
  if (!(await markSent(invoice.id, mode))) return { status: 'already_sent' };

  // The ZUGFeRD PDF replaces the plain PDF; a file that cannot be made never holds the email back.
  const files = await invoiceEmailAttachments(
    detail,
    pdfAttachment(invoice.invoiceNumber, pdf),
    logger,
  );
  const eventType = invoice.kind === 'credit_note' ? FLEET_CREDIT_NOTE_EVENT : FLEET_INVOICE_EVENT;
  const branding = await invoiceEmailBrandingOrDefault(detail, logger);
  const variables = { ...fleetInvoiceVariables(detail), ...branding.variables };
  const language = invoice.language ?? contacts.language ?? 'en';
  const timezone = await getSystemTimezone();
  const delivered: NotificationDelivery[] = [];
  for (const email of contacts.emails) {
    const result = await dispatchSystemNotification(
      client,
      eventType,
      { email, language, timezone },
      variables,
      deps.templatesDirs,
      [...files, ...branding.attachments],
    );
    delivered.push(...result.delivered);
  }
  await writeInvoiceSentAudit(
    {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      eventType,
      delivered,
      resend: invoice.sentAt != null,
      actor: audit.actor,
    },
    audit.log,
  );
  return { status: 'sent', recipients: contacts.emails.length };
}
