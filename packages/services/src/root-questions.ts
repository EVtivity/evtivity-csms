// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Asks chargers for their roots again after a start or a change, so that `rootState` can say more
// than Not Known. The OCPP server notes the answer (root-watch.ts); nothing on the charger changes.

import type postgres from 'postgres';
import { listInstalledRoots } from './certificate-support.js';
import { claimRootQuestions } from './charger-server-roots.js';
import { sendOcppCommandAndWait } from './ocpp-command.js';

interface QuestionLogger {
  warn: (obj: unknown, msg?: string) => void;
}

/** How many chargers one look asks. */
const AT_ONCE = 20;

/** Returns how many chargers were asked. */
export async function askForRoots(sql: postgres.Sql, log: QuestionLogger): Promise<number> {
  const stations = await claimRootQuestions(sql, AT_ONCE);
  await Promise.all(
    stations.map(async (station) => {
      try {
        await listInstalledRoots(station, (id, action, payload, version) =>
          sendOcppCommandAndWait(id, action, payload, version, { noQueue: true }),
        );
      } catch (err) {
        // fail-open: its roots stay Not Known, and it is asked again later
        log.warn({ err, stationId: station.stationId }, 'A charger was not asked for its roots');
      }
    }),
  );
  return stations.length;
}
