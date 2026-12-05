// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AppError, createLogger } from '@evtivity/lib';
import type { ServiceLogger } from '@evtivity/lib';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import { invoiceRulesProblems, resolveInvoiceRulesProfile } from '@evtivity/lib/invoice-rules';
import type {
  InvoiceFacts,
  InvoiceRuleItemKey,
  InvoiceRulesProfileId,
} from '@evtivity/lib/invoice-rules';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { raiseInvoiceIssueAlert } from '@evtivity/database';

const defaultLogger = createLogger('invoice-rules-guard');

/** What the issue transaction knows when it checks the rules: the revision, the snapshot and the invoice. */
export interface InvoiceRulesIssueInput {
  invoiceId: string;
  invoiceNumber: string;
  templateRevisionId: string;
  document: InvoiceTemplateDocument;
  snapshot: {
    language: InvoiceLanguage;
    seller: { country: string | null };
    reverseCharge: boolean;
  };
  invoice: {
    kind: string;
    fleetId: string | null;
    memberBilled: boolean;
    currency: string;
    totalCents: number;
  };
  lines: ReadonlyArray<{ taxRate: string | number }>;
}

/** An issue refused because the template misses a required item of the invoice's rules profile. */
export class InvoiceRulesMissingError extends AppError {
  readonly profile: InvoiceRulesProfileId;
  readonly missing: ReadonlyArray<{ key: InvoiceRuleItemKey; source: string }>;
  constructor(
    profile: InvoiceRulesProfileId,
    missing: ReadonlyArray<{ key: InvoiceRuleItemKey; source: string }>,
  ) {
    super(
      `The invoice template misses what the ${profile} invoice rules require: ${missing
        .map((m) => `${m.key} (${m.source})`)
        .join(', ')}. No invoice was issued.`,
      409,
      'INVOICE_RULES_MISSING',
    );
    this.name = 'InvoiceRulesMissingError';
    this.profile = profile;
    this.missing = missing;
  }
}

/**
 * The facts of an invoice the rules read: a fleet invoice bills a business, a
 * driver or member invoice a consumer. Reverse charge comes from the snapshot.
 */
export function invoiceIssueFacts(input: InvoiceRulesIssueInput): InvoiceFacts {
  const { invoice } = input;
  return {
    kind: invoice.kind === 'credit_note' ? 'credit_note' : 'invoice',
    buyer: invoice.fleetId != null && !invoice.memberBilled ? 'business' : 'consumer',
    currency: invoice.currency.toUpperCase(),
    totalCents: invoice.totalCents,
    zeroRateLine: input.lines.some((line) => Number(line.taxRate) === 0),
    reverseCharge: input.snapshot.reverseCharge,
    language: input.snapshot.language,
  };
}

/**
 * Second layer of the save check, in the issue transaction: the revision's
 * document under the invoice's facts and the profile of the snapshot seller's
 * country. A missing required item refuses the issue (the transaction rolls
 * back, the number returns), logs at error and raises the operator alert,
 * since an operator must fix the template; never a silent invoice. Two items
 * only warn: a missing exemption note on a 0 % line (OD-17: the invoice
 * issues, logs at warn and raises the alert, so invoicing never stops on an
 * upgrade and credit notes of earlier invoices always issue; the template
 * save still refuses it while an active tariff bills at 0 %, OD-8), and a
 * missing converted tax amount (an invoice in another currency than the
 * national one), which the renderer cannot print yet.
 */
export function assertInvoiceRulesMet(
  input: InvoiceRulesIssueInput,
  logger: ServiceLogger = defaultLogger,
): void {
  const profile = resolveInvoiceRulesProfile(
    input.document.rulesProfile,
    input.snapshot.seller.country,
  );
  const facts = invoiceIssueFacts(input);
  const problems = invoiceRulesProblems(input.document, profile, facts);
  if (problems.some((item) => item.key === 'currency')) {
    logger.warn(
      {
        invoiceId: input.invoiceId,
        invoiceNumber: input.invoiceNumber,
        profile: profile.id,
        currency: facts.currency,
        nationalCurrency: profile.nationalCurrency,
      },
      'Invoice issued in another currency than the national one without the VAT amount converted to the national currency',
    );
  }
  if (problems.some((item) => item.blocking && item.key === 'exemptionNote')) {
    logger.warn(
      {
        invoiceId: input.invoiceId,
        invoiceNumber: input.invoiceNumber,
        templateRevisionId: input.templateRevisionId,
        profile: profile.id,
        language: facts.language,
      },
      'Invoice issued with a 0 % line but no exemption note in its language: add the note to the template',
    );
    raiseInvoiceIssueAlert({
      kind: 'exemption_note_missing',
      invoiceNumber: input.invoiceNumber,
      templateRevisionId: input.templateRevisionId,
      details: { profile: profile.id, language: facts.language },
    });
  }
  const missing = problems.filter((item) => item.blocking && item.key !== 'exemptionNote');
  if (missing.length === 0) return;
  logger.error(
    {
      invoiceId: input.invoiceId,
      invoiceNumber: input.invoiceNumber,
      templateRevisionId: input.templateRevisionId,
      profile: profile.id,
      missing: missing.map((item) => item.key),
    },
    'Invoice issue refused: the template misses items its invoice rules profile requires',
  );
  raiseInvoiceIssueAlert({
    kind: 'rules_missing',
    invoiceNumber: input.invoiceNumber,
    templateRevisionId: input.templateRevisionId,
    details: { profile: profile.id, missing: missing.map((item) => item.key) },
  });
  throw new InvoiceRulesMissingError(
    profile.id,
    missing.map((item) => ({ key: item.key, source: item.source })),
  );
}
