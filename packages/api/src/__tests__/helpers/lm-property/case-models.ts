// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { type StoredProfileRow } from './harness.js';
import { type ModelProfile, type ModelStation } from './station-physics.js';
import { LM_ID, START, type StationSpec } from './case-spec.js';
import {
  continuousRating,
  NEC_CONTINUOUS_LOAD_PERCENT,
} from '@evtivity/load-rules/load-allocation';
import { type SiteSpec } from './site-model.js';

// The station models and stored rows of a property test case, built from its specs.

/** The limit unit and value of `kw` for a station that takes `units` (K01.FR.26: an A-only station holds no W limit). */
export function startLimit(spec: StationSpec, kw: number): { unit: 'A' | 'W'; limit: number } {
  return spec.units.length > 0 && !spec.units.includes('W')
    ? { unit: 'A', limit: (kw * 1000) / (230 * (spec.single || spec.singlePhaseCharger ? 1 : 3)) }
    : { unit: 'W', limit: kw * 1000 };
}

/** The profiles a station holds at the start: its limit and a credit profile above it. */
export function startProfiles(spec: StationSpec): ModelProfile[] {
  if (spec.startLimitKw == null) return [];
  const profiles: ModelProfile[] = [
    {
      id: LM_ID,
      purpose: 'ChargingStationMaxProfile',
      stackLevel: 1,
      evseId: 0,
      ...startLimit(spec, spec.startLimitKw),
    },
  ];
  if (spec.startCredit != null) {
    profiles.push({
      id: LM_ID + 1,
      purpose: 'ChargingStationMaxProfile',
      stackLevel: 2,
      evseId: 0,
      ...startLimit(spec, spec.startLimitKw + spec.startCredit.extraKw),
      validToMs: START + spec.startCredit.validInMs,
    });
  }
  return profiles;
}

/** The stored copy of a profile a station holds (`charging_profiles`, csms_set). */
export function storedRow(stationId: string, p: ModelProfile): StoredProfileRow {
  return {
    stationId,
    profileData: {
      id: p.id,
      stackLevel: p.stackLevel,
      chargingProfilePurpose: p.purpose,
      chargingProfileKind: 'Absolute',
      evseId: p.evseId,
      ...(p.validToMs != null ? { validTo: new Date(p.validToMs).toISOString() } : {}),
      chargingSchedule: [
        {
          id: 1,
          chargingRateUnit: p.unit,
          chargingSchedulePeriod: [{ startPeriod: 0, limit: p.limit }],
        },
      ],
    },
  };
}

export function modelOf(spec: StationSpec, index: number, site: SiteSpec): ModelStation {
  const id = `sta_${String(index)}`;
  const units =
    spec.unit != null && spec.evses.length >= 2 && !spec.evses.some((e) => e.dc)
      ? [
          {
            id: `unt_${String(index)}`,
            budgetA: spec.unit.budgetA,
            phases: spec.single ? (1 as const) : spec.unit.phases,
            ...(spec.unit.continuousLoadPercent != null
              ? { continuousLoadPercent: spec.unit.continuousLoadPercent }
              : {}),
          },
        ]
      : [];
  return {
    id,
    ocppId: `CS-${String(index)}`,
    protocol: spec.protocol,
    reportedUnits: spec.units,
    maxStackLevel: spec.maxStackLevel,
    circuit: spec.single ? 'single' : 'three',
    singlePhaseCharger: spec.singlePhaseCharger,
    wiringKnown: spec.wiringKnown,
    phaseSwitching: spec.phaseSwitching,
    balancing: spec.balancing,
    loadPriority: spec.loadPriority,
    evses: spec.evses.map((e, i) => {
      const phases = spec.single || spec.singlePhaseCharger ? 1 : 3;
      const kw = e.dc ? e.ratingKw : (e.ratingA * 230 * phases) / 1000;
      return {
        number: i + 1,
        kind: e.dc ? 'dc' : 'ac',
        ratingA: e.ratingA,
        ratingKw: kw,
        reportedKw: e.rated ? kw : null,
        unitId: units.length > 0 && i < 2 ? (units[0]?.id ?? null) : null,
        wiring: e.wiring,
      };
    }),
    units,
    profiles: startProfiles(spec),
    cars: new Map(),
    online: true,
    connection: 0,
    // A minimum power applies to DC EVSEs only (owner decision 2026-12-01).
    minPowerKw: spec.evses.some((e) => e.dc) ? spec.minPowerKw : 0,
    refusesStationMax: spec.refusesStationMax,
    ...(spec.refusesCredit === true ? { refusesCredit: true } : {}),
    // Half the stations keep a paused car at 6 A (R4 ends that session after its first reading).
    pauseIgnored: spec.ignoresPause !== false,
    keepsTxDefaultMs: spec.keepsTxDefaultMs ?? null,
    climbsAfterMs: spec.climbsAfterMs ?? null,
    reportsProfileId: spec.protocol !== 'ocpp1.6' && spec.reportsProfileId === true,
    limitMethod: spec.limitMethod ?? null,
    ...(spec.dropsOnLostCut === true ? { dropsOnLostCut: true } : {}),
    // A station with an unrated EVSE is installed to code (NEC 625.41, 210.19, 210.20):
    // rated at most its circuit's continuous capacity, which the CSMS counts it at.
    ...(spec.evses.some((e) => !e.rated)
      ? {
          installedMaxA: continuousRating(
            spec.single ? site.singlePhaseBreakerA : site.threePhaseBreakerA,
            NEC_CONTINUOUS_LOAD_PERCENT,
          ),
        }
      : {}),
  };
}
