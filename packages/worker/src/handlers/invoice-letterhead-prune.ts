// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client, pruneUnreferencedLetterheads } from '@evtivity/database';
import type { Logger } from '@evtivity/lib';

// Daily cron: deletes letterhead uploads older than a day that no template
// revision saved, so abandoned uploads do not pile up in the database.
export async function invoiceLetterheadPruneHandler(log: Logger): Promise<void> {
  const deleted = await pruneUnreferencedLetterheads(client);
  log.info({ deleted: deleted.length, sha256: deleted }, 'invoice-letterhead-prune: completed');
}
