// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The portal date-time window: start and end with the end-after-start error
// and the end filled with start + 1 hour while it is empty.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { DateTimeRangeControl } from '../ui/date-time-range-control';

afterEach(cleanup);

function Harness(props: { from?: string; to?: string }): React.JSX.Element {
  const [from, setFrom] = useState(props.from ?? '');
  const [to, setTo] = useState(props.to ?? '');
  return (
    <>
      <DateTimeRangeControl
        id="win"
        layout="fields"
        timeZone="America/Chicago"
        from={from}
        to={to}
        onFromChange={setFrom}
        onToChange={setTo}
        labels={{ from: 'Starts', to: 'Ends' }}
      />
      <output data-testid="to">{to}</output>
    </>
  );
}

describe('portal DateTimeRangeControl', () => {
  it('fills the empty end with start + 1 hour', () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('Starts'), { target: { value: '2026-11-02' } });
    expect(screen.getByTestId('to').textContent).toBe('2026-11-02T01:00');
  });

  it('keeps an end the driver already set', () => {
    render(<Harness to="2026-11-05T08:00" />);
    fireEvent.change(screen.getByLabelText('Starts'), { target: { value: '2026-11-02' } });
    expect(screen.getByTestId('to').textContent).toBe('2026-11-05T08:00');
  });

  it('shows the order error under the end', () => {
    render(<Harness from="2026-11-02T10:00" to="2026-11-02T10:00" />);
    const error = screen.getByText('validation.endAfterStart');
    expect(screen.getByLabelText('Ends').getAttribute('aria-describedby')).toBe(error.id);
    expect(screen.getByLabelText('Starts').id).toBe('win-from');
  });
});
