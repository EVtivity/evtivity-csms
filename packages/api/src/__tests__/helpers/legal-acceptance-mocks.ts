// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { vi } from 'vitest';

class LegalAcceptanceRequiredError extends Error {
  constructor(readonly owed: unknown[]) {
    super('Accept or acknowledge the legal documents first');
    this.name = 'LegalAcceptanceRequiredError';
  }
}

class LegalDocumentVersionStaleError extends Error {
  constructor(readonly current: { id: string; number: number } | null) {
    super('The legal document version is not the current one');
    this.name = 'LegalDocumentVersionStaleError';
  }
}

/**
 * The legal acceptance exports of `@evtivity/database` for a route test that
 * mocks the package: nothing is owed and nothing is published, so registration,
 * `/me` and the guest checkout behave as before the feature. Spread into the
 * `vi.mock('@evtivity/database', ...)` factory.
 */
export function legalAcceptanceMocks() {
  return {
    owedLegalDocumentsForDriver: vi.fn(() => Promise.resolve([])),
    owedLegalDocumentsForNewcomer: vi.fn(() => Promise.resolve([])),
    recordRegistrationLegalAcceptances: vi.fn(() =>
      Promise.resolve({ owed: [], audit: () => Promise.resolve() }),
    ),
    guestLegalAcceptanceRecord: vi.fn(() => Promise.resolve([])),
    LegalAcceptanceRequiredError,
    LegalDocumentVersionStaleError,
  };
}
