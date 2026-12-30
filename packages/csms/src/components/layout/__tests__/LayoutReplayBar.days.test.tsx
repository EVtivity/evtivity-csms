// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
const dateInput = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/date-input', () => ({
  DateInput: (props: { min?: string }) => {
    dateInput(props.min);
    return null;
  },
}));

import { LayoutReplayBar } from '../LayoutReplayBar';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each([
  // Berlin, 23:30 in winter: 90 x 24 hours earlier is 00:30 of the next day in summer time.
  ['2026-12-01T22:30:00Z', '2026-09-02'],
  // Berlin, 00:30 in summer: 90 x 24 hours earlier is 23:30 of the day before in winter time.
  ['2026-05-31T22:30:00Z', '2026-03-03'],
])('offers the last 90 calendar days across a clock change (%s)', (now, first) => {
  vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] });
  render(
    <LayoutReplayBar
      timezone="Europe/Berlin"
      date="2026-06-01"
      onDateChange={vi.fn()}
      minute={0}
      onMinuteChange={vi.fn()}
      lastMinute={1439}
      playing={false}
      onPlayingChange={vi.fn()}
      speed={5}
      onSpeedChange={vi.fn()}
      isLoading={false}
      isError={false}
      onRetry={vi.fn()}
      onExit={vi.fn()}
    />,
  );
  expect(dateInput).toHaveBeenLastCalledWith(first);
});
