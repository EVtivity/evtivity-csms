// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

import {
  TariffLoadPriorityField,
  tariffLoadPriorityError,
  tariffLoadPriorityInput,
} from '../TariffLoadPriorityField';

afterEach(() => {
  cleanup();
});

describe('tariffLoadPriorityError', () => {
  it('accepts whole numbers from 1 to 10', () => {
    for (const value of ['1', '5', '10']) expect(tariffLoadPriorityError(value)).toBeNull();
  });

  it('refuses empty, out of range and fractional values', () => {
    for (const value of ['', ' ', '0', '11', '2.5', '-1', 'abc']) {
      expect(tariffLoadPriorityError(value), value).toBe('pricing.loadPriorityRange');
    }
  });
});

describe('tariffLoadPriorityInput', () => {
  it('starts at the stored priority, else the default 5', () => {
    expect(tariffLoadPriorityInput(8)).toBe('8');
    expect(tariffLoadPriorityInput(null)).toBe('5');
    expect(tariffLoadPriorityInput(undefined)).toBe('5');
  });
});

describe('TariffLoadPriorityField', () => {
  it('labels the field, describes it and reports edits', () => {
    const onChange = vi.fn();
    render(
      <TariffLoadPriorityField value="5" onChange={onChange} idPrefix="t" showError={false} />,
    );
    const input = screen.getByLabelText('pricing.loadPriority');
    expect(input.getAttribute('aria-describedby')).toBe('t-load-priority-hint');
    expect(screen.getByText('pricing.loadPriorityHint')).toBeDefined();
    fireEvent.change(input, { target: { value: '8' } });
    expect(onChange).toHaveBeenCalledWith('8');
  });

  it('shows the range error only after a submit', () => {
    const { rerender } = render(
      <TariffLoadPriorityField value="11" onChange={vi.fn()} idPrefix="t" showError={false} />,
    );
    expect(screen.queryByText('pricing.loadPriorityRange')).toBeNull();
    rerender(<TariffLoadPriorityField value="11" onChange={vi.fn()} idPrefix="t" showError />);
    expect(screen.getByText('pricing.loadPriorityRange')).toBeDefined();
    expect(screen.getByLabelText('pricing.loadPriority').getAttribute('aria-invalid')).toBe('true');
  });
});
