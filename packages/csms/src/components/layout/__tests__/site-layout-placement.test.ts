// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { sitePlacement } from '../site-layout-placement';
import { lotDimensions } from '../regions';
import { accessibleSpaceBoxes } from '@evtivity/lib/site-layout-generate';
import { freeCarStalls } from '../site-layout-free';
import { fixtureInputs, type FixtureSite } from '../designer/__tests__/helpers/fixture-site';
import before from './fixtures/placement-before.json';

const fixtures = import.meta.glob<FixtureSite>('../designer/__tests__/fixtures/*.json', {
  import: 'default',
  eager: true,
});
const byName = new Map(
  Object.entries(fixtures).map(([path, f]) => [path.replace(/^.*\/|\.json$/g, ''), f]),
);

/** What `SiteLayout3D` gave the scene for each demo site before its placement moved here. */
const expected = before as Record<
  string,
  { accessible: unknown; stations: Array<Record<string, unknown>> }
>;

describe('site layout placement', () => {
  it('has a recorded placement for every demo fixture', () => {
    expect([...byName.keys()].sort()).toEqual(Object.keys(expected).sort());
  });

  it.each(Object.keys(expected))('places %s as the Layout tab did', (name) => {
    const fixture = byName.get(name);
    if (fixture == null) throw new Error(`no fixture ${name}`);
    // The lot of the fixture's region, as the Layout tab draws it (`lotDimensions`).
    const { stations, settings, region } = fixtureInputs(fixture);
    const p = sitePlacement(stations, settings, lotDimensions(region));
    const got = p.stations.map((s) => {
      const place = p.places.get(s.id);
      if (place == null) throw new Error(`no place for ${s.id}`);
      const stalls = place.stalls;
      return Object.fromEntries(
        Object.entries({
          id: s.id,
          bay: place.bay,
          free: place.place?.placement,
          spots: place.place?.spots,
          // A free place's car stalls replace the grid stalls, as the scene layout does.
          stalls: (place.place != null ? freeCarStalls(place.place) : null) ?? stalls?.stalls,
          shiftX: stalls?.shiftX,
          ...(place.curbPair ? { curbPair: true } : {}),
        }).filter(([, v]) => v != null),
      );
    });
    const want = expected[name];
    expect(got).toEqual(want?.stations);
    expect(p.access != null ? accessibleSpaceBoxes(p.access, p.lot) : null).toEqual(
      want?.accessible,
    );
  });
});
