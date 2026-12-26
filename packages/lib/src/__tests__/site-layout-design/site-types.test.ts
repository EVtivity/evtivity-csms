// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { SITE_TYPES } from '../../site-layout.js';
import {
  DESIGNER_SITE_TYPES,
  DESIGN_SITE_TYPES,
  isDesignSiteType,
  isDesignerSiteType,
  isGeneratedSiteType,
} from '../../site-layout-design/site-types.js';

describe('designer site types', () => {
  it('lists Blank, the five generated types, then the templates', () => {
    expect([...DESIGNER_SITE_TYPES]).toEqual([
      'blank',
      ...SITE_TYPES,
      ...DESIGN_SITE_TYPES.filter((t) => t !== 'blank'),
    ]);
    expect(DESIGNER_SITE_TYPES).toHaveLength(14);
  });

  it('tells the kinds of type apart', () => {
    expect(isDesignerSiteType('campus')).toBe(true);
    expect(isDesignerSiteType('parking_lot')).toBe(true);
    expect(isDesignerSiteType('office')).toBe(false);
    expect(isDesignerSiteType(3)).toBe(false);
    expect(isDesignSiteType('blank')).toBe(true);
    expect(isDesignSiteType('depot')).toBe(false);
    expect(isGeneratedSiteType('depot')).toBe(true);
    expect(isGeneratedSiteType('blank')).toBe(false);
  });
});
