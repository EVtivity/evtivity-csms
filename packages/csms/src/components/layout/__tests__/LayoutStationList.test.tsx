// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { stationStateLabelKey } from '@evtivity/lib/charger-status';
import harbor from '../designer/__tests__/fixtures/harbor-point.json';
import { LayoutStationList } from '../LayoutStationList';
import type { LayoutStation } from '../StationCard';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const STATIONS = harbor.layout as unknown as LayoutStation[];
const first = STATIONS[0];
const third = STATIONS[2];
if (first == null || third == null) throw new Error('the fixture has too few stations');

const rows = () => screen.queryAllByTestId(/^site-layout-list-/);
const list = (stations: LayoutStation[], onSelect = vi.fn()) => {
  render(
    <LayoutStationList
      stations={stations}
      currentDrawKw={() => 1.5}
      selectedId={null}
      onSelect={onSelect}
    />,
  );
  return onSelect;
};

afterEach(cleanup);

describe('LayoutStationList', () => {
  it('finds a station by its name', async () => {
    const onSelect = list(STATIONS);
    expect(rows()).toHaveLength(STATIONS.length);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: ` ${third.stationId.toLowerCase()} ` },
    });
    await waitFor(() => {
      expect(rows()).toHaveLength(1);
    });
    fireEvent.click(rows()[0] as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith(third.id);
  });

  it('finds stations by their state, and says when none matches', async () => {
    list([{ ...first, isOnline: false }, ...STATIONS.slice(1)]);
    fireEvent.change(screen.getByRole('textbox'), {
      target: {
        value: stationStateLabelKey('offline').toUpperCase(),
      },
    });
    await waitFor(() => {
      expect(rows()).toHaveLength(1);
    });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'nothing here' } });
    await waitFor(() => {
      expect(rows()).toHaveLength(0);
    });
    expect(screen.getByText('sites.layoutView.noStationMatches')).toBeTruthy();
  });

  it('says that a site has no stations, not that a search found none', () => {
    list([]);
    expect(screen.getByText('sites.noStationsAtSite')).toBeTruthy();
    expect(screen.queryByText('sites.layoutView.noStationMatches')).toBeNull();
  });

  it('moves between the rows with the arrow keys and needs no search for a few stations', () => {
    list(STATIONS.slice(0, 3));
    expect(screen.queryByRole('textbox')).toBeNull();
    const [a, b] = rows();
    a?.focus();
    fireEvent.keyDown(a as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(b);
  });
});
