// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CircleCheck, Clock, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { StationLimitTone } from '@evtivity/load-rules/station-limit-status';

export {
  severityTone,
  stationLimitTone,
  type StationLimitTone,
} from '@evtivity/load-rules/station-limit-status';

// The one place the station limit status picks its colors, three of them:
// green while the limit is in force, yellow while load management waits, red
// when something is wrong. The tree icon, the pane badge, the inline message
// and the Dashboard chart all read them here.

/** The shape of each tone, so the tone reads without its color: a check, a clock, a warning. */
export const STATION_LIMIT_TONE_SHAPE: Readonly<Record<StationLimitTone, LucideIcon>> = {
  in_force: CircleCheck,
  waiting: Clock,
  wrong: TriangleAlert,
};

/** The icon color of each tone, theme tokens that read on a card in both modes. */
export const STATION_LIMIT_TONE_ICON_CLASS: Readonly<Record<StationLimitTone, string>> = {
  in_force: 'text-success',
  waiting: 'text-warning-text',
  wrong: 'text-destructive',
};

/** The badge and inline alert variant of each tone (yellow warning, red destructive). */
export const STATION_LIMIT_TONE_VARIANT: Readonly<
  Record<SiteHealthTone, 'secondary' | 'success' | 'warning' | 'destructive'>
> = {
  unchecked: 'secondary',
  in_force: 'success',
  waiting: 'warning',
  wrong: 'destructive',
};

/** A site load management has not checked, or no longer checks: neither green nor red. */
export type SiteHealthTone = StationLimitTone | 'unchecked';

/** The fill of a small square or bar segment of each tone. */
export const STATION_LIMIT_TONE_FILL_CLASS: Readonly<Record<SiteHealthTone, string>> = {
  unchecked: 'bg-muted-foreground',
  in_force: 'bg-success',
  waiting: 'bg-warning',
  wrong: 'bg-destructive',
};

/** The top edge of a site card of each tone. */
export const STATION_LIMIT_TONE_EDGE_CLASS: Readonly<Record<SiteHealthTone, string>> = {
  unchecked: 'border-t-muted-foreground',
  in_force: 'border-t-success',
  waiting: 'border-t-warning',
  wrong: 'border-t-destructive',
};

/** The text color of a count of each tone. */
export const STATION_LIMIT_TONE_TEXT_CLASS: Readonly<Record<SiteHealthTone, string>> = {
  unchecked: 'text-foreground',
  in_force: 'text-success',
  waiting: 'text-warning-text',
  wrong: 'text-destructive',
};
