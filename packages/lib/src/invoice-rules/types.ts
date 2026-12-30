// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceLanguage } from '../invoice-labels.js';

/** The invoice rules profiles, one per legal system with its own invoice content rules. */
export const INVOICE_RULES_PROFILES = ['eu', 'de', 'gb', 'au', 'ca', 'general'] as const;
export type InvoiceRulesProfileId = (typeof INVOICE_RULES_PROFILES)[number];

/** A template's choice: a profile, or `auto` for the profile of the company country. */
export const INVOICE_RULES_CHOICES = ['auto', ...INVOICE_RULES_PROFILES] as const;
export type InvoiceRulesChoice = (typeof INVOICE_RULES_CHOICES)[number];

/**
 * `refuse` blocks the save and the issue; `warn` only tells the operator. The issue lets one
 * `refuse` item pass with an operator alert: `exemptionNote` (`assertInvoiceRulesMet`).
 */
export type InvoiceRuleSeverity = 'refuse' | 'warn';

/** The things an invoice must show. */
export const INVOICE_RULE_ITEM_KEYS = [
  'sellerName',
  'sellerAddress',
  'sellerTaxId',
  'sellerVatId',
  'buyerName',
  'buyerAddress',
  'buyerTaxId',
  'invoiceNumber',
  'issueDate',
  'serviceDate',
  'serviceType',
  'quantity',
  'unitPrice',
  'netPerRate',
  'netPerLine',
  'taxRate',
  'taxAmount',
  'grossTotal',
  'exemptionNote',
  'taxStatusPerLine',
  'reverseChargeNote',
  'currency',
  'taxInvoiceTitle',
  'paymentTerms',
  'creditNoteReference',
  'evseId',
  'businessLocation',
] as const;
export type InvoiceRuleItemKey = (typeof INVOICE_RULE_ITEM_KEYS)[number];

/** An amount limit in its currency (minor units). */
export interface InvoiceRuleLimit {
  currency: string;
  cents: number;
}

/**
 * When an item is required. Gross totals compare by absolute value; a total in
 * another currency than the limit counts as above it, since no exchange rate is kept.
 */
export type InvoiceRuleCondition =
  | { kind: 'always' }
  /** A full invoice: above the simplified limit, or reverse charge (and for the UK a 0 % line). */
  | { kind: 'fullInvoice'; limit: InvoiceRuleLimit; zeroRateNeedsFull?: true }
  /** Germany: a business buyer above the small invoice limit, or reverse charge. */
  | { kind: 'businessFullInvoice'; limit: InvoiceRuleLimit }
  /** The small invoice itself: at most the limit. */
  | { kind: 'smallInvoice'; limit: InvoiceRuleLimit }
  | { kind: 'atLeast'; limit: InvoiceRuleLimit }
  | { kind: 'reverseCharge' }
  | { kind: 'zeroRateLine' }
  | { kind: 'zeroRateLineAtLeast'; limit: InvoiceRuleLimit }
  | { kind: 'foreignCurrency' }
  | { kind: 'creditNote' };
export type InvoiceRuleConditionKind = InvoiceRuleCondition['kind'];

export interface InvoiceRuleItem {
  key: InvoiceRuleItemKey;
  condition: InvoiceRuleCondition;
  severity: InvoiceRuleSeverity;
  /** The legal source, shown to the operator as written. */
  source: string;
}

export interface InvoiceRulesProfile {
  id: InvoiceRulesProfileId;
  /** The currency the tax amount must be in; null where no rule asks for one. */
  nationalCurrency: string | null;
  items: readonly InvoiceRuleItem[];
}

/** What an issued invoice is: the facts its conditions read. */
export interface InvoiceFacts {
  kind: 'invoice' | 'credit_note';
  /** `business` for a fleet invoice, `consumer` for a driver or member invoice. */
  buyer: 'business' | 'consumer';
  currency: string;
  /** Gross total in minor units; negative on a credit note. */
  totalCents: number;
  zeroRateLine: boolean;
  reverseCharge: boolean;
  language: InvoiceLanguage;
}

/**
 * What a template save knows without an invoice: whether an active tariff bills at
 * 0 % tax, and `company.currency`, the one currency the platform bills in.
 */
export interface InvoiceTemplateFacts {
  zeroRateTariffActive: boolean;
  currency: string;
}

/**
 * `shown`: the invoice prints it. `missing`: it does not. `conditional`: decided
 * at issue (needs the facts). `notRequired`: the condition does not hold.
 */
export type InvoiceRuleStatus = 'shown' | 'missing' | 'conditional' | 'notRequired';

export interface InvoiceRuleResult extends InvoiceRuleItem {
  status: InvoiceRuleStatus;
  /** A missing item that refuses the save or the issue. */
  blocking: boolean;
}
