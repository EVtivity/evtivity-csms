// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { TaxRateInput } from '../ui/tax-rate-input';

function Harness({ onRate }: { onRate: (rate: string) => void }): React.JSX.Element {
  const [rate, setRate] = useState('');
  return (
    <TaxRateInput
      id="tax"
      value={rate}
      onChange={(value) => {
        setRate(value);
        onRate(value);
      }}
    />
  );
}

afterEach(cleanup);

describe('TaxRateInput', () => {
  it('asks whether 0.19 was meant as 19 %, and takes the answer', () => {
    const onRate = vi.fn();
    render(<Harness onRate={onRate} />);
    const input = screen.getByRole<HTMLInputElement>('textbox');
    fireEvent.change(input, { target: { value: '0.19' } });
    expect(onRate).toHaveBeenLastCalledWith('0.0019');
    fireEvent.click(screen.getByRole('button', { name: 'pricing.taxRateMeant' }));
    expect(onRate).toHaveBeenLastCalledWith('0.19');
    expect(input.value).toBe('19');
    expect(screen.queryByTestId('tax-small')).toBeNull();
  });

  it('asks nothing for a usual rate, no tax or 0', () => {
    render(<Harness onRate={() => {}} />);
    const input = screen.getByRole('textbox');
    for (const value of ['19', '7.5', '1', '0', '']) {
      fireEvent.change(input, { target: { value } });
      expect(screen.queryByTestId('tax-small'), value).toBeNull();
    }
  });
});
