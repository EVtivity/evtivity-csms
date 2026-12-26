// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The charger styles an operator can pick for a station in the site layout
// designer: the existing models and generic form factors, each offered only
// to a station whose AC or DC kind, EVSE count and connectors per EVSE it
// fits. The designer and the API read the same catalog and the same fit
// rule (`fittingStyleIds`).

import {
  SPLIT_SYSTEM,
  chargerMountingOf,
  siteTypeOf,
  type ChargerMounting,
  type FreeSpotType,
  type SiteType,
} from '../site-layout.js';
import { isGeneratedSiteType } from './site-types.js';
import { effectiveDesignSettings, type DesignSettings } from './settings.js';

/** A station's configuration: its charging kind and the connectors of each EVSE, in EVSE order. */
export interface ChargerConfig {
  kind: 'ac' | 'dc';
  connectors: readonly number[];
  /** Every connector is a socket outlet (the driver brings the cable). */
  socket: boolean;
}

export const CHARGER_STYLE_IDS = [
  'ac_pedestal',
  'ac_pedestal_tall',
  'curb_post',
  'ac_slim_post',
  'ac_slim_post_socket',
  'ac_lamppost',
  'ac_twin_post',
  'ac_wall_box',
  'ac_wall_box_socket',
  'dc_dispenser',
  'dc_dispenser_slim',
  'dc_multi_standard',
  'dc_hpc',
  'dc_compact_wall',
  'dc_slim_post',
] as const;
export type ChargerStyleId = (typeof CHARGER_STYLE_IDS)[number];

export interface ChargerStyle {
  id: ChargerStyleId;
  kind: 'ac' | 'dc';
  /** The connectors per EVSE it carries, each one exact configuration. */
  configs: ReadonlyArray<readonly number[]>;
  /** Only for socket outlets (no holstered cable). */
  socketOnly: boolean;
  /** Hangs on a building facade only (a wall box needs a wall). */
  facadeOnly: boolean;
}

const style = (
  id: ChargerStyleId,
  kind: 'ac' | 'dc',
  configs: ReadonlyArray<readonly number[]>,
  extra: Partial<Pick<ChargerStyle, 'socketOnly' | 'facadeOnly'>> = {},
): ChargerStyle => ({
  id,
  kind,
  configs,
  socketOnly: extra.socketOnly ?? false,
  facadeOnly: extra.facadeOnly ?? false,
});

/**
 * The style matrix: a DC dispenser takes
 * every configuration the port limits allow (2 EVSEs, 2 connectors each, a
 * one-EVSE dispenser 3, 4 cables in all); the slim body only one holster
 * per side wall (its 309 mm depth holds no second one); a split system (3 or
 * more DC EVSEs) and the depot chargers keep their automatic model.
 */
export const CHARGER_STYLES: readonly ChargerStyle[] = [
  style('ac_pedestal', 'ac', [[1], [1, 1]]),
  style('ac_pedestal_tall', 'ac', [[1, 1]]),
  style('curb_post', 'ac', [[1]]),
  style('ac_slim_post', 'ac', [[1]]),
  style('ac_slim_post_socket', 'ac', [[1]], { socketOnly: true }),
  style('ac_lamppost', 'ac', [[1]], { socketOnly: true }),
  style('ac_twin_post', 'ac', [[1, 1]]),
  style('ac_wall_box', 'ac', [[1], [1, 1]], { facadeOnly: true }),
  style('ac_wall_box_socket', 'ac', [[1]], { socketOnly: true, facadeOnly: true }),
  style('dc_dispenser', 'dc', [[1], [2], [3], [1, 1], [1, 2], [2, 1], [2, 2]]),
  style('dc_dispenser_slim', 'dc', [[1], [2], [1, 1]]),
  style('dc_multi_standard', 'dc', [[2], [3]]),
  style('dc_hpc', 'dc', [[1], [1, 1]]),
  style('dc_compact_wall', 'dc', [[1], [2], [1, 1]]),
  style('dc_slim_post', 'dc', [[1]]),
];

const BY_ID = new Map(CHARGER_STYLES.map((s) => [s.id, s]));

export function chargerStyle(id: ChargerStyleId): ChargerStyle {
  const s = BY_ID.get(id);
  if (s == null) throw new Error(`unknown charger style ${id}`);
  return s;
}

export function isChargerStyleId(v: unknown): v is ChargerStyleId {
  return typeof v === 'string' && BY_ID.has(v as ChargerStyleId);
}

/**
 * An OCPP 2.x socket outlet (sType1, sType2, sType3, s309-..., sBS1361,
 * sCEE-7-7): the `s` prefix of ConnectorEnumType. A type without the prefix
 * ("Type2") does not say socket or cable, so it counts as a cable.
 */
export function isSocketConnectorType(type: string | null | undefined): boolean {
  return /^s[A-Z0-9]/.test(type ?? '');
}

/**
 * The styles that fit `config`: its kind, EVSE count and connectors per EVSE
 * exactly; a socket station the socket outlet styles and a cable station the
 * tethered ones (the connector type decides); the
 * wall box styles only on a facade.
 */
export function stylesFor(config: ChargerConfig, onFacade: boolean): ChargerStyle[] {
  return CHARGER_STYLES.filter(
    (s) =>
      s.kind === config.kind &&
      s.socketOnly === config.socket &&
      (!s.facadeOnly || onFacade) &&
      s.configs.some(
        (c) =>
          c.length === config.connectors.length && c.every((n, i) => n === config.connectors[i]),
      ),
  );
}

export const CONTROLLER_STYLE_IDS = [
  'wall_enclosure',
  'post_enclosure',
  'in_switchboard',
  'outdoor_cabinet',
  'in_charger',
] as const;
export type ControllerStyleId = (typeof CONTROLLER_STYLE_IDS)[number];

export function isControllerStyleId(v: unknown): v is ControllerStyleId {
  return typeof v === 'string' && (CONTROLLER_STYLE_IDS as readonly string[]).includes(v);
}

/** The EVSEs of a station with their connectors, as far as the style catalog needs them. */
export interface ChargerConfigEvse {
  retired?: boolean | undefined;
  connectors: ReadonlyArray<{ connectorType: string | null; retired?: boolean | undefined }>;
}

/** The configuration of a station: its EVSEs and connectors in service, in EVSE order. */
export function chargerConfigOf(
  kind: 'ac' | 'dc',
  evses: readonly ChargerConfigEvse[],
): ChargerConfig {
  const inService = evses
    .filter((e) => e.retired !== true)
    .map((e) => e.connectors.filter((c) => c.retired !== true));
  const types = inService.flat().map((c) => c.connectorType);
  return {
    kind,
    connectors: inService.map((cs) => cs.length),
    socket: types.length > 0 && types.every(isSocketConnectorType),
  };
}

/** The automatic models a station keeps whatever style is picked (depot chargers, split systems). */
export type FixedChargerModel =
  | 'bus-dispenser'
  | 'mcs-dispenser'
  | 'pantograph'
  | 'split-satellite';

/** A station as the fixed model rule reads it. */
export interface FixedModelStation {
  kind: 'ac' | 'dc';
  /** The depot spot its connectors ask for (`layoutStationKind`): MCS a truck lane, other DC a bus bay. */
  depot: 'bus' | 'truck' | null;
  connectorTypes: ReadonlyArray<string | null>;
  /** In-service EVSEs. */
  ports: number;
  /** The station has units, or is one unit charger of such a station: never a split system. */
  units: boolean;
}

function depotSpotModel(
  spot: FreeSpotType,
  station: Pick<FixedModelStation, 'kind' | 'connectorTypes'>,
): FixedChargerModel | null {
  if (spot === 'bus_bay') {
    if (station.connectorTypes.includes('OppCharge') || station.connectorTypes.includes('Pan')) {
      return 'pantograph';
    }
    return station.kind === 'dc' ? 'bus-dispenser' : null;
  }
  if (spot === 'truck_pull_through') return station.kind === 'dc' ? 'mcs-dispenser' : null;
  return null;
}

/**
 * The automatic model a station keeps on the drawn site type, by the rules
 * of the 3D view (`stationThumbnailModel`): a depot's bus bay or truck lane
 * charger, a custom site's charger for its spot type, a DC split system.
 * `spot` is the station's spot on a custom site; undefined when it is not
 * known (the API does not know where a template places a station), and then
 * only the rules that do not depend on the placement apply.
 */
export function stationFixedModel(
  station: FixedModelStation,
  siteType: SiteType,
  spot?: FreeSpotType | null,
): FixedChargerModel | null {
  if (siteType === 'depot' && station.depot != null) {
    const m = depotSpotModel(station.depot === 'truck' ? 'truck_pull_through' : 'bus_bay', station);
    if (m != null) return m;
  }
  const split =
    station.kind === 'dc' && !station.units && station.ports >= SPLIT_SYSTEM.minDispensers;
  if (siteType === 'custom' && spot != null) {
    const m = depotSpotModel(spot, station);
    if (m != null) return m;
    if (spot === 'car' && split) return 'split-satellite';
  }
  if (split && (siteType === 'parking_lot' || siteType === 'office_retail')) {
    return 'split-satellite';
  }
  return null;
}

/** The layout fields the wall mount rule reads. */
export interface WallMountSettings {
  siteType?: SiteType | undefined;
  mounting?: ChargerMounting | undefined;
}

/**
 * Whether the drawn layout hangs its AC stations on a building facade (wall
 * boxes): an office or retail layout with wall mounting, read from the
 * effective settings of the drawn type.
 */
export function designWallMount(settings: WallMountSettings): boolean {
  return siteTypeOf(settings) === 'office_retail' && chargerMountingOf(settings) === 'wall';
}

/**
 * The type and mounting of a design's drawing, as the designer builds the
 * effective settings (`generatedLayout`): the design's type, else the site's
 * stored one. The mounting is the design's own (`settings.mounting`), else the
 * stored one while the design keeps the stored type, else the default (a type
 * change drops the old type's stored fields). A template type (Blank
 * included) draws a custom site with free positions.
 */
export function drawnTypeSettings(
  designSiteType: string | undefined,
  stored: WallMountSettings | null,
  designSettings?: DesignSettings,
): { siteType: SiteType; mounting?: ChargerMounting | undefined } {
  const storedType = siteTypeOf(stored ?? {});
  const drawn = designSiteType ?? storedType;
  if (!isGeneratedSiteType(drawn)) return { siteType: 'custom' };
  const own: WallMountSettings = drawn === storedType ? (stored ?? {}) : {};
  return {
    siteType: drawn,
    mounting: chargerMountingOf(effectiveDesignSettings(designSettings, own)),
  };
}

/**
 * The style ids an operator may pick for a station: none for a station with
 * units or one that keeps a fixed model, else the catalog's fit for its
 * configuration (wall boxes only for an AC station on a facade). The
 * designer's picker and the API's save check both call this.
 */
export function fittingStyleIds(input: {
  config: ChargerConfig;
  units: boolean;
  fixedModel: FixedChargerModel | null;
  facade: boolean;
}): ChargerStyleId[] {
  if (input.units || input.fixedModel != null) return [];
  return stylesFor(input.config, input.facade && input.config.kind === 'ac').map((s) => s.id);
}
