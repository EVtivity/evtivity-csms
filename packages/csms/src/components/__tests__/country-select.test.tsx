// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { value?: string }) =>
      opts?.value != null ? `${key}:${opts.value}` : key,
    i18n: { language: 'en' },
  }),
}));

import { CountrySelect } from '../ui/country-select';

afterEach(() => {
  cleanup();
});

describe('CountrySelect (M1)', () => {
  it.each(['Germany', 'Deutschland', 'de', 'DE'])('shows a stored %j as Germany', (value) => {
    render(<CountrySelect id="c" value={value} onChange={vi.fn()} />);
    expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe('DE');
    expect(screen.queryByText(/companyCountryUnknown/)).toBeNull();
  });

  it('sends the ISO code of the picked country', () => {
    const onChange = vi.fn();
    render(<CountrySelect id="c" value="" onChange={onChange} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'FR' } });
    expect(onChange).toHaveBeenCalledWith('FR');
  });

  it('names a stored text that is not a country', () => {
    render(<CountrySelect id="c" value="Atlantis" onChange={vi.fn()} />);
    expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe('');
    expect(screen.getByText('settings.companyCountryUnknown:Atlantis')).toBeTruthy();
  });
});
