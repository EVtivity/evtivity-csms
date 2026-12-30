// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) => `${key}${o == null ? '' : JSON.stringify(o)}`,
    i18n: { language: 'en' },
  }),
}));

import { SiteLayoutBar } from '../SiteLayoutBar';

afterEach(cleanup);

/** Types one bus bay for chargers with two EVSEs, which stand between two bays each. */
function refusal(stations: number): string {
  const bus = { charging: 'dc', ports: 2, depot: 'bus' } as const;
  render(
    <SiteLayoutBar
      siteType="depot"
      settings={{
        siteType: 'depot',
        busBays: 2 * stations,
        truckLanes: 0,
        transformers: [],
        spotsPerRow: 0,
        rows: 0,
        facingDeg: 0,
      }}
      stations={Array.from({ length: stations }, () => bus)}
      onChange={() => undefined}
    />,
  );
  const [type] = screen.getAllByRole('button', { name: /siteLayout\.typeCount/ });
  if (type == null) throw new Error('no count');
  fireEvent.click(type);
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: '1' } });
  fireEvent.submit(input.closest('form') as HTMLFormElement);
  return input.closest('form')?.textContent ?? '';
}

it('speaks of the station when the site has only one', () => {
  const text = refusal(1);
  expect(text).toContain('siteLayout.tooFewForOne{"count":1}');
  expect(text).toContain('siteLayout.oneNeeds{"count":2}');
});

it('counts the stations when the site has more', () => {
  const text = refusal(2);
  expect(text).toContain('siteLayout.tooFew{"count":1,"stations":2}');
  expect(text).toContain('siteLayout.spotsNeeded{"count":4}');
});
