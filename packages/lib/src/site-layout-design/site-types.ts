// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The site types a design can be drawn as: Blank, today's five generated
// types and the eight templates. The designer and the API read one list.

import { SITE_TYPES, type SiteType } from '../site-layout.js';

/** The template types (Blank included), drawn with their stations at free positions. */
export const DESIGN_SITE_TYPES = [
  'blank',
  'single_family_home',
  'multifamily',
  'underground_garage',
  'multi_storey',
  'large_public',
  'fast_charging_hub',
  'truck_coach',
  'campus',
] as const;
export type DesignSiteType = (typeof DESIGN_SITE_TYPES)[number];

export function isDesignSiteType(value: unknown): value is DesignSiteType {
  return typeof value === 'string' && (DESIGN_SITE_TYPES as readonly string[]).includes(value);
}

export type DesignerSiteType = SiteType | DesignSiteType;

/** Every type in the order the canvas shows the tiles: Blank, today's types, then the templates. */
export const DESIGNER_SITE_TYPES = [
  'blank',
  'parking_lot',
  'office_retail',
  'curbside',
  'depot',
  'custom',
  'single_family_home',
  'multifamily',
  'underground_garage',
  'multi_storey',
  'large_public',
  'fast_charging_hub',
  'truck_coach',
  'campus',
] as const satisfies readonly DesignerSiteType[];

export function isDesignerSiteType(value: unknown): value is DesignerSiteType {
  return typeof value === 'string' && (DESIGNER_SITE_TYPES as readonly string[]).includes(value);
}

/**
 * The site type a site keeps while its design is drawn as `type`: one of
 * today's five, a custom site for the template types (stations stand freely).
 */
export function storedTypeOf(type: DesignerSiteType): SiteType {
  return isDesignSiteType(type) ? 'custom' : type;
}

/** Whether the type is one of today's five generated types. */
export function isGeneratedSiteType(value: unknown): value is SiteType {
  return typeof value === 'string' && (SITE_TYPES as readonly string[]).includes(value);
}
