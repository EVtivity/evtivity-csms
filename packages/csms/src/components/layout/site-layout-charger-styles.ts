// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The picture keys of the charger and controller styles; the style catalog
// itself is shared with the API (`@evtivity/lib/site-layout-design`).

import {
  chargerConfigOf as configOfEvses,
  chargerStyle,
  isChargerStyleId,
  type ChargerConfig,
  type ChargerStyleId,
  type ControllerStyleId,
} from '@evtivity/lib/site-layout-design';
import type { LayoutStation } from './StationCard';

export {
  CHARGER_STYLE_IDS,
  CHARGER_STYLES,
  CONTROLLER_STYLE_IDS,
  chargerStyle,
  isChargerStyleId,
  isControllerStyleId,
  isSocketConnectorType,
  stylesFor,
} from '@evtivity/lib/site-layout-design';
export type {
  ChargerConfig,
  ChargerStyle,
  ChargerStyleId,
  ControllerStyleId,
} from '@evtivity/lib/site-layout-design';

/** The styles with a body of their own (no pedestal or dispenser back panel for the logo). */
const OWN_BODY: ReadonlySet<ChargerStyleId> = new Set<ChargerStyleId>([
  'ac_slim_post',
  'ac_slim_post_socket',
  'ac_twin_post',
  'ac_wall_box_socket',
  'ac_lamppost',
  'dc_dispenser_slim',
  'dc_multi_standard',
  'dc_hpc',
  'dc_compact_wall',
]);

export function hasOwnBody(id: ChargerStyleId | null | undefined): boolean {
  return id != null && OWN_BODY.has(id);
}

/** The picture key of a style drawn for `config` (`buildIdleChargerModel`). */
export type StyleThumbnailModel = `style:${ChargerStyleId}:${string}`;

export function styleThumbnailModel(
  id: ChargerStyleId,
  config: ChargerConfig,
): StyleThumbnailModel {
  return `style:${id}:${config.connectors.join('-')}${config.socket ? 's' : ''}`;
}

/** The style and configuration a picture key names; null for another key. */
export function parseStyleThumbnail(
  model: string,
): { id: ChargerStyleId; connectors: number[]; socket: boolean } | null {
  const m = /^style:([a-z_]+):([0-9-]+)(s?)$/.exec(model);
  if (m == null || !isChargerStyleId(m[1])) return null;
  const connectors = (m[2] ?? '1').split('-').map((n) => Math.max(1, Math.min(3, Number(n) || 1)));
  return { id: m[1], connectors: connectors.slice(0, 2), socket: m[3] === 's' };
}

/** A style for a socket station draws a socket outlet; a tethered style its holstered cables. */
export function drawsSocket(id: ChargerStyleId): boolean {
  return chargerStyle(id).socketOnly;
}

/** The picture key of a Local Controller style. */
export type ControllerThumbnailModel = `controller:${ControllerStyleId}`;

/** The configuration of a layout station: its EVSEs and connectors in service. */
export function chargerConfigOf(
  station: Pick<LayoutStation, 'chargingKind' | 'evses'>,
): ChargerConfig {
  return configOfEvses(station.chargingKind, station.evses);
}
