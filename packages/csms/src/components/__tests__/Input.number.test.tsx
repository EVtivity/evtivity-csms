// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { numberRefused, UNREADABLE_NUMBER } from '@/lib/typed-decimal';
import { FormField } from '../ui/form-field';
import { Input } from '../ui/input';

afterEach(cleanup);

/** What a browser does with a text it cannot read: the value is '' and `badInput` is set. */
function type(input: HTMLInputElement, value: string, bad = false): void {
  Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: bad } });
  if (bad || value === '') {
    // jsdom has no text beside the value: the property alone changes, and the event is sent.
    input.value = '';
    fireEvent(input, new Event('input', { bubbles: true }));
  } else fireEvent.input(input, { target: { value } });
}

function Harness({ onChange, row }: { onChange: (v: string) => void; row?: boolean }) {
  const [value, setValue] = useState('5');
  const input = (
    <Input
      id="limit"
      aria-label="limit"
      type="number"
      value={value}
      onChange={(e) => {
        setValue(e.target.value);
        onChange(e.target.value);
      }}
    />
  );
  return (
    <>
      {row === true ? (
        <FormField id="limit" label="Limit" error="caller error">
          {input}
        </FormField>
      ) : (
        input
      )}
      <button
        onClick={() => {
          setValue('');
        }}
      >
        reset
      </button>
    </>
  );
}

describe('Input type="number"', () => {
  it('reports a text the browser cannot read as unreadable, never as an empty field', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByLabelText<HTMLInputElement>('limit');
    fireEvent.focus(input);
    type(input, '7,5', true);
    expect(onChange.mock.calls).toEqual([[UNREADABLE_NUMBER]]);
    // Nothing is said while the person still types.
    expect(screen.queryByText('validation.invalidNumber')).toBeNull();
    fireEvent.blur(input);
    expect(screen.getByText('validation.invalidNumber')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('reports the field that is emptied after such a text, and a number after it', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByLabelText<HTMLInputElement>('limit');
    type(input, '-', true);
    type(input, '');
    type(input, '-', true);
    type(input, '8');
    expect(onChange.mock.calls.map(([v]) => v as string)).toEqual([
      UNREADABLE_NUMBER,
      '',
      UNREADABLE_NUMBER,
      '8',
    ]);
    expect(input.value).toBe('8');
    expect(screen.queryByText('validation.invalidNumber')).toBeNull();
  });

  it('reports a readable number and an empty field once', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByLabelText<HTMLInputElement>('limit');
    fireEvent.input(input, { target: { value: '12' } });
    fireEvent.change(input, { target: { value: '' } });
    expect(onChange.mock.calls).toEqual([['12'], ['']]);
  });

  it('says it in the field row in place of the error of the caller', () => {
    render(<Harness onChange={() => undefined} row />);
    const input = screen.getByLabelText<HTMLInputElement>('limit');
    expect(screen.getByText('caller error')).toBeTruthy();
    type(input, '5e', true);
    expect(screen.getByText('validation.invalidNumber')).toBeTruthy();
    expect(screen.queryByText('caller error')).toBeNull();
  });

  it('drops the text and the message when the form is reset', () => {
    render(<Harness onChange={() => undefined} />);
    const input = screen.getByLabelText<HTMLInputElement>('limit');
    type(input, '5e', true);
    const cleared = vi.fn();
    Object.defineProperty(input, 'value', { configurable: true, get: () => '', set: cleared });
    fireEvent.click(screen.getByText('reset'));
    expect(cleared).toHaveBeenCalledWith('');
    expect(screen.queryByText('validation.invalidNumber')).toBeNull();
  });
});

describe('Input type="number" and a refused save', () => {
  it('marks a text it cannot read while the cursor is still in the field', () => {
    render(<Harness onChange={() => undefined} />);
    const input = screen.getByLabelText<HTMLInputElement>('limit');
    fireEvent.focus(input);
    type(input, '', true);
    expect(screen.queryByText('validation.invalidNumber')).toBeNull();
    act(numberRefused);
    expect(screen.getByText('validation.invalidNumber')).toBeTruthy();
    // The refused save puts the focus into the field: the message stays.
    fireEvent.blur(input);
    fireEvent.focus(input);
    expect(screen.getByText('validation.invalidNumber')).toBeTruthy();
  });
});
