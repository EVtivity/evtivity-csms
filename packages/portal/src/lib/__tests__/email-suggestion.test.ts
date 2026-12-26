// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { suggestEmail } from '../email-suggestion';

describe('suggestEmail', () => {
  it.each([
    ['walt@gmial.con', 'walt@gmail.com'],
    ['walt@gmial.com', 'walt@gmail.com'],
    ['walt@gmail.con', 'walt@gmail.com'],
    ['walt@gmai.com', 'walt@gmail.com'],
    ['walt@gmaill.com', 'walt@gmail.com'],
    ['walt@hotmial.com', 'walt@hotmail.com'],
    ['Walt@T-Onlin.de', 'Walt@t-online.de'],
  ])('%s: %s', (typed, meant) => {
    expect(suggestEmail(typed)).toBe(meant);
  });

  it.each([
    'walt@gmail.com',
    'walt@gmx.de',
    'walt@gmx.ch',
    'walt@webb.de',
    'a@company.com',
    'a@',
    '',
    'a@gmail.',
  ])('says nothing about %s', (typed) => {
    expect(suggestEmail(typed)).toBeNull();
  });
});
