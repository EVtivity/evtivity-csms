// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomUUID } from 'node:crypto';
import {
  applyStationLimitEvent,
  client,
  db,
  stationAuditLog,
  writeAudit,
} from '@evtivity/database';
import type { ServiceLogger } from '@evtivity/lib';
import { sendOcppCommandAndWait } from './ocpp-command.js';
import type { SessionStopChoice } from './load-management-unproven-pauses.js';

export const SESSION_STOP_REASON = 'floors_do_not_fit';

/** How a stop reaches the station and the ledger; replaced in tests. */
export interface SessionStopPorts {
  record: (
    stationDbId: string,
    event:
      | { type: 'sessionStopSent'; sessionId: string; transactionId: string; commandId: string }
      | {
          type: 'sessionStopReply';
          sessionId: string;
          commandId: string;
          reply: 'accepted' | 'rejected' | 'not_sent';
        },
  ) => Promise<boolean>;
  audit: (choice: SessionStopChoice) => Promise<void>;
  send: (choice: SessionStopChoice) => Promise<'accepted' | 'rejected' | 'not_sent'>;
}

export function defaultSessionStopPorts(log: ServiceLogger): SessionStopPorts {
  return {
    record: (stationDbId, event) => applyStationLimitEvent(client, stationDbId, event),
    audit: (choice) =>
      writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
        {
          entityId: choice.stationDbId,
          entityIdSnapshot: choice.stationDbId,
          action: 'command_dispatched',
          actor: 'system',
          actorLabel: 'load_management',
          notes: `Load management ended session ${choice.sessionId}: the station cannot pause it at 0 A and the 6 A floors do not fit`,
          after: {
            action: 'RequestStopTransaction',
            sessionId: choice.sessionId,
            transactionId: choice.transactionId,
            reason: SESSION_STOP_REASON,
          },
        },
        db,
        log,
      ),
    send: async (choice) => {
      const result = await sendOcppCommandAndWait(choice.stationId, 'RequestStopTransaction', {
        transactionId: choice.transactionId,
      });
      if (result.error != null) return 'not_sent';
      return result.response?.['status'] === 'Accepted' ? 'accepted' : 'rejected';
    },
  };
}

/**
 * Ends each chosen session (D6): the stop is recorded on the station's entry
 * first, and only a newly recorded stop is audited and sent, so no session gets
 * a second stop. The reply is recorded when it comes; the cycle does not wait.
 * Returns the stops sent.
 */
export async function stopSessionsForFloors(
  choices: readonly SessionStopChoice[],
  log: ServiceLogger,
  ports: SessionStopPorts = defaultSessionStopPorts(log),
): Promise<{ sent: SessionStopChoice[]; replies: Promise<void>[] }> {
  const sent: SessionStopChoice[] = [];
  const replies: Promise<void>[] = [];
  for (const choice of choices) {
    const commandId = randomUUID();
    let recorded: boolean;
    try {
      recorded = await ports.record(choice.stationDbId, {
        type: 'sessionStopSent',
        sessionId: choice.sessionId,
        transactionId: choice.transactionId,
        commandId,
      });
    } catch (err: unknown) {
      log.warn({ err, ...choice }, 'Session stop not recorded, not sent this cycle');
      continue;
    }
    if (!recorded) continue;
    sent.push(choice);
    log.warn({ ...choice, reason: SESSION_STOP_REASON }, 'Load management ends a session');
    try {
      await ports.audit(choice);
    } catch (err: unknown) {
      log.warn({ err, ...choice }, 'Session stop audit not written, the stop goes out');
    }
    replies.push(
      ports
        .send(choice)
        .catch((err: unknown): 'not_sent' => {
          log.warn({ err, ...choice }, 'Session stop not sent');
          return 'not_sent';
        })
        .then(async (reply) => {
          await ports.record(choice.stationDbId, {
            type: 'sessionStopReply',
            sessionId: choice.sessionId,
            commandId,
            reply,
          });
        })
        .catch((err: unknown) => {
          log.warn({ err, ...choice }, 'Session stop reply not recorded');
        }),
    );
  }
  return { sent, replies };
}
