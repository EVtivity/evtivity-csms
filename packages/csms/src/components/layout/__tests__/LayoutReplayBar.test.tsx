// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { LayoutReplayBar } from '../LayoutReplayBar';

/** The page's clock: it goes on while a slow drawing holds the steps back. */
let clock = 0;
let step: () => void = () => undefined;

beforeEach(() => {
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(window, 'setInterval').mockImplementation(((run: () => void) => {
    step = run;
    return 1;
  }) as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

let minute = 0;
function Bar({ speed }: { speed: 5 | 15 | 60 }): React.JSX.Element {
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  minute = now;
  return (
    <LayoutReplayBar
      timezone="UTC"
      date="2026-12-01"
      onDateChange={vi.fn()}
      minute={now}
      onMinuteChange={setNow}
      lastMinute={1439}
      playing={playing}
      onPlayingChange={setPlaying}
      speed={speed}
      onSpeedChange={vi.fn()}
      isLoading={false}
      isError={false}
      onRetry={vi.fn()}
      onExit={vi.fn()}
    />
  );
}
const press = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const after = (ms: number) => {
  clock += ms;
  act(() => {
    step();
  });
};

it.each([
  ['fast', 10, 100],
  ['slow', 3, 1000 / 3],
])('replays 60 minutes a second when the drawing is %s', (_name, steps, ms) => {
  render(<Bar speed={60} />);
  press('sites.layoutView.replayPlay');
  for (let i = 0; i < steps; i++) after(ms);
  expect(minute).toBeCloseTo(60, 5);
});

it('makes no leap after a hidden tab or a pause', () => {
  render(<Bar speed={60} />);
  press('sites.layoutView.replayPlay');
  after(600_000);
  expect(minute).toBeCloseTo(60, 5);
  press('sites.layoutView.replayPause');
  clock += 600_000;
  press('sites.layoutView.replayPlay');
  after(100);
  expect(minute).toBeCloseTo(66, 5);
});

it('goes on from the time the slider was moved to', () => {
  render(<Bar speed={15} />);
  press('sites.layoutView.replayPlay');
  after(100);
  fireEvent.change(screen.getByTestId('site-layout-replay-slider'), { target: { value: '600' } });
  clock += 5000;
  press('sites.layoutView.replayPlay');
  after(1000);
  expect(minute).toBeCloseTo(615, 5);
});
