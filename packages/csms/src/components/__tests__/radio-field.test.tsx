// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RadioField } from '../ui/radio-field';

describe('RadioField', () => {
  afterEach(cleanup);

  it('names the radio by its label, picks it on a label click and names the help', () => {
    const onChange = vi.fn();
    render(
      <RadioField
        id="mode-now"
        name="mode"
        label="Now"
        help="Starts at once"
        checked={false}
        onChange={onChange}
      />,
    );
    const radio = screen.getByLabelText('Now');
    expect(radio.getAttribute('type')).toBe('radio');
    expect(radio.getAttribute('aria-describedby')).toBe('mode-now-help');
    expect(screen.getByText('Starts at once').id).toBe('mode-now-help');
    fireEvent.click(screen.getByText('Now'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('takes layout classes on the row and text classes on the label', () => {
    const { container } = render(
      <RadioField
        id="a"
        name="g"
        label="A"
        rowClassName="items-start"
        labelClassName="font-normal"
        readOnly
      />,
    );
    expect(container.firstElementChild?.className).toContain('items-start');
    expect(screen.getByText('A').className).toContain('font-normal');
  });
});
