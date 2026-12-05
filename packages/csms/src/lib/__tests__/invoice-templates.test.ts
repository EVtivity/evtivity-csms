// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { describeTemplateCode, templateBadges, templateProblems } from '../invoice-templates';

const t = ((key: string, opts?: { subject?: string }) => {
  if (key === 'invoiceTemplates.codes.unknown_rule_x') return key;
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

describe('describeTemplateCode', () => {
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
  });

  it('names the custom column caption and its cell text', () => {
    expect(describeTemplateCode('label_empty:de.custom', t)).toBe(
      'invoiceTemplates.codes.label_empty[invoiceTemplates.columns.custom (de)]',
    );
    expect(describeTemplateCode('unknown_variable:custom.text', t)).toBe(
      'invoiceTemplates.codes.unknown_variable[invoiceTemplates.customColumn.text]',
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
