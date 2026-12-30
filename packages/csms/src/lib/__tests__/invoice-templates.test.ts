// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  describeTemplateCode,
  templateBadges,
  templateProblems,
  templateTextError,
} from '../invoice-templates';

const t = ((key: string, opts?: { subject?: string; n?: number }) => {
  if (key === 'invoiceTemplates.codes.unknown_rule_x') return key;
  if (opts?.n != null) return `${key}[${String(opts.n)}]`;
  return opts?.subject != null && opts.subject !== '' ? `${key}[${opts.subject}]` : key;
}) as unknown as TFunction;

describe('templateProblems', () => {
  it('reads details.problems of a refused save', () => {
    expect(templateProblems({ details: { problems: ['a', 'b'] } })).toEqual(['a', 'b']);
  });

  it('is null for a body without a string list', () => {
    expect(templateProblems(null)).toBeNull();
    expect(templateProblems({ details: { problems: [1] } })).toBeNull();
    expect(templateProblems({ details: { name: 'x' } })).toBeNull();
  });
});

describe('templateTextError', () => {
  const raw = ((key: string, opts?: Record<string, unknown>) =>
    opts != null ? `${key}:${JSON.stringify(opts)}` : key) as unknown as TFunction;

  it('names the limit of the field a text is too long for', () => {
    const limitOf = (subject: string): string | null =>
      templateTextError([`text_too_long:${subject}`], subject, raw);
    expect(limitOf('description.separator')).toBe('validation.maxLength:{"max":10}');
    expect(limitOf('custom.text')).toBe('validation.maxLength:{"max":500}');
    expect(limitOf('de.custom')).toBe('validation.maxLength:{"max":300}');
    expect(limitOf('de.columns.net')).toBe('validation.maxLength:{"max":300}');
    expect(limitOf('de.zeroRateNote')).toBe('validation.maxLength:{"max":500}');
    expect(limitOf('de.intro')).toBe('validation.maxLength:{"max":2000}');
  });

  it('names a refused template feature, and nothing for another field or rule', () => {
    expect(templateTextError(['template_not_allowed:de.intro'], 'de.intro', raw)).toBe(
      'invoiceTemplates.codes.template_not_allowed:{"subject":"invoiceTemplates.textFields.intro (de)"}',
    );
    expect(templateTextError(['template_not_allowed:de.intro'], 'en.intro', raw)).toBeNull();
    expect(templateTextError(['label_empty:de.custom'], 'de.custom', raw)).toBeNull();
  });
});

describe('describeTemplateCode', () => {
  it('names the field of a text over its limit and of a letterhead margin', () => {
    expect(describeTemplateCode('text_too_long:description.separator', t)).toBe(
      'invoiceTemplates.codes.text_too_long[invoiceTemplates.descriptionSeparator]',
    );
    expect(describeTemplateCode('text_too_long:custom.text', t)).toBe(
      'invoiceTemplates.codes.text_too_long[invoiceTemplates.customColumn.text (invoiceTemplates.columns.custom)]',
    );
    expect(describeTemplateCode('text_too_long:de.zeroRateNote', t)).toBe(
      'invoiceTemplates.codes.text_too_long[invoiceTemplates.zeroRateNote (de)]',
    );
    expect(describeTemplateCode('text_too_long:de.intro', t)).toBe(
      'invoiceTemplates.codes.text_too_long[invoiceTemplates.textFields.intro (de)]',
    );
    expect(describeTemplateCode('text_too_long:de.columns.net', t)).toBe(
      'invoiceTemplates.codes.text_too_long[BETRAG (de)]',
    );
    expect(describeTemplateCode('letterhead_margin_invalid:letterheadTopMm', t)).toBe(
      'invoiceTemplates.codes.letterhead_margin_invalid[invoiceTemplates.letterheadTopMm]',
    );
  });

  it('names the item of a missing or warned rules profile item', () => {
    expect(describeTemplateCode('rules_missing:netPerRate', t)).toBe(
      'invoiceTemplates.codes.rules_missing[invoiceTemplates.rules.items.netPerRate]',
    );
    expect(describeTemplateCode('rules_warning:evseId', t)).toBe(
      'invoiceTemplates.codes.rules_warning[invoiceTemplates.rules.items.evseId]',
    );
  });

  it('names the label and language of a blank label', () => {
    expect(describeTemplateCode('label_empty:de.columns.net', t)).toBe(
      'invoiceTemplates.codes.label_empty[BETRAG (de)]',
    );
    expect(describeTemplateCode('label_empty:zh-TW.total', t)).toMatch(
      /^invoiceTemplates\.codes\.label_empty\[.+ \(zh-TW\)\]$/,
    );
  });

  it('names the text field and language of a text problem', () => {
    expect(describeTemplateCode('unknown_variable:de.intro', t)).toBe(
      'invoiceTemplates.codes.unknown_variable[invoiceTemplates.textFields.intro (de)]',
    );
  });

  it('names the column of a column too narrow, the custom column included', () => {
    expect(describeTemplateCode('column_too_narrow:net', t)).toBe(
      'invoiceTemplates.codes.column_too_narrow[invoiceTemplates.columns.net]',
    );
    expect(describeTemplateCode('column_too_narrow:custom', t)).toBe(
      'invoiceTemplates.codes.column_too_narrow[invoiceTemplates.columns.custom]',
    );
    expect(describeTemplateCode('column_too_narrow:custom4', t)).toBe(
      'invoiceTemplates.codes.column_too_narrow[invoiceTemplates.customColumn.numbered[4]]',
    );
  });

  it('names each custom column caption, its empty text and its cell text', () => {
    expect(describeTemplateCode('label_empty:de.custom', t)).toBe(
      'invoiceTemplates.codes.label_empty[invoiceTemplates.columns.custom (de)]',
    );
    expect(describeTemplateCode('label_empty:de.custom2', t)).toBe(
      'invoiceTemplates.codes.label_empty[invoiceTemplates.customColumn.numbered[2] (de)]',
    );
    expect(describeTemplateCode('custom_text_empty:custom', t)).toBe(
      'invoiceTemplates.codes.custom_text_empty[invoiceTemplates.columns.custom]',
    );
    expect(describeTemplateCode('custom_text_empty:custom5', t)).toBe(
      'invoiceTemplates.codes.custom_text_empty[invoiceTemplates.customColumn.numbered[5]]',
    );
    expect(describeTemplateCode('unknown_variable:custom.text', t)).toBe(
      'invoiceTemplates.codes.unknown_variable[invoiceTemplates.customColumn.text (invoiceTemplates.columns.custom)]',
    );
    expect(describeTemplateCode('unknown_variable:custom3.text', t)).toBe(
      'invoiceTemplates.codes.unknown_variable[invoiceTemplates.customColumn.text (invoiceTemplates.customColumn.numbered[3])]',
    );
  });

  it('keeps a code it has no wording for as the server wrote it', () => {
    expect(describeTemplateCode('unknown_rule_x', t)).toBe('unknown_rule_x');
  });
});

describe('templateBadges', () => {
  it('lists default, system and archived in order', () => {
    expect(templateBadges({ isDefault: true, isSystem: true, archivedAt: null })).toEqual([
      'default',
      'system',
    ]);
    expect(templateBadges({ isDefault: false, isSystem: false, archivedAt: '2026-01-01' })).toEqual(
      ['archived'],
    );
  });
});
