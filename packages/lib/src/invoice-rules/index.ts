// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceTemplateDocument } from '../invoice-template-document.js';
import { checkRuleItem } from './checks.js';
import { conditionApplies } from './conditions.js';
import type {
  InvoiceFacts,
  InvoiceRuleResult,
  InvoiceRulesProfile,
  InvoiceTemplateFacts,
} from './types.js';

/**
 * Invoice rules profiles: what an invoice must show per country, each item with
 * its legal source. Browser-safe (`@evtivity/lib/invoice-rules`).
 */

export * from './types.js';
export { conditionApplies } from './conditions.js';
export { smallInvoiceApplies } from './checks.js';
export { resolveInvoiceRulesProfile } from './profiles.js';

/**
 * Every item of the profile with its status for the document. Without facts
 * (save, editor) the strictest case is checked and items that need the facts
 * are `conditional` or, when the template cannot show them, missing as a
 * warning, unless the template facts of a save decide them; with facts (the
 * issue) the invoice itself decides.
 */
export function invoiceRulesChecklist(
  document: InvoiceTemplateDocument,
  profile: InvoiceRulesProfile,
  facts?: InvoiceFacts,
  template?: InvoiceTemplateFacts,
): InvoiceRuleResult[] {
  return profile.items.map((item) => {
    const applies = conditionApplies(item.condition, facts, template);
    if (applies === false) return { ...item, status: 'notRequired', blocking: false };
    const status = checkRuleItem(item.key, document, profile, facts, template);
    return {
      ...item,
      status,
      blocking: status === 'missing' && item.severity === 'refuse' && applies === true,
    };
  });
}

/**
 * The missing items: `blocking` ones refuse the save or the issue (a missing exemption
 * note the save only, `assertInvoiceRulesMet`), the others are warnings.
 */
export function invoiceRulesProblems(
  document: InvoiceTemplateDocument,
  profile: InvoiceRulesProfile,
  facts?: InvoiceFacts,
  template?: InvoiceTemplateFacts,
): InvoiceRuleResult[] {
  return invoiceRulesChecklist(document, profile, facts, template).filter(
    (r) => r.status === 'missing',
  );
}
