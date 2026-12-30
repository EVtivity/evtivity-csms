// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/** The answer of `POST /v1/invoices/:id/send`. */
export interface InvoiceSendResult {
  /** Whether a mail server accepted an email. */
  emailed: boolean;
}

/** Who an invoice email goes to, as far as the page knows it. */
export interface InvoiceSendTarget {
  number: string;
  /** The billed fleet, whose billing contacts get the invoice; null for a driver. */
  fleetName: string | null;
  fleetEmails?: readonly string[] | null | undefined;
  driver?: { firstName: string; lastName: string; email: string | null } | null | undefined;
  /** The PDF goes with it: an invoice of a fleet or of a fleet member. */
  withPdf: boolean;
}

/** The question before an invoice is emailed: which invoice, to whom, at which email addresses. */
export function invoiceSendQuestion(target: InvoiceSendTarget, t: TFunction): string {
  const { number, fleetName, driver } = target;
  const name =
    fleetName != null
      ? t('invoices.billingContactsOf', { fleet: fleetName })
      : `${driver?.firstName ?? ''} ${driver?.lastName ?? ''}`.trim() || t('invoices.theDriver');
  const emails = fleetName != null ? (target.fleetEmails ?? []) : [driver?.email ?? ''];
  const known = emails.filter((email) => email !== '');
  const recipient = known.length > 0 ? `${name} (${known.join(', ')})` : name;
  return t(target.withPdf ? 'invoices.confirmSendPdf' : 'invoices.confirmSend', {
    number,
    recipient,
  });
}

/** The answer of the routes that issue an account invoice and email it. */
export interface InvoiceIssueResult extends InvoiceSendResult {
  /** Nothing was sent: no billing contact, or a driver without an email address. */
  noRecipient?: boolean;
}

/** The message after an account invoice was issued. Without an email it says what to do. */
export function invoiceIssuedToast(
  result: InvoiceIssueResult,
  texts: { emailed: string; noRecipient: string },
  t: TFunction,
): { variant: 'success' | 'warning'; title: string } {
  if (result.emailed) return { variant: 'success', title: texts.emailed };
  return {
    variant: 'warning',
    title: result.noRecipient === true ? texts.noRecipient : t('fleets.invoices.emailFailed'),
  };
}

/** The message after a send: the success only when an email went out. */
export function invoiceSentToast(
  result: InvoiceSendResult,
  sent: string,
  t: TFunction,
): { variant: 'success' | 'warning'; title: string; description?: string } {
  return result.emailed
    ? { variant: 'success', title: sent }
    : {
        variant: 'warning',
        title: t('invoices.notEmailed'),
        description: t('invoices.notEmailedHelp'),
      };
}
