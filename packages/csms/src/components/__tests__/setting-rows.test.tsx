// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The shared yes or no rows: the settings switch row (turning off asks first)
// and the checkbox field of a form with its help sentence.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { CheckboxField } from '@/components/ui/checkbox-field';

afterEach(cleanup);

describe('SettingToggleRow', () => {
  it('names the switch by its label and describes it by the help sentence', () => {
    render(
      <SettingToggleRow
        id="auto"
        label="Autocharge"
        description="Lets cars start by their id."
        checked
        onCheckedChange={() => undefined}
      />,
    );
    const toggle = screen.getByRole('switch', { name: 'Autocharge' });
    expect(toggle.id).toBe('auto');
    const described = toggle.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe('Lets cars start by their id.');
    expect(screen.getByText('Autocharge').tagName).toBe('LABEL');
  });

  it('asks before turning a setting off, and switches a plain toggle at once', () => {
    const onSetting = vi.fn();
    const onPlain = vi.fn();
    render(
      <>
        <SettingToggleRow label="Setting" checked onCheckedChange={onSetting} />
        <SettingToggleRow label="Plain" confirm={false} checked onCheckedChange={onPlain} />
      </>,
    );
    fireEvent.click(screen.getByRole('switch', { name: 'Setting' }));
    expect(onSetting).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Plain' }));
    expect(onPlain).toHaveBeenCalledWith(false);
  });
});

describe('CheckboxField', () => {
  it('labels the checkbox and describes it by the help sentence', () => {
    const onChange = vi.fn();
    render(
      <CheckboxField
        id="sim"
        label="Simulator"
        help="Check this for a simulator station."
        onChange={onChange}
      />,
    );
    const box = screen.getByLabelText('Simulator');
    expect(box.getAttribute('aria-describedby')).toBe('sim-help');
    expect(document.getElementById('sim-help')?.textContent).toBe(
      'Check this for a simulator station.',
    );
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalled();
  });

  it('has no description without a help sentence', () => {
    render(<CheckboxField id="a" label="Active" onChange={() => undefined} />);
    expect(screen.getByLabelText('Active').getAttribute('aria-describedby')).toBeNull();
  });
});
