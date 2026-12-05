// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceRuleItem } from './types.js';

/**
 * Every other country: warnings only. The EV charging receipt items of NIST
 * Handbook 44 (2026) section 3.40, UR.3.3, for US states that adopted it.
 */
const HB44 = 'NIST Handbook 44 (2026) 3.40 UR.3.3';

export const GENERAL_RULE_ITEMS: readonly InvoiceRuleItem[] = [
  { key: 'sellerName', condition: { kind: 'always' }, severity: 'warn', source: `${HB44}(h)` },
  {
    key: 'businessLocation',
    condition: { kind: 'always' },
    severity: 'warn',
    source: `${HB44}(i)`,
  },
  { key: 'quantity', condition: { kind: 'always' }, severity: 'warn', source: `${HB44}(a)` },
  { key: 'unitPrice', condition: { kind: 'always' }, severity: 'warn', source: `${HB44}(c)` },
  { key: 'evseId', condition: { kind: 'always' }, severity: 'warn', source: `${HB44}(g)` },
  { key: 'grossTotal', condition: { kind: 'always' }, severity: 'warn', source: `${HB44}(f)` },
];
