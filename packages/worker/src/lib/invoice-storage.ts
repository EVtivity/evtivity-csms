// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { loadObjectStorage } from '@evtivity/services/storage';
import type { ObjectStorage } from '@evtivity/services/storage';

/** The object storage invoice PDFs are stored in, or null when none is configured. */
export async function loadInvoiceStorage(): Promise<ObjectStorage | null> {
  // Read the config on first use: the job modules load in tests without the worker env.
  const { config } = await import('./config.js');
  return loadObjectStorage(config.SETTINGS_ENCRYPTION_KEY);
}
