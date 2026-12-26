// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { vi } from 'vitest';

/**
 * Stands in for services/driver-email.service.ts in tests of its callers. What it does in
 * the database (locks, bound links, ended links) runs in the integration file
 * 239-correct-unverified-email. Use it as
 * `vi.mock('../services/driver-email.service.js', async () => (await import('./helpers/driver-email-mock.js')).driverEmailMock)`.
 */
export const lockedDriver = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'drv_000000000001',
  email: 'john@example.com',
  pendingEmail: null,
  emailVerified: true,
  emailSetByOperator: false,
  registrationSource: 'portal',
  isActive: true,
  ...over,
});

export const driverEmailMock = {
  lockDriverEmail: vi.fn(
    async (_tx: unknown, id: string): Promise<Record<string, unknown> | null> =>
      lockedDriver({ id }),
  ),
  sameEmail: (a: string | null, b: string | null): boolean =>
    (a ?? '').toLowerCase() === (b ?? '').toLowerCase(),
  writeDriverEmail: vi.fn(
    async (
      _tx: unknown,
      _id: string,
      _next: { email: string | null; verified: boolean; setByOperator: boolean },
    ): Promise<{ emailBefore: string | null } | null> => ({ emailBefore: 'a@example.com' }),
  ),
  setPendingDriverEmail: vi.fn(async () => undefined),
  storeDriverEmailLink: vi.fn(async (_tx: unknown, _link: Record<string, unknown>) => 'raw-link'),
  useDriverEmailLink: vi.fn(
    async (
      _tx: unknown,
      _token: string,
      _type: string,
    ): Promise<{ driver: Record<string, unknown>; email: string } | null> => null,
  ),
  endDriverEmailLinksOfType: vi.fn(async () => undefined),
  revokeDriverEmailLinks: vi.fn(async () => undefined),
};
