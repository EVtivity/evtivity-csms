// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The history row of a legal answer follows the commit, so a problem with the audit table never
// keeps a driver out. Against a real database: api integration test 295.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ results: [] as unknown[], open: false }));

function chain(): Record<string, unknown> {
  const c: Record<string, unknown> = {
    then: (resolve: (v: unknown) => unknown) =>
      Promise.resolve(state.results.shift() ?? []).then(resolve),
  };
  for (const m of ['from', 'where', 'orderBy', 'for', 'values', 'onConflictDoNothing', 'returning'])
    c[m] = () => c;
  return c;
}
const pool = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock('../config.js', () => ({ db: pool }));
const { writeAudit } = vi.hoisted(() => ({ writeAudit: vi.fn() }));
vi.mock('../lib/audit.js', () => ({ writeAudit }));

import { db } from '../config.js';
import {
  acceptLegalDocumentVersion,
  recordRegistrationLegalAcceptances,
} from '../lib/legal-acceptances.js';

const EVIDENCE = { channel: 'portal', ipAddress: null, userAgent: null } as const;
const DOC = {
  id: 'ldc_1',
  key: 'terms_of_service',
  requirement: 'accept',
  archivedAt: null,
  sortOrder: 0,
  createdAt: new Date(),
};
const VERSION = { documentId: 'ldc_1', id: 'ldv_1', number: 1, requiresRenewal: false };

beforeEach(() => {
  const tx = { select: chain, insert: chain };
  pool['transaction'] = async (fn: (t: unknown) => Promise<unknown>) => {
    state.open = true;
    const result = await fn(tx);
    state.open = false;
    return result;
  };
  state.results = [[DOC], [VERSION], [{ round: 0, sessionVersion: 0 }], [{ versionId: 'ldv_1' }]];
  writeAudit.mockReset().mockImplementation(() => {
    expect(state.open).toBe(false);
    return Promise.resolve();
  });
});

const ROW = expect.objectContaining({
  entityId: 'drv_1',
  action: 'legal_accepted',
  after: {
    channel: 'portal',
    documents: [
      { documentKey: 'terms_of_service', versionId: 'ldv_1', versionNumber: 1, kind: 'accepted' },
    ],
  },
});

describe('the history row of a legal answer', () => {
  it('follows the commit of an answer in the portal', async () => {
    const answered = await acceptLegalDocumentVersion({
      driverId: 'drv_1',
      documentKey: 'terms_of_service',
      versionId: 'ldv_1',
      evidence: EVIDENCE,
      actor: { actor: 'driver', actorDriverId: 'drv_1' },
    });
    expect(answered).toEqual({ recorded: true, versionNumber: 1, kind: 'accepted' });
    expect(writeAudit).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      ROW,
      db,
      expect.anything(),
    );
  });

  it('waits for the caller to commit the registration', async () => {
    const { owed, audit } = await db.transaction((tx) =>
      recordRegistrationLegalAcceptances(
        tx,
        'drv_1',
        [{ documentKey: 'terms_of_service', versionId: 'ldv_1' }],
        EVIDENCE,
      ),
    );
    expect(owed.map((o) => o.versionId)).toEqual(['ldv_1']);
    expect(writeAudit).not.toHaveBeenCalled();
    await audit();
    expect(writeAudit).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      ROW,
      db,
      expect.anything(),
    );
  });
});
