// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Combobox } from '../ui/combobox';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
Element.prototype.scrollIntoView = vi.fn();

afterEach(cleanup);

function Make(): React.JSX.Element {
  const [value, setValue] = useState('');
  return (
    <>
      <Combobox aria-label="Make" value={value} onChange={setValue} options={['Audi', 'BMW']} />
      <button type="button">Next</button>
    </>
  );
}

describe('the suggestion Combobox', () => {
  it('reports a value once it is final: left, picked or sent, and only when it changed', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    function Field(): React.JSX.Element {
      const [value, setValue] = useState('Audi');
      return (
        <Combobox
          aria-label="Make"
          value={value}
          onChange={setValue}
          onCommit={onCommit}
          options={['Audi', 'BMW']}
        />
      );
    }
    render(<Field />);
    const input = screen.getByRole('combobox', { name: 'Make' });
    await user.click(input);
    await user.tab();
    expect(onCommit).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, 'BM');
    expect(onCommit).not.toHaveBeenCalled();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onCommit.mock.calls).toEqual([['BMW']]);
    await user.type(input, ' i');
    await user.tab();
    expect(onCommit.mock.calls).toEqual([['BMW'], ['BMW i']]);
  });

  it('follows the combobox pattern and keeps the focus after a pick', async () => {
    const user = userEvent.setup();
    render(<Make />);
    const input = screen.getByRole<HTMLInputElement>('combobox', { name: 'Make' });
    await user.click(input);
    await user.keyboard('{ArrowDown}');
    expect(input.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(input.getAttribute('aria-activedescendant')).toBe(
      screen.getByRole('option', { name: 'Audi' }).id,
    );
    await user.keyboard('{Enter}');
    expect(input.value).toBe('Audi');
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the list at once when the focus leaves', async () => {
    const user = userEvent.setup();
    render(<Make />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox')).toBeTruthy();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens and closes with its arrow button, the focus in the field', async () => {
    const user = userEvent.setup();
    render(<Make />);
    const toggle = screen.getByRole('button', { name: 'common.toggleSuggestions' });
    await user.click(toggle);
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    await user.click(toggle);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('is not expanded without a matching suggestion', async () => {
    const user = userEvent.setup();
    render(<Make />);
    const input = screen.getByRole('combobox');
    await user.type(input, 'zzz');
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });
});
