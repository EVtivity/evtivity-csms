// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceRuleCondition, InvoiceRuleItem } from './types.js';

/**
 * Germany: § 14 Abs. 4 UStG binds invoices to businesses (UStAE 14.5 Abs. 1);
 * the Kleinbetragsrechnung up to EUR 250 gross (§ 33 UStDV), never with reverse charge.
 */
const BUSINESS: InvoiceRuleCondition = {
  kind: 'businessFullInvoice',
  limit: { currency: 'EUR', cents: 25_000 },
};
const SMALL: InvoiceRuleCondition = {
  kind: 'smallInvoice',
  limit: { currency: 'EUR', cents: 25_000 },
};

export const DE_RULE_ITEMS: readonly InvoiceRuleItem[] = [
  {
    key: 'sellerName',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 1 UStG, § 33 Nr. 1 UStDV',
  },
  {
    key: 'sellerAddress',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 1 UStG, § 33 Nr. 1 UStDV',
  },
  { key: 'sellerTaxId', condition: BUSINESS, severity: 'refuse', source: '§ 14 Abs. 4 Nr. 2 UStG' },
  {
    key: 'sellerVatId',
    condition: { kind: 'reverseCharge' },
    severity: 'refuse',
    source: '§ 14a Abs. 1, 3 UStG, UStAE 14a.1 Abs. 3',
  },
  { key: 'buyerName', condition: BUSINESS, severity: 'refuse', source: '§ 14 Abs. 4 Nr. 1 UStG' },
  {
    key: 'buyerAddress',
    condition: BUSINESS,
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 1 UStG',
  },
  {
    key: 'buyerTaxId',
    condition: { kind: 'reverseCharge' },
    severity: 'refuse',
    source: '§ 14a Abs. 1, 3 UStG, UStAE 14a.1 Abs. 3',
  },
  {
    key: 'invoiceNumber',
    condition: BUSINESS,
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 4 UStG, UStAE 14.5 Abs. 10, 11',
  },
  {
    key: 'issueDate',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 3 UStG, § 33 Nr. 2 UStDV',
  },
  {
    key: 'serviceDate',
    condition: BUSINESS,
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 6 UStG, § 31 Abs. 4 UStDV, UStAE 14.5 Abs. 16',
  },
  {
    key: 'serviceType',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 5 UStG, § 33 Nr. 3 UStDV, UStAE 3.5 Abs. 2 Nr. 8',
  },
  {
    key: 'quantity',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 5 UStG, § 33 Nr. 3 UStDV',
  },
  {
    key: 'unitPrice',
    condition: { kind: 'always' },
    severity: 'warn',
    source:
      'Directive 2006/112/EC Art. 226(8); not in § 14 Abs. 4 UStG (unconfirmed for German audits)',
  },
  { key: 'netPerRate', condition: BUSINESS, severity: 'refuse', source: '§ 14 Abs. 4 Nr. 7 UStG' },
  {
    key: 'taxRate',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 8 UStG, § 33 Nr. 4 UStDV',
  },
  {
    key: 'taxAmount',
    condition: BUSINESS,
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 8 UStG, UStAE 14.5 Abs. 20',
  },
  { key: 'grossTotal', condition: SMALL, severity: 'refuse', source: '§ 33 Nr. 4 UStDV' },
  {
    key: 'exemptionNote',
    condition: { kind: 'zeroRateLine' },
    severity: 'refuse',
    source: '§ 14 Abs. 4 Nr. 8 UStG, UStAE 14.5 Abs. 20',
  },
  {
    key: 'reverseChargeNote',
    condition: { kind: 'reverseCharge' },
    severity: 'refuse',
    source: '§ 14a Abs. 1, 5 UStG, UStAE 14a.1 Abs. 6',
  },
  {
    key: 'currency',
    condition: { kind: 'foreignCurrency' },
    severity: 'warn',
    source: 'Directive 2006/112/EC Art. 230, § 16 Abs. 6 UStG (German provision unconfirmed)',
  },
  {
    key: 'creditNoteReference',
    condition: { kind: 'creditNote' },
    severity: 'refuse',
    source: 'UStAE 14.11 Abs. 1',
  },
];
