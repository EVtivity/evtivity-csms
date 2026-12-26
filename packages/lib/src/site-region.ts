// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The region whose regulations decide the site layout assets (signs, markings,
// stalls, chargers, supply). The site country is free text, so it is matched
// trimmed and case-insensitive against ISO 3166-1 alpha-2 and alpha-3 codes and
// the English and native names. An unknown or empty country is the US.

import { STANDARD_DIMENSIONS, type SiteDimensions } from './site-layout.js';

export type SiteRegion = 'us' | 'de' | 'eu';

export interface SiteLocation {
  state?: string | null | undefined;
  country?: string | null | undefined;
}

const GERMANY = ['de', 'deu', 'germany', 'deutschland'];

// The EU member states other than Germany: alpha-2, alpha-3, English and native names.
const OTHER_EU_MEMBERS: readonly (readonly string[])[] = [
  ['at', 'aut', 'austria', 'österreich'],
  ['be', 'bel', 'belgium', 'belgië', 'belgique', 'belgien'],
  ['bg', 'bgr', 'bulgaria', 'българия'],
  ['hr', 'hrv', 'croatia', 'hrvatska'],
  ['cy', 'cyp', 'cyprus', 'κύπρος', 'kıbrıs'],
  ['cz', 'cze', 'czechia', 'czech republic', 'česko', 'česká republika'],
  ['dk', 'dnk', 'denmark', 'danmark'],
  ['ee', 'est', 'estonia', 'eesti'],
  ['fi', 'fin', 'finland', 'suomi'],
  ['fr', 'fra', 'france'],
  ['gr', 'grc', 'greece', 'ελλάδα'],
  ['hu', 'hun', 'hungary', 'magyarország'],
  ['ie', 'irl', 'ireland', 'éire'],
  ['it', 'ita', 'italy', 'italia'],
  ['lv', 'lva', 'latvia', 'latvija'],
  ['lt', 'ltu', 'lithuania', 'lietuva'],
  ['lu', 'lux', 'luxembourg', 'lëtzebuerg', 'luxemburg'],
  ['mt', 'mlt', 'malta'],
  ['nl', 'nld', 'netherlands', 'the netherlands', 'nederland'],
  ['pl', 'pol', 'poland', 'polska'],
  ['pt', 'prt', 'portugal'],
  ['ro', 'rou', 'romania', 'românia'],
  ['sk', 'svk', 'slovakia', 'slovensko'],
  ['si', 'svn', 'slovenia', 'slovenija'],
  ['es', 'esp', 'spain', 'españa'],
  ['se', 'swe', 'sweden', 'sverige'],
];

const REGION_BY_COUNTRY: ReadonlyMap<string, SiteRegion> = new Map<string, SiteRegion>([
  ...GERMANY.map((name): [string, SiteRegion] => [name, 'de']),
  ...OTHER_EU_MEMBERS.flat().map((name): [string, SiteRegion] => [name, 'eu']),
]);

const US_COUNTRIES = ['', 'us', 'usa', 'united states', 'united states of america'];

function normalizedCountry(country: string | null | undefined): string {
  return (country ?? '').trim().normalize('NFC').toLowerCase();
}

export function siteRegion(site: SiteLocation): SiteRegion {
  return REGION_BY_COUNTRY.get(normalizedCountry(site.country)) ?? 'us';
}

/**
 * Whose road signs stand on a site: the signs differ inside the EU and in the
 * United Kingdom, which has no region of its own (`siteRegion` draws its other
 * assets as the US ones).
 */
export type RoadSignSet = 'us' | 'de' | 'fr' | 'nl' | 'uk' | 'eu';

const FRANCE = ['fr', 'fra', 'france'];
const NETHERLANDS = ['nl', 'nld', 'netherlands', 'the netherlands', 'nederland'];
const UNITED_KINGDOM = [
  'uk',
  'gb',
  'gbr',
  'united kingdom',
  'great britain',
  'england',
  'scotland',
  'wales',
  'northern ireland',
];

/** The road signs of the site's country; another EU country takes the convention's signs. */
export function roadSignSet(site: SiteLocation): RoadSignSet {
  const country = normalizedCountry(site.country);
  if (UNITED_KINGDOM.includes(country)) return 'uk';
  if (FRANCE.includes(country)) return 'fr';
  if (NETHERLANDS.includes(country)) return 'nl';
  return siteRegion(site);
}

/**
 * Whether a site is in California (its state and a US or empty country): the
 * tow-away sign of Vehicle Code 22511 applies there only.
 */
export function isCaliforniaSite(site: SiteLocation): boolean {
  const state = site.state?.trim().toLowerCase() ?? '';
  const us = US_COUNTRIES.includes(normalizedCountry(site.country));
  return us && (state === 'ca' || state === 'california');
}

// The lot a German site is measured with (EAR 23, FGSV 283, 2023, read through
// secondary sources): 2.65 m stalls (3.4.2, 3.4.3 Tab. 4), 5.20 m deep
// (4.50 m plus the 0.70 m overhang, derived), a 6.00 m
// aisle for forward parking (Tab. 4), 2.00 x 5.80 m parallel stalls beside a
// raised curb (3.4.1, Tab. 4). No region gives its own island or travel lane.
const GERMAN_DIMENSIONS: SiteDimensions = {
  ...STANDARD_DIMENSIONS,
  spotWidthM: 2.65,
  spotDepthM: 5.2,
  laneWidthM: 6,
  parallelSpotWidthM: 2,
  parallelSpotLengthM: 5.8,
};

// Other EU countries have no EU-wide stall size, so they reuse the German one (derived).
const REGION_DIMENSIONS: Readonly<Record<SiteRegion, SiteDimensions>> = {
  us: STANDARD_DIMENSIONS,
  de: GERMAN_DIMENSIONS,
  eu: GERMAN_DIMENSIONS,
};

/** The real dimensions a lot of the region is measured with: the US one is `STANDARD_DIMENSIONS`. */
export function siteDimensions(region: SiteRegion): SiteDimensions {
  return REGION_DIMENSIONS[region];
}
