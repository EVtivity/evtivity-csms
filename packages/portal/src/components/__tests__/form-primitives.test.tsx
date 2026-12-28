// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { Label } from '../ui/label';
import { SettingToggleRow } from '../ui/setting-toggle-row';
import { TimezoneSelect } from '../ui/timezone-select';
import { DistanceUnitSelect } from '../ui/distance-unit-select';

afterEach(() => {
  cleanup();
});

describe('portal form primitives', () => {
  it('Label is a block label that names its field and takes extra classes', () => {
    render(
      <>
        <Label htmlFor="email" className="sr-only">
          Email
        </Label>
        <input id="email" />
      </>,
    );
    const label = screen.getByText('Email');
    expect(label.tagName).toBe('LABEL');
    expect(label.className).toContain('block');
    expect(label.className).toContain('sr-only');
    expect(screen.getByLabelText('Email').id).toBe('email');
  });

  it('SettingToggleRow names its switch, describes it and reports changes', () => {
    const onCheckedChange = vi.fn();
    render(
      <SettingToggleRow
        label="Autocharge"
        description="Starts charging when you plug in."
        checked={false}
        onCheckedChange={onCheckedChange}
      />,
    );
    const toggle = screen.getByRole('switch', { name: 'Autocharge' });
    const describedBy = toggle.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe(
      'Starts charging when you plug in.',
    );
    fireEvent.click(toggle);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it('SettingToggleRow takes a longer switch name through aria-label', () => {
    render(
      <SettingToggleRow
        label="Autocharge"
        aria-label="Autocharge for Model 3"
        checked
        onCheckedChange={() => {}}
      />,
    );
    expect(screen.getByRole('switch', { name: 'Autocharge for Model 3' })).toBeTruthy();
  });

  it('TimezoneSelect keeps a zone outside its list selectable', () => {
    const onChange = vi.fn();
    render(<TimezoneSelect id="tz" value="Antarctica/Troll" onChange={onChange} />);
    const select = screen.getByRole('combobox');
    expect((select as HTMLSelectElement).value).toBe('Antarctica/Troll');
    fireEvent.change(select, { target: { value: 'America/New_York' } });
    expect(onChange).toHaveBeenCalledWith('America/New_York');
  });

  it('DistanceUnitSelect offers miles and kilometers', () => {
    const onChange = vi.fn();
    render(<DistanceUnitSelect id="unit" value="miles" onChange={onChange} />);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'profile.distanceMiles',
      'profile.distanceKm',
    ]);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'km' } });
    expect(onChange).toHaveBeenCalledWith('km');
  });
});
