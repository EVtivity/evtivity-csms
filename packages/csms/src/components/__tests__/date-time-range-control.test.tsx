// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The shared date-time window: a start and an end DateTimeInput with the
// end-after-start error.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'America/New_York' }));

import { DateTimeRangeControl } from '../ui/date-time-range-control';

afterEach(cleanup);

function Harness(props: {
  from?: string;
  to?: string;
  errors?: { to?: string };
  startHidden?: boolean;
  layout?: 'grid' | 'fields';
}): React.JSX.Element {
  const [from, setFrom] = useState(props.from ?? '');
  const [to, setTo] = useState(props.to ?? '');
  return (
    <div data-testid="host">
      <DateTimeRangeControl
        id="win"
        from={from}
        to={to}
        onFromChange={setFrom}
        onToChange={setTo}
        labels={{ from: 'Starts', to: 'Ends' }}
        errors={props.errors}
        startHidden={props.startHidden}
        layout={props.layout}
      />
    </div>
  );
}

describe('DateTimeRangeControl', () => {
  it('names both fields by their labels with ids from the id prop', () => {
    render(<Harness />);
    expect(screen.getByLabelText('Starts').id).toBe('win-from');
    expect(screen.getByLabelText('Ends').id).toBe('win-to');
    expect(screen.getByLabelText('Starts common.hour')).toBeTruthy();
  });

  it('shows the order error under the end while the end is not after the start', () => {
    render(<Harness from="2026-11-02T10:00" to="2026-11-02T11:00" />);
    expect(screen.queryByText('validation.endAfterStart')).toBeNull();
    fireEvent.change(screen.getByLabelText('Ends'), { target: { value: '2026-11-01' } });
    const error = screen.getByText('validation.endAfterStart');
    const end = screen.getByLabelText('Ends');
    expect(end.getAttribute('aria-invalid')).toBe('true');
    expect(end.getAttribute('aria-describedby')).toBe(error.id);
  });

  it('shows no order error while one end is empty', () => {
    render(<Harness from="2026-11-02T10:00" />);
    expect(screen.queryByText('validation.endAfterStart')).toBeNull();
  });

  it("lets the screen's own end error win over the order error", () => {
    render(<Harness from="2026-11-02T10:00" to="2026-11-01T10:00" errors={{ to: 'Too short' }} />);
    expect(screen.getByText('Too short')).toBeTruthy();
    expect(screen.queryByText('validation.endAfterStart')).toBeNull();
  });

  it('renders only the end without an order error when the start is hidden', () => {
    render(<Harness from="2026-11-02T10:00" to="2026-11-01T10:00" startHidden />);
    expect(screen.queryByLabelText('Starts')).toBeNull();
    expect(screen.getByLabelText('Ends')).toBeTruthy();
    expect(screen.queryByText('validation.endAfterStart')).toBeNull();
  });

  it('wraps the cells in a two-column grid, or none in the fields layout', () => {
    render(<Harness />);
    const grid = screen.getByTestId('host').firstElementChild as HTMLElement;
    expect(grid.className).toContain('md:grid-cols-2');
    expect(grid.className).toContain('items-start');
    cleanup();
    render(<Harness layout="fields" />);
    expect(screen.getByTestId('host').children).toHaveLength(2);
  });
});
