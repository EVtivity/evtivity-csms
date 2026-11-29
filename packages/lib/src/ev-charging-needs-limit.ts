// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Smallest remaining time the departure-based rate divides by (60 s). */
const MIN_REMAINING_SECONDS = 60;

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function params(needs: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = needs[key];
  return value != null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/**
 * The most power the EV accepts, in W, from its charging needs. ISO 15118-20
 * (v2xChargingParameters.maxChargePower) wins over the ISO 15118-2 AC and DC
 * parameters. AC power is current times voltage, per phase.
 */
export function evMaxPowerW(needs: Record<string, unknown>, fallbackW: number): number {
  return evReportedMaxPowerW(needs) ?? fallbackW;
}

function evReportedMaxPowerW(needs: Record<string, unknown>): number | null {
  const v2x = params(needs, 'v2xChargingParameters');
  const v2xMax = num(v2x?.maxChargePower);
  if (v2xMax != null) return v2xMax;

  const requested =
    typeof needs.requestedEnergyTransfer === 'string' ? needs.requestedEnergyTransfer : '';
  const dc = params(needs, 'dcChargingParameters');
  if (requested.startsWith('DC') && dc != null) {
    const maxPower = num(dc.evMaxPower);
    if (maxPower != null) return maxPower;
    const current = num(dc.evMaxCurrent);
    const voltage = num(dc.evMaxVoltage);
    if (current != null && voltage != null) return current * voltage;
    return null;
  }

  const ac = params(needs, 'acChargingParameters');
  if (ac != null) {
    const current = num(ac.evMaxCurrent);
    const voltage = num(ac.evMaxVoltage);
    if (current != null && voltage != null) {
      return current * voltage * (requested === 'AC_three_phase' ? 3 : 1);
    }
  }
  return null;
}

/**
 * The energy the EV asks for, in Wh: energyAmount of the ISO 15118-2 AC or DC
 * parameters, or evTargetEnergyRequest of the ISO 15118-20 parameters.
 */
export function requestedEnergyWh(needs: Record<string, unknown>): number | null {
  const candidates = [
    num(params(needs, 'acChargingParameters')?.energyAmount),
    num(params(needs, 'dcChargingParameters')?.energyAmount),
    num(params(needs, 'v2xChargingParameters')?.evTargetEnergyRequest),
  ];
  return candidates.find((v) => v != null && v > 0) ?? null;
}

/** The rate that delivers the requested energy by the departure, W; null without both. */
export function departureRateW(
  energyWh: number | null,
  departureTime: string | null,
  nowMs: number,
): number | null {
  if (departureTime == null || energyWh == null) return null;
  const departure = new Date(departureTime).getTime();
  if (!Number.isFinite(departure)) return null;
  const remainingSeconds = Math.max(MIN_REMAINING_SECONDS, (departure - nowMs) / 1000);
  return energyWh / (remainingSeconds / 3600);
}

/**
 * What the EV's ISO 15118 charging needs limit it to now, W: the lower of the
 * maximum it reported and the rate that delivers its energy by its departure;
 * null when the needs give neither.
 */
export function evNeedsLimitW(needs: Record<string, unknown>, nowMs: number): number | null {
  const departureTime = typeof needs.departureTime === 'string' ? needs.departureTime : null;
  const limits = [
    evReportedMaxPowerW(needs),
    departureRateW(requestedEnergyWh(needs), departureTime, nowMs),
  ].filter((v): v is number => v != null && v >= 0);
  return limits.length > 0 ? Math.min(...limits) : null;
}
