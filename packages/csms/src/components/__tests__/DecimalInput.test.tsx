// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { cleanup, render, fireEvent } from '@testing-library/react';

let language = 'en';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { example?: string }) =>
      opts?.example == null ? key : `${key} ${opts.example}`,
    i18n: { language },
  }),
}));

import { UNREADABLE_NUMBER } from '@/lib/typed-decimal';
import { DecimalInput, type DecimalInputProps } from '../ui/decimal-input';
import { FormField } from '../ui/form-field';

function Harness({
  initial,
  onChange,
  ...props
}: {
  initial: string;
  onChange: (value: string) => void;
} & Partial<
  Pick<DecimalInputProps, 'allowNegative' | 'decimalScale' | 'grouping'>
>): React.JSX.Element {
  const [value, setValue] = useState(initial);
  return (
    <DecimalInput
      aria-label="amount"
      value={value}
      {...props}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
    />
  );
}

function getInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector('input');
  if (input == null) throw new Error('input not rendered');
  return input;
}

describe('DecimalInput', () => {
  beforeEach(() => {
    language = 'en';
  });
  afterEach(cleanup);

  it('displays a canonical value with the separator of the UI language', () => {
    language = 'de';
    const { container } = render(<Harness initial="0.4900" onChange={() => {}} />);
    expect(getInput(container).value).toBe('0,4900');
  });

  it('keeps "." for English', () => {
    const { container } = render(<Harness initial="0.49" onChange={() => {}} />);
    expect(getInput(container).value).toBe('0.49');
  });

  it('reports a comma entry as a canonical value in German', () => {
    language = 'de';
    const onChange = vi.fn();
    const { container } = render(<Harness initial="" onChange={onChange} />);
    fireEvent.change(getInput(container), { target: { value: '0,49' } });
    expect(onChange).toHaveBeenLastCalledWith('0.49');
    expect(getInput(container).value).toBe('0,49');
  });

  it('takes the other separator when it can only be the decimal one, and keeps it as typed', () => {
    language = 'de';
    const onChange = vi.fn();
    const { container } = render(<Harness initial="" onChange={onChange} />);
    fireEvent.change(getInput(container), { target: { value: '0.49' } });
    expect(onChange).toHaveBeenLastCalledWith('0.49');
    expect(getInput(container).value).toBe('0.49');
  });

  it.each([
    ['en', '1,234.50'],
    ['de', '1.234,50'],
    ['de', '1 234,50'],
  ])('takes a pasted amount with thousands separators (%s, %s)', (lang, text) => {
    language = lang;
    const onChange = vi.fn();
    const { container } = render(<Harness initial="" onChange={onChange} decimalScale={2} />);
    fireEvent.change(getInput(container), { target: { value: text } });
    expect(onChange).toHaveBeenLastCalledWith('1234.50');
    expect(getInput(container).value).toBe(text);
  });

  it('types an amount with thousands separators key by key', () => {
    const onChange = vi.fn();
    const { container } = render(<Harness initial="" onChange={onChange} decimalScale={2} />);
    const input = getInput(container);
    for (const char of '1,234.50') {
      fireEvent.change(input, { target: { value: input.value + char } });
    }
    expect(input.value).toBe('1,234.50');
    expect(onChange).toHaveBeenLastCalledWith('1234.50');
  });

  it('reports an empty string when cleared', () => {
    const onChange = vi.fn();
    const { container } = render(<Harness initial="1.5" onChange={onChange} />);
    fireEvent.change(getInput(container), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  it.each([
    ['1a2', 'validation.numberUnclear 1,234.50'],
    ['1,23.45', 'validation.numberUnclear 1,234.50'],
    ['-5', 'validation.numberNegative'],
    ['1.2345', 'validation.numberDecimals'],
  ])('refuses %s with a message and keeps the text', (text, message) => {
    const onChange = vi.fn();
    const { container, queryByText } = render(
      <Harness initial="" onChange={onChange} decimalScale={2} />,
    );
    const input = getInput(container);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: text } });
    expect(onChange).toHaveBeenLastCalledWith(UNREADABLE_NUMBER);
    expect(queryByText(message)).toBeNull();
    fireEvent.blur(input);
    expect(input.value).toBe(text);
    expect(queryByText(message)).not.toBeNull();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it.each([
    ['en', '48.137154'],
    ['de', '48,137154'],
  ])('gives a coordinate as the example of a number without groups: %s', (lang, example) => {
    language = lang;
    const { container, queryByText } = render(
      <Harness initial="" onChange={() => undefined} grouping={false} />,
    );
    const input = getInput(container);
    fireEvent.change(input, { target: { value: '48 N' } });
    fireEvent.blur(input);
    expect(queryByText(`validation.numberUnclear ${example}`)).not.toBeNull();
  });

  it('shows its message in place of the error of its FormField', () => {
    function Row(): React.JSX.Element {
      const [value, setValue] = useState('');
      return (
        <FormField id="amount" label="Amount" error="too small">
          <DecimalInput id="amount" value={value} onChange={setValue} decimalScale={2} />
        </FormField>
      );
    }
    const row = render(<Row />);
    const input = getInput(row.container);
    fireEvent.change(input, { target: { value: '-5' } });
    expect(row.queryByText('too small')).toBeNull();
    expect(row.queryAllByText('validation.numberNegative')).toHaveLength(1);
    expect(input.getAttribute('aria-describedby')).toBe('amount-error');
    fireEvent.change(input, { target: { value: '5' } });
    expect(row.queryByText('too small')).not.toBeNull();
  });

  it('keeps a minus sign when negatives are allowed', () => {
    const onChange = vi.fn();
    const { container } = render(<Harness initial="" onChange={onChange} allowNegative />);
    fireEvent.change(getInput(container), { target: { value: '-12.5' } });
    expect(onChange).toHaveBeenLastCalledWith('-12.5');
  });

  it('does not report prop-driven values as changes', () => {
    const onChange = vi.fn();
    render(<Harness initial="0.25" onChange={onChange} />);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('localizes the placeholder', () => {
    language = 'de';
    const { container } = render(
      <DecimalInput aria-label="amount" value="" onChange={() => {}} placeholder="0.25" />,
    );
    expect(getInput(container).placeholder).toBe('0,25');
  });

  it('only localizes numbers inside a descriptive placeholder', () => {
    language = 'de';
    const { container } = render(
      <DecimalInput aria-label="lat" value="" onChange={() => {}} placeholder="e.g. -74.0060" />,
    );
    expect(getInput(container).placeholder).toBe('e.g. -74,0060');
  });

  it('uses a decimal keyboard on mobile', () => {
    const { container } = render(<Harness initial="" onChange={() => {}} />);
    expect(getInput(container).inputMode).toBe('decimal');
    expect(getInput(container).type).toBe('text');
  });
});
