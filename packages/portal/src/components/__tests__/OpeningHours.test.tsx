// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, values?: { time?: string }) =>
      values?.time != null ? `${key} ${values.time}` : key,
  }),
}));

import { OpeningHours } from '../OpeningHours';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('OpeningHours', () => {
  it('shows the time at the site beside the hours before a start', () => {
    vi.useFakeTimers({ now: new Date('2026-12-24T02:01:00Z') });
    render(<OpeningHours hours="7 AM to 9 PM" timezone="America/New_York" beforeStart />);
    expect(screen.getByText('7 AM to 9 PM')).toBeTruthy();
    expect(screen.getByTestId('charger-hours-now').textContent).toMatch(
      /^charger\.timeAtSite 9:01\sPM$/,
    );
  });

  it('shows no hint at a site that never closes, and nothing without hours', () => {
    const { rerender, container } = render(
      <OpeningHours hours="24/7" timezone="UTC" beforeStart />,
    );
    expect(screen.queryByTestId('charger-hours-now')).toBeNull();
    rerender(<OpeningHours hours={null} timezone="UTC" beforeStart />);
    expect(container.textContent).toBe('');
  });
});
