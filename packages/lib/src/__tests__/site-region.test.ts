// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { STANDARD_DIMENSIONS } from '../site-layout.js';
import { isCaliforniaSite, siteDimensions, siteRegion } from '../site-region.js';

// The 27 EU member states other than Germany: ISO 3166-1 alpha-2, alpha-3, English name.
const EU_MEMBERS: readonly (readonly [string, string, string])[] = [
  ['AT', 'AUT', 'Austria'],
  ['BE', 'BEL', 'Belgium'],
  ['BG', 'BGR', 'Bulgaria'],
  ['HR', 'HRV', 'Croatia'],
  ['CY', 'CYP', 'Cyprus'],
  ['CZ', 'CZE', 'Czechia'],
  ['DK', 'DNK', 'Denmark'],
  ['EE', 'EST', 'Estonia'],
  ['FI', 'FIN', 'Finland'],
  ['FR', 'FRA', 'France'],
  ['GR', 'GRC', 'Greece'],
  ['HU', 'HUN', 'Hungary'],
  ['IE', 'IRL', 'Ireland'],
  ['IT', 'ITA', 'Italy'],
  ['LV', 'LVA', 'Latvia'],
  ['LT', 'LTU', 'Lithuania'],
  ['LU', 'LUX', 'Luxembourg'],
  ['MT', 'MLT', 'Malta'],
  ['NL', 'NLD', 'Netherlands'],
  ['PL', 'POL', 'Poland'],
  ['PT', 'PRT', 'Portugal'],
  ['RO', 'ROU', 'Romania'],
  ['SK', 'SVK', 'Slovakia'],
  ['SI', 'SVN', 'Slovenia'],
  ['ES', 'ESP', 'Spain'],
  ['SE', 'SWE', 'Sweden'],
];

describe('siteRegion', () => {
  it('gives de for Germany by code and by English and German name', () => {
    for (const country of [
      'DE',
      'de',
      'DEU',
      'Germany',
      'Deutschland',
      '  germany ',
      'DEUTSCHLAND',
    ]) {
      expect(siteRegion({ country, state: null })).toBe('de');
    }
  });

  it('gives eu for every other EU member by alpha-2, alpha-3 and English name', () => {
    expect(EU_MEMBERS).toHaveLength(26);
    for (const [alpha2, alpha3, name] of EU_MEMBERS) {
      for (const country of [alpha2, alpha3, name, alpha2.toLowerCase(), name.toUpperCase()]) {
        expect(siteRegion({ country, state: null }), country).toBe('eu');
      }
    }
  });

  it('gives eu for native names of EU members', () => {
    for (const country of [
      'Österreich',
      'België',
      'Belgique',
      'France',
      'Nederland',
      'España',
      'Italia',
      'Polska',
      'Sverige',
      'Suomi',
      'Česko',
      'Ελλάδα',
      'България',
      'Magyarország',
      'Éire',
      'Lëtzebuerg',
    ]) {
      expect(siteRegion({ country, state: null }), country).toBe('eu');
    }
  });

  it('gives us for the US, an empty or missing country and an unknown country', () => {
    for (const country of [
      'US',
      'USA',
      'United States',
      '',
      '   ',
      null,
      undefined,
      'Canada',
      'CH',
      'GB',
      'Atlantis',
    ]) {
      expect(siteRegion({ country, state: 'CA' }), String(country)).toBe('us');
    }
  });
});

describe('isCaliforniaSite', () => {
  it('recognizes a California site by its state and a US or empty country', () => {
    expect(isCaliforniaSite({ state: 'CA', country: 'US' })).toBe(true);
    expect(isCaliforniaSite({ state: 'California', country: null })).toBe(true);
    expect(isCaliforniaSite({ state: ' ca ', country: 'United States of America' })).toBe(true);
    expect(isCaliforniaSite({ state: 'NY', country: 'US' })).toBe(false);
    expect(isCaliforniaSite({ state: 'CA', country: 'Canada' })).toBe(false);
    expect(isCaliforniaSite({ state: null, country: 'US' })).toBe(false);
  });

  it('is true only for sites whose region is us', () => {
    for (const country of ['DE', 'Germany', 'FR', 'NL', 'AT']) {
      expect(isCaliforniaSite({ state: 'CA', country })).toBe(false);
    }
    for (const site of [
      { state: 'CA', country: 'US' },
      { state: 'California', country: '' },
    ]) {
      expect(isCaliforniaSite(site)).toBe(true);
      expect(siteRegion(site)).toBe('us');
    }
  });
});

describe('siteDimensions', () => {
  it('measures a US lot with the standard dimensions, unchanged', () => {
    expect(siteDimensions('us')).toEqual(STANDARD_DIMENSIONS);
  });

  it('measures a German and an EU lot with the EAR 23 stall, aisle and parallel stall', () => {
    const german = {
      spotWidthM: 2.65,
      spotDepthM: 5.2,
      laneWidthM: 6,
      parallelSpotWidthM: 2,
      parallelSpotLengthM: 5.8,
      // No region gives its own island or travel lane: the standard ones.
      islandWidthM: STANDARD_DIMENSIONS.islandWidthM,
      travelLaneM: STANDARD_DIMENSIONS.travelLaneM,
    };
    expect(siteDimensions('de')).toEqual(german);
    expect(siteDimensions('eu')).toEqual(german);
  });

  it('resolves a site to its lot through its region', () => {
    expect(siteDimensions(siteRegion({ country: 'Deutschland' })).spotWidthM).toBe(2.65);
    expect(siteDimensions(siteRegion({ country: 'FR' })).laneWidthM).toBe(6);
    expect(siteDimensions(siteRegion({ country: null })).spotWidthM).toBe(2.6);
  });
});
