// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { vi } from 'vitest';

// Unit tests mock the database with results queued per route, so the legal
// acceptance read that `app.authenticateDriver` runs on every driver route
// would take a result meant for the route. Every API unit test therefore gets
// a driver who owes nothing. A test of the gate itself sets
// `vi.mocked(legalAcceptanceRejection).mockResolvedValue(...)`, and
// `legal-acceptance-gate.test.ts` tests the real module (`vi.importActual`).
// Integration tests run the real check.
vi.mock('../../lib/legal-acceptance-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/legal-acceptance-gate.js')>()),
  legalAcceptanceRejection: vi.fn(() => Promise.resolve(null)),
  legalOwedRejection: vi.fn(() => Promise.resolve(null)),
}));
