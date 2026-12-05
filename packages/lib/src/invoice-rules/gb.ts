// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceRuleCondition, InvoiceRuleItem } from './types.js';

/**
 * United Kingdom: The Value Added Tax Regulations 1995. A simplified invoice up to
 * GBP 250 including VAT (reg 16), not with exempt lines (reg 16(2)), counting a
 * 0 % line as exempt, and not with reverse charge.
 */
const REGS = 'VAT Regulations 1995';
const FULL: InvoiceRuleCondition = {
  kind: 'fullInvoice',
  limit: { currency: 'GBP', cents: 25_000 },
  zeroRateNeedsFull: true,
};
const SMALL: InvoiceRuleCondition = {
  kind: 'smallInvoice',
  limit: { currency: 'GBP', cents: 25_000 },
};

export const GB_RULE_ITEMS: readonly InvoiceRuleItem[] = [
  {
    key: 'sellerName',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${REGS} reg 14(1)(d), 16(1)`,
  },
  {
    key: 'sellerAddress',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${REGS} reg 14(1)(d), 16(1)`,
  },
  {
    key: 'sellerVatId',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${REGS} reg 14(1)(d), 16(1)`,
  },
  { key: 'buyerName', condition: FULL, severity: 'refuse', source: `${REGS} reg 14(1)(e)` },
  { key: 'buyerAddress', condition: FULL, severity: 'refuse', source: `${REGS} reg 14(1)(e)` },
  { key: 'invoiceNumber', condition: FULL, severity: 'refuse', source: `${REGS} reg 14(1)(a)` },
  { key: 'issueDate', condition: FULL, severity: 'refuse', source: `${REGS} reg 14(1)(c)` },
  {
    key: 'serviceDate',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${REGS} reg 14(1)(b), 16(1)`,
  },
  {
    key: 'serviceType',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${REGS} reg 14(1)(g), 16(1)`,
  },
  { key: 'quantity', condition: FULL, severity: 'refuse', source: `${REGS} reg 14(1)(h)` },
  { key: 'unitPrice', condition: FULL, severity: 'refuse', source: `${REGS} reg 14(1)(m)` },
  { key: 'netPerLine', condition: FULL, severity: 'refuse', source: `${REGS} reg 14(1)(h), (i)` },
  {
    key: 'taxRate',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${REGS} reg 14(1)(h), 16(1)`,
  },
  { key: 'taxAmount', condition: FULL, severity: 'refuse', source: `${REGS} reg 14(1)(l)` },
  { key: 'grossTotal', condition: SMALL, severity: 'refuse', source: `${REGS} reg 16(1)` },
  {
    key: 'reverseChargeNote',
    condition: { kind: 'reverseCharge' },
    severity: 'refuse',
    source: `${REGS} reg 14(1)(o)`,
  },
  {
    key: 'currency',
    condition: { kind: 'foreignCurrency' },
    severity: 'warn',
    source: `${REGS} reg 14(1)(l), HMRC VAT Notice 700/21 section 4.1`,
  },
];
