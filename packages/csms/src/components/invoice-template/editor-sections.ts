// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_CUSTOM_COLUMNS } from '@evtivity/lib/invoice-table-layout';

/** The collapsible section cards of the invoice template editor, in page order. */
export const EDITOR_SECTIONS = [
  'style',
  'rules',
  'blocks',
  'columns',
  'descriptionParts',
  'sellerFields',
  'recipientFields',
  'pageNumber',
  'numbering',
  'texts',
] as const;
export type EditorSection = (typeof EDITOR_SECTIONS)[number];

const TEXT_FIELDS = ['intro', 'closing', 'footer'];
const CUSTOM_COLUMNS: readonly string[] = INVOICE_CUSTOM_COLUMNS;

/**
 * The section whose fields fix a save problem or warning code, or null for a
 * code no section holds. The rule is the code before the first colon.
 */
export function sectionOfCode(code: string): EditorSection | null {
  const colon = code.indexOf(':');
  const rule = colon < 0 ? code : code.slice(0, colon);
  const subject = colon < 0 ? '' : code.slice(colon + 1);
  if (rule === 'rules_missing' || rule === 'rules_warning') return 'rules';
  if (rule.startsWith('numbering_')) return 'numbering';
  if (
    rule === 'accent_low_contrast' ||
    rule === 'seller_details_need_letterhead' ||
    rule === 'seller_details_on_letterhead'
  ) {
    return 'style';
  }
  if (rule === 'column_too_narrow' || rule === 'custom_text_empty') return 'columns';
  // A custom column's cell text "<key>.text" or caption "<language>.<key>".
  const [first, second] = subject.split('.');
  if (second === 'text' && first != null && CUSTOM_COLUMNS.includes(first)) return 'columns';
  if (rule === 'label_empty' && second != null && CUSTOM_COLUMNS.includes(second)) {
    return 'columns';
  }
  if (rule === 'label_empty' || rule === 'zero_rate_note_empty') return 'texts';
  const field = subject.split('.')[1];
  if (field != null && TEXT_FIELDS.includes(field)) return 'texts';
  return null;
}

/** How many of the codes each section holds. */
export function countBySection(codes: readonly string[]): Partial<Record<EditorSection, number>> {
  const counts: Partial<Record<EditorSection, number>> = {};
  for (const code of codes) {
    const section = sectionOfCode(code);
    if (section != null) counts[section] = (counts[section] ?? 0) + 1;
  }
  return counts;
}
