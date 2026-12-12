// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { DescriptionItem, DescriptionList } from '../ui/description-list';

afterEach(() => {
  cleanup();
});

describe('DescriptionList', () => {
  it('renders one row per item with the label left and the value right', () => {
    render(
      <DescriptionList data-testid="list">
        <DescriptionItem label="Started" valueTestId="value">
          Today
        </DescriptionItem>
      </DescriptionList>,
    );
    expect(screen.getByTestId('list').tagName).toBe('DL');
    const label = screen.getByText('Started');
    expect(label.tagName).toBe('DT');
    expect(label.parentElement?.className.split(' ')).toContain('justify-between');
    const value = screen.getByTestId('value');
    expect(value.tagName).toBe('DD');
    expect(value.className.split(' ')).toEqual(
      expect.arrayContaining(['text-right', 'font-medium']),
    );
    expect(value.textContent).toBe('Today');
  });

  it('takes spacing and value classes from the caller', () => {
    render(
      <DescriptionList className="space-y-1 text-xs" data-testid="list">
        <DescriptionItem label="VIN" valueClassName="font-mono" valueTestId="value">
          1HGCM
        </DescriptionItem>
      </DescriptionList>,
    );
    expect(screen.getByTestId('list').className.split(' ')).toContain('space-y-1');
    expect(screen.getByTestId('value').className.split(' ')).toContain('font-mono');
  });
});
