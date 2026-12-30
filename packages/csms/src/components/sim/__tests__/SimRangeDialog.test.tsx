// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({ apiMock: { get: vi.fn() } }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
}));

import { SimRangeDialog } from '../SimRangeDialog';

const DAY = 86_400_000;
const date = (daysAgo: number): string =>
  new Date(Date.now() - daysAgo * DAY).toISOString().slice(0, 10);

/** Opens the window with these dates. */
function open(from: string, to: string, windowDays = 20): ReturnType<typeof vi.fn> {
  apiMock.get.mockResolvedValue({ days: [] });
  const onFetch = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SimRangeDialog
        open
        onOpenChange={vi.fn()}
        source={{ kind: 'sim', simId: 'sim_1' }}
        timezone="UTC"
        windowDays={windowDays}
        initialFrom={from}
        initialTo={to}
        isPending={false}
        errorText={null}
        onFetch={onFetch}
      />
    </QueryClientProvider>,
  );
  return onFetch;
}

/** Presses Fetch with these dates and says which of the two fields are marked. */
function marked(from: string, to: string): [boolean, boolean] {
  const onFetch = open(from, to);
  const form = document.querySelector('form');
  if (form == null) throw new Error('no form');
  fireEvent.submit(form);
  expect(onFetch).not.toHaveBeenCalled();
  const invalid = (label: string): boolean =>
    screen.getByLabelText(label).getAttribute('aria-invalid') === 'true';
  return [invalid('common.startDate'), invalid('common.endDate')];
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SimRangeDialog', () => {
  it.each([
    ['an empty start', '', date(1), [true, false]],
    ['an empty end', date(3), '', [false, true]],
    ['a start before the window', date(40), date(30), [true, false]],
    ['an end in the future', date(1), date(-3), [false, true]],
    ['an end before the start', date(1), date(3), [true, true]],
  ])('marks the field that is wrong: %s', (_, from, to, fields) => {
    expect(marked(from, to)).toEqual(fields);
  });

  it.each([
    [14, 'stations.sim.customRangeWithinWindow'],
    [31, 'stations.sim.customRangeWithinWindow'],
    [88, 'stations.sim.customRangeDescription'],
  ])('states one limit when the provider keeps %i days', (days, key) => {
    open(date(3), date(1), days);
    expect(screen.getByText(key)).toBeTruthy();
  });
});
