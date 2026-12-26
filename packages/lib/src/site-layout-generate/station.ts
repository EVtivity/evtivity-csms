// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The layout reply's station shape (`GET /v1/sites/:id/layout`): what the layout
// views draw a station from, and the server when it draws a site itself.

import type { FreePlacement } from '../site-layout.js';

/** A driver's picture: drawn from a seed, or an uploaded image. */
export type AvatarData =
  | {
      kind: 'generated';
      style: 'avataaars';
      seed: string;
      options: Record<string, string | number>;
    }
  | { kind: 'image'; url: string | null };

/** Where the screen text of the layout reply comes from (`screenMessage.source`). */
export type ScreenMessageSource =
  | 'display_message'
  | 'station_message_template'
  | 'default_welcome';

/** The `screenMessage` of a layout station. */
export interface ScreenMessage {
  text: string;
  source: ScreenMessageSource;
}

interface ConnectorData {
  connectorId: number;
  /** The connector is retired (out of service); absent in older replies. */
  retired?: boolean | undefined;
  connectorType: string | null;
  maxPowerKw: number | null;
  status: string;
  isPluggedIn: boolean;
  energyDeliveredWh: number | null;
}

interface EvseData {
  evseId: number;
  status: string;
  connectors: ConnectorData[];
  /** The unit the EVSE belongs to (unt_), null or absent for none. */
  unitId?: string | null | undefined;
  /** The EVSE is retired (out of service); absent in older replies. */
  retired?: boolean | undefined;
  /** This EVSE's active session (each EVSE draws its own car); null or absent without one. */
  session?: LayoutEvseSession | null | undefined;
}

/** The active session of one EVSE (only with sessions:read). */
export interface LayoutEvseSession {
  id: string;
  startedAt: string;
  energyDeliveredWh: number;
  currentCostCents: number | null;
  currency: string;
  driver: LayoutSessionDriver | null;
  vehicle?: { color: string | null; bodyType: string | null } | null | undefined;
}

/** One unit of a station (a physical charger box under one OCPP station). */
export interface LayoutUnit {
  id: string;
  name: string;
  /** OCPP EVSE IDs of the unit. */
  evseIds: number[];
}

/** The driver of an active session (only with drivers:read). */
export interface LayoutSessionDriver {
  id: string;
  name: string | null;
  avatar: AvatarData | null;
}

/**
 * The departure a session charges for (route-aware charging, only with
 * fleets:read). The readiness fields are null while the depot plan does not run.
 */
export interface LayoutSessionDeparture {
  id: string;
  /** Null for an ad hoc request of a bus depot system (charge as soon as possible). */
  departureAt: string | null;
  /** IANA time zone of the depot. */
  timezone: string;
  readiness: 'ready' | 'on_track' | 'at_risk' | 'cannot_meet' | 'waiting_for_vehicle' | null;
  reason: string | null;
  targetKwh: number | null;
  targetSocPercent: number | null;
  deliveredKwh: number | null;
  shortfallKwh: number | null;
  predictedReadyAt: string | null;
}

/** The newest active session of a station (only with sessions:read). */
export interface LayoutSession {
  id: string;
  startedAt: string;
  energyDeliveredWh: number;
  currentCostCents: number | null;
  currency: string;
  /** The OCPP EVSE id the session runs on; null or absent when the station has not named it. */
  evseId?: number | null | undefined;
  driver: LayoutSessionDriver | null;
  /** The car the layout draws (color and body type); null or absent draws a grey sedan. */
  vehicle?: { color: string | null; bodyType: string | null } | null | undefined;
  /** Absent without fleets:read, null when the session charges for no departure. */
  departure?: LayoutSessionDeparture | null | undefined;
}

export interface LayoutStation {
  id: string;
  stationId: string;
  model: string | null;
  status: string;
  statusReason?: string | null | undefined;
  isOnline: boolean;
  securityProfile: number;
  positionX: number;
  positionY: number;
  /** False while the position is a free slot the server picked, not saved yet. */
  placed: boolean;
  chargingKind: 'ac' | 'dc';
  cellular: boolean;
  /** How the station connects: cellular (data plan or confirmed SIM), wifi or wired (the reported active network interface), else wifi_or_wired; absent in older replies. */
  connectionType?: 'cellular' | 'wifi' | 'wired' | 'wifi_or_wired' | null | undefined;
  /** OCPP version (1.6, 2.0.1, 2.1); null when unknown or without stations:read. */
  ocppVersion?: string | null | undefined;
  /** The radio access technology the SIM provider reported, as reported; null when not known. */
  networkType?: string | null | undefined;
  /** The reported cellular signal (bars 0 to 4 and dBm); null when not known. */
  signal?: { bars: number; dbm: number } | null | undefined;
  inMaintenance: boolean;
  /** A simulator station (the popup offers its simulator actions); absent in older replies. */
  isSimulator?: boolean | undefined;
  displayMessage: string | null;
  /** What the charger screen shows, in the viewer's language, and its source (absent in older replies and the day replay). */
  screenMessage?: ScreenMessage | null | undefined;
  /**
   * The prices of the station's price display (DC stations, public as the screen text; null without a
   * tariff, absent in older replies and the day replay).
   */
  priceDisplay?:
    | { currency: string; pricePerKwh: number | null; pricePerMinute: number | null }
    | null
    | undefined;
  evses: EvseData[];
  /** The reservation holding the station now (null: none or no reservations:read; absent in older replies). */
  reservation?: { startsAt: string | null; endsAt: string } | null | undefined;
  /** The active maintenance window covering it (null: none; absent in older replies). */
  maintenanceWindow?: { startsAt: string | null; endsAt: string } | null | undefined;
  /** The active session: null without one or without sessions:read (absent in older replies). */
  session?: LayoutSession | null | undefined;
  /** Custom site: where the station stands (meters and turn); null or absent on the other site types. */
  freePosition?: FreePlacement | null | undefined;
  /** The station's units in order, each drawn as its own charger; empty or absent for none (one charger). */
  units?: LayoutUnit[] | undefined;
  /**
   * Set on the view of one unit charger of a station with units
   * (`expandUnitStations`, site-layout-units.ts): the station it belongs to
   * and the unit it draws. Absent on a station without units.
   */
  unitCharger?: LayoutUnitCharger | undefined;
}

/** The unit charger a layout view station draws (`expandUnitStations`). */
export interface LayoutUnitCharger {
  /** The station (internal id) the charger belongs to. */
  stationUuid: string;
  /** The unit id; null for the charger of the EVSEs without a unit. */
  unitId: string | null;
  /** The unit name; null for the EVSEs without a unit. */
  name: string | null;
  /** The charger's place in the station's order, from 0. */
  index: number;
  /** Grid sites: the column offset of its first spot from the station's slot. */
  offset: number;
  /** Grid sites: the spots it holds (2: on the line between its two spots); a custom site: its car spots. */
  spots: number;
  /** A custom site: how far across the station's frame it stands from the station's point, in meters. */
  freeOffsetX: number;
  /** The station's own charging kind, which places its run (DC when any unit is DC). */
  stationKind: 'ac' | 'dc';
  /**
   * The box number on its plate: the unit's 1-based place in the station's
   * unit order (sort order), never read from the name; null for the EVSEs
   * without a unit.
   */
  number: number | null;
}
