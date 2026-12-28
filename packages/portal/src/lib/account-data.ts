// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { downloadApiFile } from './download-file';

export const ACCOUNT_DELETION_KEY = ['portal-account-deletion'] as const;

/** What stops the driver from deleting the account now (409 codes of the delete route). */
export type AccountDeletionBlocker =
  | 'DRIVER_HAS_ACTIVE_SESSION'
  | 'DRIVER_HAS_OPEN_PAYMENT_HOLD'
  | 'DRIVER_HAS_UNPAID_BALANCE'
  | 'DRIVER_HAS_UNSETTLED_CHARGES';

/** GET /v1/portal/driver/account/deletion. */
export interface AccountDeletionStatus {
  proofKinds: string[];
  codeMethod: string | null;
  blockers: AccountDeletionBlocker[];
  /** The driver's prepaid RFID card credit; lost, not refunded, on deletion (LA-L5). */
  prepaidBalance: { cents: number; currency: string } | null;
}

/**
 * Downloads POST /v1/portal/driver/account/export as a JSON file, the bytes
 * as the API sent them. The API refuses a cookie GET of the export.
 */
export async function downloadAccountData(): Promise<void> {
  await downloadApiFile(
    '/v1/portal/driver/account/export',
    `driver-data-${new Date().toISOString().slice(0, 10)}.json`,
    { method: 'POST' },
  );
}
