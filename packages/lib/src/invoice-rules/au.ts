// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceRuleItem } from './types.js';

/** Australia: A New Tax System (Goods and Services Tax) Act 1999, s 29-70(1). */
const ACT = 'GST Act 1999';

export const AU_RULE_ITEMS: readonly InvoiceRuleItem[] = [
  {
    key: 'sellerName',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${ACT} s 29-70(1)(c)(i)`,
  },
  {
    key: 'sellerTaxId',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${ACT} s 29-70(1)(c)(i) (ABN)`,
  },
  {
    key: 'buyerName',
    condition: { kind: 'atLeast', limit: { currency: 'AUD', cents: 100_000 } },
    severity: 'refuse',
    source: `${ACT} s 29-70(1)(c)(ii)`,
  },
  {
    key: 'issueDate',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${ACT} s 29-70(1)(c)(v)`,
  },
  {
    key: 'serviceType',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${ACT} s 29-70(1)(c)(iii)`,
  },
  {
    key: 'quantity',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${ACT} s 29-70(1)(c)(iii)`,
  },
  {
    key: 'grossTotal',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${ACT} s 29-70(1)(c)(iii)`,
  },
  {
    key: 'taxStatusPerLine',
    condition: { kind: 'zeroRateLine' },
    severity: 'refuse',
    source: `${ACT} s 29-70(1)(c)(iv)`,
  },
  {
    key: 'taxAmount',
    condition: { kind: 'always' },
    severity: 'refuse',
    source: `${ACT} s 29-70(1)(c)(vi)`,
  },
  {
    key: 'taxInvoiceTitle',
    condition: { kind: 'always' },
    severity: 'warn',
    source: `${ACT} s 29-70(1)(d), GSTR 2013/1 (paragraph unconfirmed)`,
  },
  {
    key: 'currency',
    condition: { kind: 'foreignCurrency' },
    severity: 'warn',
    source: 'ATO guidance on GST in a foreign currency (paragraph unconfirmed)',
  },
];
