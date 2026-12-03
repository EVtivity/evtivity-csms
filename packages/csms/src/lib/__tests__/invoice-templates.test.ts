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
  it('names the block of a hidden locked block', () => {
    expect(describeTemplateCode('locked_block_hidden:totals', t)).toBe(
      'invoiceTemplates.codes.locked_block_hidden[invoiceTemplates.blocks.totals]',
    );
  });

  it('names the column of a missing locked column', () => {
    expect(describeTemplateCode('locked_column_missing:net', t)).toBe(
      'invoiceTemplates.codes.locked_column_missing[invoiceTemplates.columns.net]',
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
