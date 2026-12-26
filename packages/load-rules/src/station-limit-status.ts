// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The states of a station's load management limit the CSMS shows, most severe
 * first. A station with none has every limit in force.
 */
export const STATION_LIMIT_STATES = [
  'over_limit',
  'above_limit',
  'refused_retrying',
  'no_reply_retrying',
  'session_stop_refused',
  'other_limit_found',
  'offline_power_kept',
  'may_exceed_limit',
  'waiting_for_reply',
  'waiting_for_reading',
  'raise_waiting',
  'held_for_limit_check',
] as const;

export type StationLimitState = (typeof STATION_LIMIT_STATES)[number];

export const STATION_LIMIT_SEVERITIES = ['error', 'warning', 'neutral'] as const;

export type StationLimitSeverity = (typeof STATION_LIMIT_SEVERITIES)[number];

/** How severe each state is: error, warning, or neutral while load management waits. */
export const STATION_LIMIT_SEVERITY: Readonly<Record<StationLimitState, StationLimitSeverity>> = {
  over_limit: 'error',
  above_limit: 'error',
  refused_retrying: 'warning',
  no_reply_retrying: 'warning',
  session_stop_refused: 'warning',
  other_limit_found: 'warning',
  offline_power_kept: 'warning',
  may_exceed_limit: 'warning',
  waiting_for_reply: 'neutral',
  waiting_for_reading: 'neutral',
  raise_waiting: 'neutral',
  held_for_limit_check: 'neutral',
};

/**
 * The three colors of a station's limit everywhere:
 * green in force, yellow waiting (a neutral issue), red wrong (a warning or an
 * error).
 */
export type StationLimitTone = 'in_force' | 'waiting' | 'wrong';

/** The tone of a severity: a neutral issue waits, a warning or an error is wrong. */
export function severityTone(
  severity: StationLimitSeverity,
): Exclude<StationLimitTone, 'in_force'> {
  return severity === 'neutral' ? 'waiting' : 'wrong';
}

/** One state of a station's limit, with the stations or EVSEs it names. */
export interface StationLimitIssue {
  state: StationLimitState;
  severity: StationLimitSeverity;
  /** raise_waiting: the OCPP ids of the stations whose reading it waits for. */
  stations?: string[];
  /**
   * waiting_for_reading: the EVSEs whose lowered limit no reading proves yet.
   * above_limit: the EVSEs that draw above their own limit; absent: the station
   * draws above the station limit.
   */
  evseNumbers?: number[];
  /**
   * waiting_for_reply: the limit was reset (a reboot, a cleared profile or a
   * settings save; the records do not tell them apart), so it goes out again.
   */
  cause?: 'limit_reset';
}

/**
 * Orders issues most severe first (error, warning, neutral), then in list
 * order, each state once. `may_exceed_limit` never leads while the station has
 * another issue: its own cause (offline, refused, no reply) leads, the
 * possible overload follows it.
 */
export function orderStationLimitIssues(issues: readonly StationLimitIssue[]): StationLimitIssue[] {
  const seen = new Set<StationLimitState>();
  const ordered = [...issues]
    .filter((issue) => {
      if (seen.has(issue.state)) return false;
      seen.add(issue.state);
      return true;
    })
    .sort(
      (a, b) =>
        STATION_LIMIT_SEVERITIES.indexOf(STATION_LIMIT_SEVERITY[a.state]) -
          STATION_LIMIT_SEVERITIES.indexOf(STATION_LIMIT_SEVERITY[b.state]) ||
        STATION_LIMIT_STATES.indexOf(a.state) - STATION_LIMIT_STATES.indexOf(b.state),
    );
  const at = ordered.findIndex((issue) => issue.state === 'may_exceed_limit');
  if (at !== 0 || ordered.length < 2) return ordered;
  const [mayExceed, cause, ...rest] = ordered;
  return mayExceed == null || cause == null ? ordered : [cause, mayExceed, ...rest];
}

/** The tone of a station's issues: none in force, any warning or error wrong, else waiting. */
export function stationLimitTone(
  issues: readonly StationLimitIssue[] | undefined,
): StationLimitTone {
  if (issues == null || issues.length === 0) return 'in_force';
  return issues.some((issue) => severityTone(issue.severity) === 'wrong') ? 'wrong' : 'waiting';
}

/** One station of a site health snapshot. */
export interface SiteLimitHealthStation {
  id: string;
  stationId: string;
  limitStatus: StationLimitIssue[];
  /** waiting_for_reading: when the oldest lowered limit no reading proves was accepted (epoch ms). */
  awaitingReadingSinceMs?: number;
}

/**
 * The health of a site's load management the cycle stores after each send
 * (`site_load_management.limit_health`) for the Dashboard and the metrics.
 */
export interface SiteLimitHealth {
  version: 1;
  /** When the cycle derived it (ISO 8601). */
  at: string;
  drawKw: number;
  capacityKw: number;
  overCapacity: boolean;
  /** Every station of the site on a circuit. */
  stations: SiteLimitHealthStation[];
}

const STATES: ReadonlySet<string> = new Set(STATION_LIMIT_STATES);

/** Reads a stored health snapshot; null for anything else (an earlier shape, a broken row). */
export function parseSiteLimitHealth(value: unknown): SiteLimitHealth | null {
  if (value == null || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (
    v['version'] !== 1 ||
    typeof v['at'] !== 'string' ||
    typeof v['drawKw'] !== 'number' ||
    typeof v['capacityKw'] !== 'number' ||
    typeof v['overCapacity'] !== 'boolean' ||
    !Array.isArray(v['stations'])
  ) {
    return null;
  }
  const stations: SiteLimitHealthStation[] = [];
  for (const raw of v['stations'] as unknown[]) {
    if (raw == null || typeof raw !== 'object') return null;
    const st = raw as Record<string, unknown>;
    if (typeof st['id'] !== 'string' || typeof st['stationId'] !== 'string') return null;
    const issues = Array.isArray(st['limitStatus']) ? (st['limitStatus'] as unknown[]) : [];
    const limitStatus = issues.flatMap((i): StationLimitIssue[] => {
      const issue = i as Record<string, unknown> | null;
      const state = issue?.['state'];
      // An unknown state (a later release's) is left out, never guessed.
      if (typeof state !== 'string' || !STATES.has(state)) return [];
      const known = state as StationLimitState;
      return [
        {
          state: known,
          severity: STATION_LIMIT_SEVERITY[known],
          ...(Array.isArray(issue?.['stations'])
            ? {
                stations: (issue['stations'] as unknown[]).filter((x) => typeof x === 'string'),
              }
            : {}),
          ...(Array.isArray(issue?.['evseNumbers'])
            ? {
                evseNumbers: (issue['evseNumbers'] as unknown[]).filter(
                  (x) => typeof x === 'number',
                ),
              }
            : {}),
          ...(issue?.['cause'] === 'limit_reset' ? { cause: 'limit_reset' as const } : {}),
        },
      ];
    });
    stations.push({
      id: st['id'],
      stationId: st['stationId'],
      limitStatus,
      ...(typeof st['awaitingReadingSinceMs'] === 'number'
        ? { awaitingReadingSinceMs: st['awaitingReadingSinceMs'] }
        : {}),
    });
  }
  return {
    version: 1,
    at: v['at'],
    drawKw: v['drawKw'],
    capacityKw: v['capacityKw'],
    overCapacity: v['overCapacity'],
    stations,
  };
}
