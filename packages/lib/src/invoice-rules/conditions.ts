// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type {
  InvoiceFacts,
  InvoiceRuleCondition,
  InvoiceRuleLimit,
  InvoiceTemplateFacts,
} from './types.js';

/** True when the gross total is above the limit; another currency counts as above it. */
function above(facts: InvoiceFacts, limit: InvoiceRuleLimit): boolean {
  if (facts.currency.toUpperCase() !== limit.currency) return true;
  return Math.abs(facts.totalCents) > limit.cents;
}

function atLeast(facts: InvoiceFacts, limit: InvoiceRuleLimit): boolean {
  if (facts.currency.toUpperCase() !== limit.currency) return true;
  return Math.abs(facts.totalCents) >= limit.cents;
}

/**
 * Whether an item's condition holds. Without facts (a template save or the
 * editor) it takes the strictest case: a business buyer above every limit,
 * invoices and credit notes alike; conditions that need the facts answer
 * `conditional`, except that the template facts of a save with an active 0 %
 * tariff make a 0 % line certain.
 */
export function conditionApplies(
  condition: InvoiceRuleCondition,
  facts: InvoiceFacts | undefined,
  template?: InvoiceTemplateFacts,
): boolean | 'conditional' {
  switch (condition.kind) {
    case 'always':
      return true;
    case 'fullInvoice':
      if (facts == null) return true;
      return (
        above(facts, condition.limit) ||
        facts.reverseCharge ||
        (condition.zeroRateNeedsFull === true && facts.zeroRateLine)
      );
    case 'businessFullInvoice':
      if (facts == null) return true;
      return facts.buyer === 'business' && (above(facts, condition.limit) || facts.reverseCharge);
    case 'smallInvoice':
      if (facts == null) return false;
      return !above(facts, condition.limit);
    case 'atLeast':
      return facts == null || atLeast(facts, condition.limit);
    case 'reverseCharge':
      return facts == null ? 'conditional' : facts.reverseCharge;
    // A reverse charge invoice states the reverse charge note instead of an exemption.
    case 'zeroRateLine':
      if (facts == null) return template?.zeroRateTariffActive === true || 'conditional';
      return facts.zeroRateLine && !facts.reverseCharge;
    case 'zeroRateLineAtLeast':
      if (facts == null) return template?.zeroRateTariffActive === true || 'conditional';
      return facts.zeroRateLine && !facts.reverseCharge && atLeast(facts, condition.limit);
    case 'foreignCurrency':
      return facts == null ? 'conditional' : true;
    case 'creditNote':
      return facts == null || facts.kind === 'credit_note';
  }
}
