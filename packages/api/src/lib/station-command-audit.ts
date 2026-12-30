// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { db, writeAudit, stationAuditLog, type AuditActor } from '@evtivity/database';

export interface StationCommandAuditArgs {
  /** Internal station id (`charging_stations.id`). */
  stationId: string;
  actor: {
    actor: AuditActor;
    actorUserId?: string | null;
    actorDriverId?: string | null;
    actorApiKeyId?: string | null;
    actorLabel?: string | null;
  };
  /** The OCPP action sent (RequestStartTransaction, RequestStopTransaction). */
  command: string;
  sessionId: string | null;
  evseId?: number;
  /** The station's answer (`Accepted`, `Rejected`) or `error` when none came. */
  outcome: string;
}

/**
 * The outcome of a command answered through `sendOcppCommandAndWait`: the
 * station's status, or `error` when it did not answer.
 */
export function commandOutcome(result: {
  error?: string | null;
  response?: Record<string, unknown> | null;
}): string {
  if (result.error != null) return 'error';
  const status = result.response?.['status'];
  return typeof status === 'string' ? status : 'Unknown';
}

/**
 * What a station that answered a command said, for the audit note: its own status, or the one
 * its per-item answers share (SetVariables, SetVariableMonitoring). `PartlyAccepted` when it
 * took only some items, `answered` when its reply has no status. That a reply came back alone
 * never counts as accepted.
 */
export function stationAnswer(response: Record<string, unknown> | null | undefined): string {
  const statusOf = (value: unknown, keys: string[]): string | null => {
    if (typeof value !== 'object' || value == null) return null;
    const found = keys.map((key) => (value as Record<string, unknown>)[key]);
    return found.find((status): status is string => typeof status === 'string') ?? null;
  };
  const own = statusOf(response, ['status', 'genericStatus']);
  if (own != null) return own;
  const items = Object.values(response ?? {})
    .filter((value): value is unknown[] => Array.isArray(value))
    .flat()
    .map((item) => statusOf(item, ['attributeStatus', 'status']))
    .filter((status) => status != null);
  const [first] = items;
  if (first == null) return 'answered';
  if (items.every((status) => status === first)) return first;
  const taken = items.filter((status) => status === 'Accepted' || status === 'RebootRequired');
  if (taken.length === items.length) return 'RebootRequired';
  return taken.length > 0 ? 'PartlyAccepted' : 'Rejected';
}

/**
 * Records a session start or stop a driver or guest sent to a station as
 * `station.command_dispatched`, like the operator command audit. Holds the
 * command, the session and the outcome, never the idToken. Fail-open.
 */
export async function recordStationCommandAudit(
  args: StationCommandAuditArgs,
  log?: { warn: (obj: unknown, msg?: string) => void },
): Promise<void> {
  await writeAudit(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: args.stationId,
      entityIdSnapshot: args.stationId,
      action: 'command_dispatched',
      ...args.actor,
      notes: `${args.command} (${args.outcome})`,
      after: {
        action: args.command,
        sessionId: args.sessionId,
        ...(args.evseId != null ? { evseId: args.evseId } : {}),
        outcome: args.outcome,
      },
    },
    db,
    log,
  );
}
