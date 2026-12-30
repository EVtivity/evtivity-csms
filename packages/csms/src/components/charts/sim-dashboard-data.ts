// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** One SIM of the data limit list of `GET /v1/sims/dashboard`. */
export interface SimDashboardLimitSim {
  id: string;
  iccid: string;
  label: string | null;
  stationOcppId: string | null;
  /** The SIM provider, which decides the unit its data is shown in. */
  provider: string | null;
  usedBytes: number;
  limitBytes: number;
  usedPercent: number;
}

/** The alert kinds the dashboard counts, in the order the chart shows them. */
export const SIM_DASHBOARD_ALERT_KINDS = [
  'data_limit',
  'data_warning',
  'device_changed',
  'device_model_changed',
  'first_device',
] as const;

export type SimDashboardAlertKind = (typeof SIM_DASHBOARD_ALERT_KINDS)[number];

/**
 * `GET /v1/sims/dashboard`: the SIMs the user sees, from stored data only.
 * Each part is present only when the request asked for it (`parts`).
 */
export interface SimDashboardData {
  states?: {
    total: number;
    active: number;
    suspended: number;
    pending: number;
    inactive: number;
    other: number;
    notFetched: number;
    deactivated: number;
  };
  dataLimit?: {
    withLimit: number;
    overLimit: number;
    nearLimit: number;
    sims: SimDashboardLimitSim[];
  };
  usage?: {
    totalBytes: number;
    sessions: number;
    days: Array<{ date: string; bytes: number; sessions: number }>;
  };
  alerts?: { total: number; byKind: Record<SimDashboardAlertKind, number> };
  since: string;
  until: string;
}

/** The query key prefix of every Dashboard SIM request. */
export const SIM_DASHBOARD_KEY = ['dashboard', 'sims'] as const;

/** The used share from which a SIM counts as near its limit (the Connectivity tab warning). */
export const SIM_NEAR_LIMIT_PERCENT = 80;
