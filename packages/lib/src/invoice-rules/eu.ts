// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceRuleCondition, InvoiceRuleItem } from './types.js';

/**
 * EU base: Council Directive 2006/112/EC, for Member States without their own
 * profile. Simplified invoices up to EUR 100 (Art. 220a(1)(a)), never with
 * reverse charge (Art. 220a(2)).
 */
const DIRECTIVE = 'Directive 2006/112/EC';
const FULL: InvoiceRuleCondition = {
  kind: 'fullInvoice',
  limit: { currency: 'EUR', cents: 10_000 },
};

export const EU_RULE_ITEMS: readonly InvoiceRuleItem[] = [
  {
    key: 'sellerName',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(5), 226b(b)`,
  },
  {
    key: 'sellerAddress',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(5)`,
  },
  {
    key: 'sellerVatId',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(3)`,
  },
  {
    key: 'buyerName',
    condition: FULL,
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(5), 226b`,
  },
  {
    key: 'buyerAddress',
    condition: FULL,
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(5), 226b`,
  },
  {
    key: 'buyerTaxId',
    condition: { kind: 'reverseCharge' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(4)`,
  },
  { key: 'invoiceNumber', condition: FULL, severity: 'refuse', source: `${DIRECTIVE} Art. 226(2)` },
  {
    key: 'issueDate',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(1), 226b(a)`,
  },
  {
    key: 'serviceDate',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(7)`,
  },
  {
    key: 'serviceType',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(6), 226b(c)`,
  },
  { key: 'quantity', condition: FULL, severity: 'refuse', source: `${DIRECTIVE} Art. 226(6)` },
  { key: 'unitPrice', condition: FULL, severity: 'refuse', source: `${DIRECTIVE} Art. 226(8)` },
  { key: 'netPerRate', condition: FULL, severity: 'refuse', source: `${DIRECTIVE} Art. 226(8)` },
  { key: 'taxRate', condition: FULL, severity: 'refuse', source: `${DIRECTIVE} Art. 226(9)` },
  {
    key: 'taxAmount',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(10), 226b(d)`,
  },
  {
    key: 'grossTotal',
    condition: { kind: 'always' },
    severity: 'warn',
    source: `Recommended, not in ${DIRECTIVE} Art. 226`,
  },
  {
    key: 'exemptionNote',
    condition: { kind: 'zeroRateLine' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(11)`,
  },
  {
    key: 'reverseChargeNote',
    condition: { kind: 'reverseCharge' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 226(11a)`,
  },
  {
    key: 'currency',
    condition: { kind: 'foreignCurrency' },
    severity: 'warn',
    source: `${DIRECTIVE} Art. 230`,
  },
  {
    key: 'creditNoteReference',
    condition: { kind: 'creditNote' },
    severity: 'refuse',
    source: `${DIRECTIVE} Art. 219, 226b(e)`,
  },
];
