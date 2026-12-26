// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The layout values a design sets itself: the values of the Site Layout bar, each set by a
// control
// on the canvas. A field the design never set follows the settings the design
// was made from, else its default. The ranges are the layout settings' own
// (`siteLayoutSettingsSchema`).

import { z } from 'zod';
import { siteLayoutSettingsSchema } from '../site-layout-schema.js';

const S = siteLayoutSettingsSchema.shape;

/** The layout fields a design can set, in the order the removed panel showed them. */
export const DESIGN_SETTING_FIELDS = [
  'spotsPerRow',
  'rows',
  'facingDeg',
  'chargerPlacement',
  'chargers',
  'mounting',
  'chargersLeft',
  'chargersRight',
  'busBays',
  'truckLanes',
] as const;
export type DesignSettingField = (typeof DESIGN_SETTING_FIELDS)[number];

/**
 * The design's own layout values; every field optional. Like the stored
 * settings, a design keeps the values of every site type, so switching the
 * type back restores them. A street needs a charger on one side and a depot a
 * bay or a lane, checked when the design sets both fields of the pair.
 */
export const designSettingsSchema = z
  .strictObject({
    spotsPerRow: S.spotsPerRow.optional(),
    rows: S.rows.optional(),
    facingDeg: S.facingDeg.optional(),
    chargerPlacement: S.chargerPlacement,
    chargers: S.chargers,
    mounting: S.mounting,
    chargersLeft: S.chargersLeft,
    chargersRight: S.chargersRight,
    busBays: S.busBays,
    truckLanes: S.truckLanes,
  })
  .refine((s) => s.chargersLeft !== 0 || s.chargersRight !== 0, {
    error: 'A curbside site needs at least one charger on one side',
    path: ['chargersRight'],
  })
  .refine((s) => s.busBays !== 0 || s.truckLanes !== 0, {
    error: 'A depot needs at least one bus bay or truck lane',
    path: ['truckLanes'],
  });

export type DesignSettings = z.infer<typeof designSettingsSchema>;

/**
 * The layout values a drawing uses: the design's value of each field, else
 * the stored one. A field neither sets stays absent and reads as its default
 * (`chargerMountingOf`, `chargerPlacementOf`, and the counts from the
 * station count in `effectiveLayoutSettings`). Every other stored field is
 * kept as it is.
 */
export function effectiveDesignSettings<S extends object>(
  design: DesignSettings | undefined,
  stored: S,
): S & DesignSettings {
  const out: Record<string, unknown> = { ...(stored as Record<string, unknown>) };
  if (design != null) {
    for (const field of DESIGN_SETTING_FIELDS) {
      const value = design[field];
      if (value !== undefined) out[field] = value;
    }
  }
  return out as S & DesignSettings;
}
