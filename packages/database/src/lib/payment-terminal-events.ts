// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';

/**
 * Tells the open dashboards that payment terminals were created, changed, paired or deleted
 * (`paymentTerminal.changed`, paymentTerminals:read): one notice for each site the terminal has or
 * had, so the people of the site it left hear of it as well. IDs only. A terminal without a site
 * reaches users with access to every site, the only ones who see it. Inside a transaction the
 * notice waits for the commit.
 */
export function announceTerminalChange(
  terminalId: string,
  ...siteIds: ReadonlyArray<string | null>
): void {
  for (const siteId of new Set(siteIds)) {
    announceCsmsEvent(`paymentTerminal.changed:${terminalId}:${siteId ?? ''}`, {
      eventType: 'paymentTerminal.changed',
      terminalId,
      siteId,
      stationId: null,
      sessionId: null,
    });
  }
}
