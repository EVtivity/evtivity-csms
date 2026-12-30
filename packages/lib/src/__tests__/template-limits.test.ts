// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { LOAD_MANAGEMENT_PROFILE_ID } from '@evtivity/load-rules/load-management-profiles';
import {
  TEMPLATE_NAME_MAX_LENGTH,
  TEMPLATE_PROFILE_ID_MAX,
  templateCopyName,
  templateNameFrom,
} from '../template-limits.js';

describe('templateCopyName', () => {
  it('adds the suffix to a name that has room for it', () => {
    expect(templateCopyName('Peak')).toBe('Peak (Copy)');
    const longest = 'x'.repeat(TEMPLATE_NAME_MAX_LENGTH - 7);
    expect(templateCopyName(longest)).toBe(`${longest} (Copy)`);
  });

  it('shortens a longer name so that the copy always fits', () => {
    for (const length of [194, 200, 255]) {
      const copy = templateCopyName('x'.repeat(length));
      expect(copy).toHaveLength(TEMPLATE_NAME_MAX_LENGTH);
      expect(copy.endsWith('x (Copy)')).toBe(true);
    }
  });

  it('never cuts a character in half', () => {
    const copy = templateCopyName(`${'x'.repeat(192)}\u{1F50C}${'y'.repeat(6)}`);
    expect(copy).toBe(`${'x'.repeat(192)} (Copy)`);
  });
});

it('fits a site name of 255 characters into the name of its free vend template', () => {
  const name = templateNameFrom('Free Vend - ', 's'.repeat(255), ' (OCPP 2.1)');
  expect(name).toHaveLength(TEMPLATE_NAME_MAX_LENGTH);
  expect(name.startsWith('Free Vend - sss')).toBe(true);
  expect(name.endsWith('s (OCPP 2.1)')).toBe(true);
});

it('ends the template profile IDs right below the ones of load management', () => {
  expect(TEMPLATE_PROFILE_ID_MAX).toBe(LOAD_MANAGEMENT_PROFILE_ID - 1);
});
