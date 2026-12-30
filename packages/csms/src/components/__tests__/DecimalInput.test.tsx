// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { act, cleanup, render, fireEvent, waitFor } from '@testing-library/react';

let language = 'en';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { example?: string }) =>
      opts?.example == null ? key : `${key} ${opts.example}`,
    i18n: { language },
  }),
}));

import { numberRefused, UNREADABLE_NUMBER } from '@/lib/typed-decimal';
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

  it('is described by the message it shows itself, and by nothing once the text is right', () => {
    const { container } = render(<Harness initial="" onChange={() => {}} />);
    const input = getInput(container);
    fireEvent.change(input, { target: { value: '-5' } });
    fireEvent.blur(input);
    const id = input.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(id)?.textContent).toBe('validation.numberNegative');
    fireEvent.change(input, { target: { value: '5' } });
    expect(input.hasAttribute('aria-describedby')).toBe(false);
  });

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

  it('says what is wrong when a save was refused while the cursor is still in the field', () => {
    const { container, queryByText } = render(<Harness initial="" onChange={() => undefined} />);
    const input = getInput(container);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '-7' } });
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    act(numberRefused);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(queryByText('validation.numberNegative')).not.toBeNull();
  });

  // L8
  it('leaves the number fields of another form alone when a save is refused', async () => {
    const { container, queryByText } = render(
      <>
        <form>
          <Harness initial="" onChange={() => undefined} />
        </form>
        <form>
          <Harness initial="" onChange={() => undefined} decimalScale={2} />
          <button type="submit">Create</button>
        </form>
        <button type="button">Save the page</button>
      </>,
    );
    const [other, own] = [...container.querySelectorAll('input')];
    const [create, page] = [...container.querySelectorAll('button')];
    if (other == null || own == null || create == null || page == null) throw new Error('missing');
    fireEvent.change(other, { target: { value: '-7' } });
    fireEvent.blur(other);
    fireEvent.change(own, { target: { value: '7.405' } });
    act(() => {
      create.focus();
    });
    act(numberRefused);
    await waitFor(() => {
      expect(document.activeElement).toBe(own);
    });
    expect(queryByText('validation.numberDecimals')).not.toBeNull();
    // A save outside of every form puts the focus into none of them.
    act(() => {
      page.focus();
    });
    act(numberRefused);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(page);
  });

  it('judges a text again only when the person has left the field', () => {
    const { container, queryByText } = render(<Harness initial="" onChange={() => undefined} />);
    const input = getInput(container);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '-7' } });
    act(numberRefused);
    expect(queryByText('validation.numberNegative')).not.toBeNull();
    fireEvent.change(input, { target: { value: '-' } });
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    fireEvent.blur(input);
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('still says it when the refused save puts the focus back into the field', async () => {
    const { container, queryByText } = render(
      <form>
        <Harness initial="" onChange={() => undefined} />
        <Harness initial="" onChange={() => undefined} decimalScale={2} />
        <button type="submit">Create</button>
      </form>,
    );
    const [first, second] = [...container.querySelectorAll('input')];
    const button = container.querySelector('button');
    if (first == null || second == null || button == null) throw new Error('not rendered');
    act(() => {
      second.focus();
    });
    fireEvent.change(second, { target: { value: '7.405' } });
    act(() => {
      first.focus();
    });
    fireEvent.change(first, { target: { value: '-7' } });
    act(() => {
      button.focus();
    });
    act(numberRefused);
    await waitFor(() => {
      expect(document.activeElement).toBe(first);
    });
    expect(first.getAttribute('aria-invalid')).toBe('true');
    expect(queryByText('validation.numberNegative')).not.toBeNull();
    expect(queryByText('validation.numberDecimals')).not.toBeNull();
    // The message goes as soon as the text is right.
    fireEvent.change(first, { target: { value: '7' } });
    expect(queryByText('validation.numberNegative')).toBeNull();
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
