// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceRuleCondition, InvoiceRuleItem } from './types.js';

/** Canada: Input Tax Credit Information (GST/HST) Regulations, SOR/91-45 s 3, by gross total band. */
const REGS = 'SOR/91-45';
const FROM_100: InvoiceRuleCondition = {
  kind: 'atLeast',
  limit: { currency: 'CAD', cents: 10_000 },
};
const FROM_500: InvoiceRuleCondition = {
  kind: 'atLeast',
  limit: { currency: 'CAD', cents: 50_000 },
};

export const CA_RULE_ITEMS: readonly InvoiceRuleItem[] = [
  {
    key: 'sellerName',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${REGS} s 3(a)`,
  },
  { key: 'issueDate', condition: { kind: 'always' }, severity: 'refuse', source: `${REGS} s 3(a)` },
  {
    key: 'grossTotal',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${REGS} s 3(a)`,
  },
  {
    key: 'sellerTaxId',
    condition: FROM_100,
    severity: 'refuse',
    source: `${REGS} s 3(b) (GST/HST registration number)`,
  },
  {
    key: 'taxAmount',
    condition: FROM_100,
    severity: 'refuse',
    source: `${REGS} s 3(b), Excise Tax Act s 223(1)`,
  },
  {
    key: 'taxStatusPerLine',
    condition: { kind: 'zeroRateLineAtLeast', limit: { currency: 'CAD', cents: 10_000 } },
    severity: 'refuse',
    source: `${REGS} s 3(b)`,
  },
  { key: 'buyerName', condition: FROM_500, severity: 'refuse', source: `${REGS} s 3(c)` },
  { key: 'serviceType', condition: FROM_500, severity: 'refuse', source: `${REGS} s 3(c)` },
  { key: 'paymentTerms', condition: FROM_500, severity: 'refuse', source: `${REGS} s 3(c)` },
];
