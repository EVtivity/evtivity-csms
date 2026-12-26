// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

export interface ChargingProfile {
  connectorType: 'ac_type2' | 'ac_type1' | 'dc_ccs2' | 'dc_ccs1' | 'dc_chademo';
  maxPowerW: number;
  phases: number;
  voltage: number;
}

/** Whether the connector type is an AC one (Type 1 or Type 2). */
export function isAcConnector(type: ChargingProfile['connectorType']): boolean {
  return type === 'ac_type1' || type === 'ac_type2';
}

const DEFAULT_PROFILE: ChargingProfile = {
  connectorType: 'ac_type2',
  maxPowerW: 22000,
  phases: 3,
  voltage: 230,
};

export interface SampledValue {
  value: string | number;
  measurand: string;
  unit?: string;
  unitOfMeasure?: { unit: string };
  context?: string;
  phase?: string;
}

const MEASURAND_UNITS: Record<string, string> = {
  'Energy.Active.Import.Register': 'Wh',
  'Energy.Active.Export.Register': 'Wh',
  'Power.Active.Import': 'W',
  'Power.Active.Export': 'W',
  'Power.Reactive.Import': 'var',
  'Current.Import': 'A',
  'Current.Export': 'A',
  Voltage: 'V',
  SoC: 'Percent',
  Temperature: 'Celsius',
  Frequency: 'Hz',
  'Power.Offered': 'W',
};

// Measurands valid per protocol. "Temperature" and "RPM" exist in 1.6 but not 2.1.
// See schemas/ocpp-2.1/MeterValuesRequest.json MeasurandEnumType.
const OCPP_16_ONLY_MEASURANDS = new Set(['Temperature', 'RPM']);

// OCPP 1.6 unit enum from schemas/ocpp-1.6/MeterValues.json.
// "Hz" is not in the 1.6 unit enum so must be omitted for Frequency.
const OCPP_16_VALID_UNITS = new Set([
  'Wh',
  'kWh',
  'varh',
  'kvarh',
  'W',
  'kW',
  'VA',
  'kVA',
  'var',
  'kvar',
  'A',
  'V',
  'K',
  'Celcius',
  'Celsius',
  'Fahrenheit',
  'Percent',
]);

/** Battery size of a car, and of any vehicle whose size and body type are unknown. */
export const DEFAULT_BATTERY_KWH = 60;

// Typical usable battery sizes of the large vehicles a depot charges.
const BATTERY_KWH_BY_BODY_TYPE: Readonly<Record<string, number>> = {
  bus: 400,
  semi_truck: 500,
  box_truck: 200,
};

/** The battery size the simulator gives a vehicle of this body type. */
export function batteryKwhFor(bodyType: string | null | undefined): number {
  return (bodyType != null ? BATTERY_KWH_BY_BODY_TYPE[bodyType] : undefined) ?? DEFAULT_BATTERY_KWH;
}

/** The EV battery of one session: its usable size and its SoC at the start. */
export interface SessionBattery {
  capacityKwh?: number | undefined;
  startSocPercent?: number | undefined;
}

// Largest battery the simulator accepts (the vehicle battery limit of the CSMS).
const MAX_BATTERY_KWH = 2000;

/** The lowest share of its allowed power a simulated AC car draws. */
export const AC_DRAW_MIN_SHARE = 0.97;

/** The time one reading stands for at least: the first of a session, and a faster interval. */
export const METER_TICK_SECONDS = 10;

/**
 * How long the car has charged since the last reading. At a 60 second interval that is 60
 * seconds, not one tick (it gave a sixth of the energy before). At most two intervals, so a
 * laptop that slept adds no hours of energy.
 */
export function meterTickSeconds(lastMs: number | null, nowMs: number, intervalMs: number): number {
  if (lastMs == null) return METER_TICK_SECONDS;
  const elapsed = Math.min(nowMs - lastMs, 2 * intervalMs) / 1000;
  return Math.max(METER_TICK_SECONDS, elapsed);
}

export class MeterValueGenerator {
  private meterWh = 0;
  private fractionWh = 0;
  private carLimitW: number | null = null;
  private powerW = 0;
  private voltage: number;
  private currentA = 0;
  private frequency = 50;
  private temperature = 25;
  private soc = 20;
  private capacityKwh = DEFAULT_BATTERY_KWH;
  private tickCount = 0;
  private phasesInUse: number;
  private singlePhase: 'L1' | 'L2' | 'L3' = 'L1';

  constructor(private readonly profile: ChargingProfile = DEFAULT_PROFILE) {
    this.voltage = profile.voltage;
    this.phasesInUse = profile.phases;
  }

  /**
   * Phases an AC EV draws on (at most the EVSE's): fewer phases draw less
   * power. A single-phase EV draws on `phaseToUse` (1 to 3), else on L1.
   */
  setPhasesInUse(phases: number, phaseToUse: number | null = null): void {
    this.phasesInUse = Math.max(1, Math.min(this.profile.phases, Math.floor(phases)));
    this.singlePhase = phaseToUse === 2 ? 'L2' : phaseToUse === 3 ? 'L3' : 'L1';
  }

  /**
   * The plugged-in car's own limit (W), or null for none: an AC car never takes
   * more, and a DC car tapers from it instead of the EVSE maximum.
   */
  setCarLimitW(limitW: number | null): void {
    this.carLimitW = limitW != null && Number.isFinite(limitW) && limitW > 0 ? limitW : null;
  }

  /**
   * Call once per meter interval to advance the simulation by `seconds`, the time
   * since the last reading.
   */
  tick(idle: boolean, powerLimitW: number | null, seconds = METER_TICK_SECONDS): void {
    this.tickCount++;
    this.draw(idle, powerLimitW);

    if (idle) {
      // Temperature slowly cools down when idle
      this.temperature = Math.max(25, this.temperature - 0.2);
    } else {
      this.addEnergy(seconds);
      this.temperature = Math.min(45, 25 + this.tickCount * 0.5);
    }

    this.frequency = 49.9 + Math.random() * 0.2;
  }

  /**
   * Sets the power, current and voltage the EV draws under a limit without
   * advancing the meter: the energy register and the SoC stay as they are.
   */
  draw(idle: boolean, powerLimitW: number | null): void {
    if (idle) {
      this.powerW = 0;
      this.currentA = 0;
      this.voltage = this.profile.voltage;
    } else if (isAcConnector(this.profile.connectorType)) {
      this.drawAc(powerLimitW);
    } else {
      this.drawDc(powerLimitW);
    }
  }

  private drawAc(powerLimitW: number | null): void {
    // The car draws 97 to 100 percent of what it may take: the lower of the EVSE
    // maximum on its phases, the station's limit and its own limit.
    const phaseShare = this.phasesInUse / Math.max(1, this.profile.phases);
    let allowedW = this.profile.maxPowerW * phaseShare;
    if (powerLimitW != null) allowedW = Math.min(allowedW, powerLimitW);
    if (this.carLimitW != null) allowedW = Math.min(allowedW, this.carLimitW);
    const power = Math.max(
      0,
      Math.floor(allowedW * (AC_DRAW_MIN_SHARE + Math.random() * (1 - AC_DRAW_MIN_SHARE))),
    );

    this.powerW = this.soc >= 100 ? 0 : power;
    this.voltage = this.profile.voltage - 2 + Math.random() * 4;
    this.currentA = this.powerW / this.voltage / this.phasesInUse;
  }

  // The energy of `seconds` at the current power; the SoC rises by that energy
  // over the battery size (1 % is capacityKwh x 10 Wh).
  private addEnergy(seconds: number): void {
    // The register counts whole Wh: the fraction carries to the next tick, so low power still counts.
    const exactWh = (this.powerW * seconds) / 3600;
    const total = this.fractionWh + exactWh;
    const deltaWh = Math.floor(total);
    this.fractionWh = total - deltaWh;
    this.meterWh += deltaWh;
    this.soc = Math.min(100, this.soc + exactWh / (this.capacityKwh * 10));
  }

  private drawDc(powerLimitW: number | null): void {
    const isChademo = this.profile.connectorType === 'dc_chademo';

    // DC voltage range depends on connector type
    if (isChademo) {
      this.voltage = 300 + Math.random() * 150; // 300-450V
    } else {
      this.voltage = 350 + Math.random() * 150; // 350-500V
    }

    // Power curve: constant up to 80% SoC, linear taper from 80% to 100%
    let powerFraction: number;
    if (this.soc < 80) {
      powerFraction = 0.95;
    } else {
      // Linear taper: 95% at 80% SoC down to 20% at 100% SoC
      const taperProgress = (this.soc - 80) / 20; // 0.0 at 80%, 1.0 at 100%
      powerFraction = 0.95 - taperProgress * 0.75; // 0.95 -> 0.20
    }

    // Apply small random variation (+/- 5%)
    const variation = 0.95 + Math.random() * 0.1;
    const maxW =
      this.carLimitW == null
        ? this.profile.maxPowerW
        : Math.min(this.profile.maxPowerW, this.carLimitW);
    let power = Math.floor(maxW * powerFraction * variation);

    if (powerLimitW != null) {
      power = Math.min(power, powerLimitW);
    }

    this.powerW = this.soc >= 100 ? 0 : power;
    this.currentA = this.powerW / this.voltage; // DC is single phase
  }

  /**
   * Reset session-scoped state (battery, SoC, temperature, tick count). Energy
   * stays cumulative. Without a valid battery size the EV has 60 kWh, without a
   * valid start SoC it starts at a random 15-30 %.
   */
  resetSession(battery: SessionBattery = {}): void {
    this.tickCount = 0;
    this.temperature = 25;
    const capacity = battery.capacityKwh;
    this.capacityKwh =
      capacity != null && Number.isFinite(capacity) && capacity > 0 && capacity <= MAX_BATTERY_KWH
        ? capacity
        : DEFAULT_BATTERY_KWH;
    const start = battery.startSocPercent;
    this.soc =
      start != null && Number.isFinite(start) && start >= 0 && start <= 100
        ? start
        : 15 + Math.random() * 15;
    this.powerW = 0;
    this.currentA = 0;
  }

  /** Usable battery size of the session's EV, in kWh. */
  get batteryKwh(): number {
    return this.capacityKwh;
  }

  /** State of charge of the session's EV, in percent (unrounded). */
  get socPercent(): number {
    return this.soc;
  }

  /** Get current energy in Wh */
  get energyWh(): number {
    return this.meterWh;
  }

  /** Get current power in W */
  get currentPowerW(): number {
    return this.powerW;
  }

  /** Generate sampled values for the requested measurands */
  generate(measurands: string[], isOcpp16: boolean): SampledValue[] {
    const result: SampledValue[] = [];
    for (const m of measurands) {
      // Skip measurands not valid for the target protocol
      if (!isOcpp16 && OCPP_16_ONLY_MEASURANDS.has(m)) continue;
      const raw = this.getValue(m);
      if (raw == null) continue;
      const unit = MEASURAND_UNITS[m] ?? '';
      // Current drawn on one phase only is reported with that phase.
      const phase = m === 'Current.Import' && this.onePhase() ? this.singlePhase : undefined;
      if (isOcpp16) {
        // Omit unit if not in the 1.6 unit enum (field is optional)
        const sv: SampledValue = { value: String(raw), measurand: m };
        if (OCPP_16_VALID_UNITS.has(unit)) sv.unit = unit;
        if (phase != null) sv.phase = phase;
        result.push(sv);
      } else {
        const sv: SampledValue = { value: raw, measurand: m, unitOfMeasure: { unit } };
        if (phase != null) sv.phase = phase;
        result.push(sv);
      }
    }
    return result;
  }

  /** An AC EV on one phase: a single-phase EV, or any EV on a single-phase EVSE. */
  private onePhase(): boolean {
    return isAcConnector(this.profile.connectorType) && this.phasesInUse === 1;
  }

  private getValue(measurand: string): number | null {
    switch (measurand) {
      case 'Energy.Active.Import.Register':
        return this.meterWh;
      case 'Energy.Active.Export.Register':
        return 0;
      case 'Power.Active.Import':
        return this.powerW;
      case 'Power.Active.Export':
        return 0;
      case 'Power.Reactive.Import':
        return Math.floor(this.powerW * 0.1);
      case 'Current.Import':
        return Math.round(this.currentA * 10) / 10;
      case 'Current.Export':
        return 0;
      case 'Voltage':
        return Math.round(this.voltage * 10) / 10;
      case 'SoC':
        return Math.round(this.soc * 10) / 10;
      case 'Temperature':
        return Math.round(this.temperature * 10) / 10;
      case 'Frequency':
        return Math.round(this.frequency * 10) / 10;
      case 'Power.Offered':
        return this.profile.maxPowerW;
      default:
        return null;
    }
  }
}
