// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { countBySection, sectionOfCode } from '../editor-sections';

describe('sectionOfCode', () => {
  it('files each save problem and warning under the section that fixes it', () => {
    expect(sectionOfCode('rules_missing:sellerVatId')).toBe('rules');
    expect(sectionOfCode('rules_warning:currency')).toBe('rules');
    expect(sectionOfCode('numbering_empty:invoicePattern')).toBe('numbering');
    expect(sectionOfCode('numbering_patterns_overlap')).toBe('numbering');
    expect(sectionOfCode('accent_low_contrast')).toBe('style');
    expect(sectionOfCode('seller_details_need_letterhead')).toBe('style');
    expect(sectionOfCode('seller_details_on_letterhead')).toBe('style');
    expect(sectionOfCode('column_too_narrow:net')).toBe('columns');
    expect(sectionOfCode('custom_text_empty:custom')).toBe('columns');
    expect(sectionOfCode('custom_text_empty:custom3')).toBe('columns');
    expect(sectionOfCode('unknown_variable:custom.text')).toBe('columns');
    expect(sectionOfCode('unknown_variable:custom5.text')).toBe('columns');
    expect(sectionOfCode('label_empty:de.custom')).toBe('columns');
    expect(sectionOfCode('label_empty:de.custom2')).toBe('columns');
    expect(sectionOfCode('unknown_variable:custom6.text')).toBeNull();
    expect(sectionOfCode('label_empty:de.custom6')).toBe('texts');
    expect(sectionOfCode('label_empty:de.title')).toBe('texts');
    expect(sectionOfCode('zero_rate_note_empty:en,de')).toBe('texts');
    expect(sectionOfCode('unknown_variable:en.intro')).toBe('texts');
    expect(sectionOfCode('raw_variable:de.footer')).toBe('texts');
    expect(sectionOfCode('letterhead_margin_invalid:letterheadTopMm')).toBe('style');
    expect(sectionOfCode('text_too_long:description.separator')).toBe('descriptionParts');
    expect(sectionOfCode('text_too_long:custom3.text')).toBe('columns');
    expect(sectionOfCode('text_too_long:de.custom3')).toBe('columns');
    expect(sectionOfCode('text_too_long:de.columns.net')).toBe('texts');
    expect(sectionOfCode('text_too_long:de.zeroRateNote')).toBe('texts');
    expect(sectionOfCode('text_too_long:de.intro')).toBe('texts');
    expect(sectionOfCode('document_too_large')).toBeNull();
  });

  it('counts the codes per section', () => {
    expect(
      countBySection(['label_empty:en.title', 'label_empty:en.total', 'column_too_narrow:net']),
    ).toEqual({ texts: 2, columns: 1 });
  });
});
