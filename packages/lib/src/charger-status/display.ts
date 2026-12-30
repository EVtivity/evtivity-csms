// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The displays of the charger status module: the color, badge and icon of every status, in the CSMS
// and for drivers, and those of the site layout. The words are in `labels.ts`.

import { CONNECTOR_STATUSES, type ConnectorStatus } from './statuses.js';
import type { StationDisplayState } from './rules.js';

type Tone = 'blue' | 'green' | 'cyan' | 'orange' | 'yellow' | 'violet' | 'red' | 'slate';

/** Connector status icon names of the design spec mapping (section 12). */
export type ConnectorIconName =
  | 'check'
  | 'zap'
  | 'plug'
  | 'clock'
  | 'pause'
  | 'alert'
  | 'x'
  | 'none';

/**
 * CSMS: blue is ready, green works, cyan has a car plugged in, yellow is paused, orange held,
 * violet done, red a fault, slate turned off. For a driver green is a port to use, blue one in
 * use, and red one that does not work, whatever the reason.
 */
const DISPLAY: Record<ConnectorStatus, { csms: Tone; driver: Tone; icon: ConnectorIconName }> = {
  available: { csms: 'blue', driver: 'green', icon: 'check' },
  occupied: { csms: 'blue', driver: 'blue', icon: 'zap' },
  reserved: { csms: 'orange', driver: 'orange', icon: 'clock' },
  unavailable: { csms: 'slate', driver: 'red', icon: 'x' },
  faulted: { csms: 'red', driver: 'red', icon: 'alert' },
  charging: { csms: 'green', driver: 'blue', icon: 'zap' },
  preparing: { csms: 'cyan', driver: 'cyan', icon: 'plug' },
  suspended_ev: { csms: 'yellow', driver: 'yellow', icon: 'pause' },
  suspended_evse: { csms: 'yellow', driver: 'yellow', icon: 'pause' },
  finishing: { csms: 'violet', driver: 'violet', icon: 'none' },
  idle: { csms: 'yellow', driver: 'yellow', icon: 'pause' },
  discharging: { csms: 'green', driver: 'blue', icon: 'zap' },
  ev_connected: { csms: 'cyan', driver: 'cyan', icon: 'plug' },
};

export type StatusBadgeVariant =
  | 'default'
  | 'secondary'
  | 'destructive'
  | 'outline'
  | 'success'
  | 'warning'
  | 'info';

interface ToneStyle {
  /** Marks and chart slices. */
  color: string;
  /**
   * Small line icons on a white card: at least 3:1 (WCAG 2.2 SC 1.4.11), so the 600 shade where
   * the 500 shade falls below it.
   */
  iconOnLight: string;
  /** Tailwind classes; both apps scan this folder (`@source` in their index.css). */
  badge: string;
  /** The variant of the CSMS Badge in this color. Orange and violet have none: they take `badge`. */
  variant: StatusBadgeVariant;
  variantNeedsBadge?: true;
}

const TONES: Record<Tone, ToneStyle> = {
  blue: {
    color: '#3b82f6',
    iconOnLight: '#3b82f6',
    badge: 'bg-blue-500 text-blue-50 hover:bg-blue-500/80',
    variant: 'default',
  },
  green: {
    color: '#22c55e',
    iconOnLight: '#16a34a',
    badge: 'bg-green-500 text-green-950 hover:bg-green-500/80',
    variant: 'success',
  },
  cyan: {
    color: '#06b6d4',
    iconOnLight: '#0891b2',
    badge: 'bg-cyan-500 text-cyan-950 hover:bg-cyan-500/80',
    variant: 'info',
  },
  orange: {
    color: '#f97316',
    iconOnLight: '#ea580c',
    badge: 'bg-orange-500 text-orange-950 hover:bg-orange-500/80',
    variant: 'outline',
    variantNeedsBadge: true,
  },
  yellow: {
    color: '#f59e0b',
    iconOnLight: '#d97706',
    badge: 'bg-yellow-500 text-yellow-950 hover:bg-yellow-500/80',
    variant: 'warning',
  },
  violet: {
    color: '#8b5cf6',
    iconOnLight: '#8b5cf6',
    badge: 'bg-violet-500 text-violet-50 hover:bg-violet-500/80',
    variant: 'default',
    variantNeedsBadge: true,
  },
  red: {
    color: '#ef4444',
    iconOnLight: '#ef4444',
    badge: 'bg-red-500 text-red-50 hover:bg-red-500/80',
    variant: 'destructive',
  },
  slate: {
    color: '#64748b',
    iconOnLight: '#64748b',
    badge: 'bg-slate-500 text-slate-50 hover:bg-slate-500/80',
    variant: 'secondary',
  },
};

function toneOf(status: string, audience: 'csms' | 'driver'): ToneStyle | undefined {
  return status in DISPLAY ? TONES[DISPLAY[status as ConnectorStatus][audience]] : undefined;
}

/** The language key of a status word, the same in the CSMS and the driver portal. */
export function statusLabelKey<S extends string>(status: S): `status.${S}` {
  return `status.${status}`;
}

// ---- CSMS ----

function colors(pick: (tone: ToneStyle) => string): Record<ConnectorStatus, string> {
  return Object.fromEntries(
    CONNECTOR_STATUSES.map((s) => [s, pick(TONES[DISPLAY[s].csms])]),
  ) as Record<ConnectorStatus, string>;
}

/** The color of each status; `removed` marks a payment terminal taken off its station. */
export const STATUS_COLORS: Record<ConnectorStatus | 'removed', string> = {
  ...colors((tone) => tone.color),
  removed: '#9ca3af',
};

/**
 * Status colors of a chart slice, per theme. A slice has no icon beside it, so statuses that share
 * a tone get another shade of it: no two slices look the same. `offline` holds the connectors of
 * offline stations (`connectorCountStatusSql`).
 */
const STATUS_SLICE_COLORS: Record<
  'light' | 'dark',
  Record<ConnectorStatus | 'offline' | 'removed', string>
> = {
  light: {
    ...STATUS_COLORS,
    occupied: '#1e3a8a',
    preparing: '#155e75',
    discharging: '#166534',
    suspended_evse: '#b45309',
    idle: '#78350f',
    unavailable: '#475569',
    offline: '#94a3b8',
  },
  dark: {
    ...STATUS_COLORS,
    occupied: '#bfdbfe',
    preparing: '#a5f3fc',
    discharging: '#bbf7d0',
    suspended_evse: '#fcd34d',
    idle: '#fef3c7',
    unavailable: '#94a3b8',
    offline: '#64748b',
    removed: '#475569',
  },
};

/** The color of a status slice in a theme, gray for an unknown status. */
export function statusSliceColor(status: string, dark: boolean): string {
  const colors: Record<string, string> = STATUS_SLICE_COLORS[dark ? 'dark' : 'light'];
  return colors[status] ?? '#6b7280';
}

/** Status colors of small line icons on a card, per theme (`iconOnLight`). */
export const STATUS_ICON_COLORS: Record<'light' | 'dark', Record<string, string>> = {
  light: { ...colors((tone) => tone.iconOnLight), removed: '#6b7280' },
  dark: { ...STATUS_COLORS },
};

/** The icon color of a connector status in a theme (an unknown status shows as a fault). */
export function statusIconColor(status: string, dark: boolean): string {
  return STATUS_ICON_COLORS[dark ? 'dark' : 'light'][status] ?? STATUS_COLORS.faulted;
}

/** The color of a connector status, muted for an unknown one. */
export function connectorStatusColor(status: string): string {
  return toneOf(status, 'csms')?.color ?? 'hsl(var(--muted-foreground))';
}

export function connectorIconName(status: string): ConnectorIconName {
  return status in DISPLAY ? DISPLAY[status as ConnectorStatus].icon : 'none';
}

/** The badge variant of a station status. */
export function stationStatusVariant(status: string): StatusBadgeVariant {
  return toneOf(status, 'csms')?.variant ?? 'outline';
}

/** The classes a station status badge adds to its variant, for a color no variant has. */
export function stationStatusClassName(status: string): string | undefined {
  const tone = toneOf(status, 'csms');
  return tone?.variantNeedsBadge === true ? tone.badge : undefined;
}

/** The badge variant of a connector status: its color comes from the classes, but for an idle car. */
export function connectorStatusVariant(
  status: string,
  isIdling?: boolean,
): 'secondary' | 'warning' {
  return status === 'occupied' && isIdling === true ? 'warning' : 'secondary';
}

/** The color of a connector status badge; none for an idle occupied connector (the warning variant). */
export function connectorStatusClassName(status: string, isIdling?: boolean): string | undefined {
  if (status === 'occupied' && isIdling === true) return undefined;
  return (toneOf(status, 'csms') ?? TONES.red).badge;
}

// ---- Drivers ----

/** The color of a port's status badge for a driver; an unknown status shows as one that does not work. */
export function driverStatusClassName(status: string): string {
  return (toneOf(status, 'driver') ?? TONES.red).badge;
}

/** Only the background of `driverStatusClassName`, for the mobile app: it sets the text color itself. */
export function driverStatusBackground(status: string): string {
  return driverStatusClassName(status).split(' ')[0] ?? '';
}

// ---- Site layout ----

/** The language key of a station state of the site layout. */
export function stationStateLabelKey(
  state: StationDisplayState,
): `sites.layoutState.${StationDisplayState}` {
  return `sites.layoutState.${state}`;
}

/** The language key of a number of stations in a state ("3 Offline"), with `count`. */
export function stationStateCountKey(
  state: StationDisplayState,
): `sites.layoutCount.${StationDisplayState}` {
  return `sites.layoutCount.${state}`;
}

/**
 * The color of a station state: that of its status, and theme tokens (as CSS colors) for the
 * states no connector has. Unavailable is red as a fault, with its own icon: offline is the gray
 * one on the layout.
 */
const STATION_STATE_COLORS: Record<StationDisplayState, string> = {
  faulted: STATUS_COLORS.faulted,
  unavailable: STATUS_COLORS.faulted,
  maintenance: 'hsl(var(--warning))',
  offline: 'hsl(var(--muted-foreground))',
  reserved: STATUS_COLORS.reserved,
  charging: STATUS_COLORS.charging,
  ev_connected: STATUS_COLORS.ev_connected,
  available: STATUS_COLORS.available,
  online: 'hsl(var(--success))',
};

export function stationStateColor(state: StationDisplayState): string {
  return STATION_STATE_COLORS[state];
}

/** Percent of the state color in the state text color; the rest is the card foreground. */
export const STATION_STATE_TEXT_MIX = 60;

/**
 * The state color as text on a card (the 3D layout labels): the state color mixed with the card
 * foreground, so it keeps its hue and reads at least 4.5:1 on the card in both themes
 * (`station-state-text-contrast.test.ts`).
 */
export function stationStateTextColor(state: StationDisplayState): string {
  return `color-mix(in srgb, ${stationStateColor(state)} ${String(STATION_STATE_TEXT_MIX)}%, hsl(var(--card-foreground)))`;
}
