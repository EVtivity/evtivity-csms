// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('../auth', () => ({
  useAuth: (select: (s: unknown) => unknown) => select({ user: { timezone: 'America/New_York' } }),
}));

import { SiteTimeZone } from '../site-timezone';
import { formatDateTime, formatRelativeTime, useUserTimezone } from '../timezone';
import { setViewerTimezone } from '../viewer-timezone';

afterEach(() => {
  cleanup();
  setViewerTimezone(null);
  vi.useRealTimers();
});

const START = '2026-12-24T05:15:30Z';

describe('one zone per page', () => {
  function Zone(): React.JSX.Element {
    return <span>{useUserTimezone()}</span>;
  }

  it('is the zone of the site on its pages, the zone of the user elsewhere', () => {
    render(
      <>
        <Zone />
        <SiteTimeZone timezone="Europe/Berlin">
          <Zone />
        </SiteTimeZone>
        <SiteTimeZone timezone={null}>
          <Zone />
        </SiteTimeZone>
      </>,
    );
    expect(screen.getAllByText(/\//).map((el) => el.textContent)).toEqual([
      'America/New_York',
      'Europe/Berlin',
      'America/New_York',
    ]);
  });
});

describe('the zone beside a time', () => {
  it('is named where the clock of the zone differs from the clock of the user', () => {
    setViewerTimezone('America/New_York');
    expect(formatDateTime(START, 'Europe/Berlin')).toBe('Dec 24, 2026, 6:15:30 AM GMT+1');
    expect(formatDateTime(START, 'America/New_York')).toBe('Dec 24, 2026, 12:15:30 AM');
    // Another name with the same clock says nothing new.
    expect(formatDateTime(START, 'America/Toronto')).toBe('Dec 24, 2026, 12:15:30 AM');
    // An axis or a chart tooltip with its own format stays short.
    expect(formatDateTime(START, 'Europe/Berlin', { timeStyle: 'short' })).toBe('6:15 AM');
  });

  it('follows daylight saving: Phoenix and Denver agree in winter only', () => {
    setViewerTimezone('America/Phoenix');
    expect(formatDateTime('2026-01-10T12:00:00Z', 'America/Denver')).not.toMatch(/M[SD]T/);
    expect(formatDateTime('2026-07-10T12:00:00Z', 'America/Denver')).toMatch(/MDT$/);
  });

  it('stays out while the user is not known, and names an older relative time', () => {
    expect(formatDateTime(START, 'Europe/Berlin')).toBe('Dec 24, 2026, 6:15:30 AM');
    setViewerTimezone('America/New_York');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T00:00:00Z'));
    expect(formatRelativeTime(START, 'Europe/Berlin')).toMatch(/GMT\+1$/);
    expect(formatRelativeTime('2026-12-25T23:59:30Z', 'Europe/Berlin')).not.toMatch(/GMT/);
  });
});
