// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Checkbox } from '../ui/checkbox';

afterEach(cleanup);

it('fills a box of which only some are chosen, so its white line can be seen', () => {
  render(<Checkbox aria-label="All" indeterminate />);
  const box = screen.getByLabelText<HTMLInputElement>('All');
  expect(box.indeterminate).toBe(true);
  expect(box.className).toContain('indeterminate:bg-primary');
  expect(box.parentElement?.querySelector('.lucide-minus')).not.toBeNull();
});
