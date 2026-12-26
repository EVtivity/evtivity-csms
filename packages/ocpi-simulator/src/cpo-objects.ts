// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { state } from './state.js';

// The OCPI objects of the simulated network operator (CPO): one location with
// one EVSE, and the sessions and CDRs there. Every route and the automatic
// sessions use these, so what the simulator serves and what it pushes agree and
// pass the checks of the receiving platform.

const PRICE_PER_KWH = 0.5;
const CURRENCY = 'USD';
const ADDRESS = '1 Simulator Street';
const CITY = 'Simville';
/** OCPI GeoLocation: 5 to 7 decimals. */
const COORDINATES = { latitude: '52.367600', longitude: '4.904100' };

export function simLocationId(): string {
  return `${state.countryCode}-${state.partyId}-LOC001`;
}

function simEvseUid(): string {
  return `${simLocationId()}-EVSE1`;
}

/** The driver who charges: the test token, or a token of the partner's own driver. */
export interface SimDriverToken {
  uid: string;
  type: string;
  contract_id: string;
  country_code: string;
  party_id: string;
}

export function testToken(): SimDriverToken {
  return {
    uid: state.testTokenUid,
    type: 'RFID',
    contract_id: `${state.countryCode}-SIM-${state.testTokenUid}`,
    country_code: state.countryCode,
    party_id: state.partyId,
  };
}

export function simLocation(): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    country_code: state.countryCode,
    party_id: state.partyId,
    id: simLocationId(),
    publish: true,
    name: `${state.name} Test Location`,
    address: ADDRESS,
    city: CITY,
    country: 'NLD',
    coordinates: COORDINATES,
    time_zone: 'Europe/Amsterdam',
    evses: [
      {
        uid: simEvseUid(),
        evse_id: `${state.countryCode}*${state.partyId}*E001`,
        status: 'AVAILABLE',
        capabilities: ['REMOTE_START_STOP_CAPABLE', 'RFID_READER'],
        connectors: [
          {
            id: '1',
            standard: 'IEC_62196_T2_COMBO',
            format: 'CABLE',
            power_type: 'DC',
            max_voltage: 400,
            max_amperage: 125,
            last_updated: now,
          },
        ],
        last_updated: now,
      },
    ],
    last_updated: now,
  };
}

/** The price before tax of an amount of energy, a number as OCPI requires. */
function price(kwh: number): { excl_vat: number } {
  return { excl_vat: Number((kwh * PRICE_PER_KWH).toFixed(2)) };
}

export function simSession(input: {
  id: string;
  token: SimDriverToken;
  kwh: number;
  status: 'ACTIVE' | 'COMPLETED';
  start: Date;
}): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    country_code: state.countryCode,
    party_id: state.partyId,
    id: input.id,
    start_date_time: input.start.toISOString(),
    ...(input.status === 'COMPLETED' ? { end_date_time: now } : {}),
    kwh: input.kwh,
    cdr_token: input.token,
    auth_method: 'WHITELIST',
    location_id: simLocationId(),
    evse_uid: simEvseUid(),
    connector_id: '1',
    currency: CURRENCY,
    total_cost: price(input.kwh),
    status: input.status,
    last_updated: now,
  };
}

export function simCdr(input: {
  id: string;
  token: SimDriverToken;
  kwh: number;
  start: Date;
  end: Date;
  sessionId?: string | undefined;
}): Record<string, unknown> {
  const hours = Number(((input.end.getTime() - input.start.getTime()) / 3_600_000).toFixed(4));
  return {
    country_code: state.countryCode,
    party_id: state.partyId,
    id: input.id,
    start_date_time: input.start.toISOString(),
    end_date_time: input.end.toISOString(),
    ...(input.sessionId != null ? { session_id: input.sessionId } : {}),
    cdr_token: input.token,
    auth_method: 'WHITELIST',
    cdr_location: {
      id: simLocationId(),
      address: ADDRESS,
      city: CITY,
      country: 'NLD',
      coordinates: COORDINATES,
      evse_uid: simEvseUid(),
      evse_id: `${state.countryCode}*${state.partyId}*E001`,
      connector_id: '1',
      connector_standard: 'IEC_62196_T2_COMBO',
      connector_format: 'CABLE',
      connector_power_type: 'DC',
    },
    currency: CURRENCY,
    charging_periods: [
      {
        start_date_time: input.start.toISOString(),
        dimensions: [{ type: 'ENERGY', volume: input.kwh }],
      },
    ],
    total_cost: price(input.kwh),
    total_energy: input.kwh,
    total_time: hours,
    last_updated: input.end.toISOString(),
  };
}
