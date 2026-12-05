// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asc } from 'drizzle-orm';
import { legalDocuments } from '../schema/legal-documents.js';

// Each awaited query takes the next queued result; every builder call is recorded.
const state = vi.hoisted(() => ({
  results: [] as unknown[],
  calls: [] as { kind: string; method: string; args: unknown[] }[],
  transactions: 0,
}));

function chain(kind: string): Record<string, unknown> {
  const c: Record<string, unknown> = {};
  for (const method of [
    'from',
    'where',
    'for',
    'set',
    'values',
    'returning',
    'orderBy',
    'groupBy',
    'limit',
  ]) {
    c[method] = (...args: unknown[]) => {
      state.calls.push({ kind, method, args });
      return c;
    };
  }
  c['then'] = (resolve: (v: unknown) => unknown, reject: (r: unknown) => unknown) => {
    const next = state.results.shift();
    return next instanceof Error
      ? Promise.reject(next).then(resolve, reject)
      : Promise.resolve(next ?? []).then(resolve, reject);
  };
  return c;
}

const builders = vi.hoisted(() => ({
  select: (..._args: unknown[]) => chain('select'),
  selectDistinctOn: (..._args: unknown[]) => chain('selectDistinctOn'),
  insert: (..._args: unknown[]) => chain('insert'),
  update: (..._args: unknown[]) => chain('update'),
  execute: (...args: unknown[]) => {
    state.calls.push({ kind: 'execute', method: 'execute', args });
    return Promise.resolve([]);
  },
}));

vi.mock('../config.js', () => ({
  db: {
    ...builders,
    transaction: (fn: (tx: unknown) => Promise<unknown>) => {
      state.transactions += 1;
      return fn(builders);
    },
  },
}));
const writeAudit = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../lib/audit.js', () => ({ writeAudit }));

import {
  archiveLegalDocument,
  clearLegalVersionsCache,
  createLegalDocument,
  getCurrentLegalVersions,
  LegalDocumentArchivedError,
  LegalDocumentDraftChangedError,
  LegalDocumentKeyTakenError,
  LegalDocumentLimitError,
  LegalDocumentOrderError,
  LegalDocumentSystemError,
  reorderLegalDocuments,
  unarchiveLegalDocument,
  legalDocumentsStamp,
  readLegalVersionsSnapshot,
  publishLegalDocumentVersion,
  saveLegalDocumentDraft,
  setLegalDocumentRequirement,
  updateLegalDocument,
} from '../lib/legal-documents.js';

const ACTOR = { actor: 'operator' as const, actorUserId: 'usr_1' };
const DOC = {
  id: 'ldc_000000000001',
  key: 'terms_of_service',
  names: { en: 'Terms of Service' },
  system: true,
  sortOrder: 0,
  archivedAt: null as Date | null,
  requirement: 'accept',
  draftText: null,
  draftUpdatedAt: null,
  draftUpdatedBy: null,
};

beforeEach(() => {
  state.results = [];
  state.calls = [];
  state.transactions = 0;
  writeAudit.mockClear();
  clearLegalVersionsCache();
});

describe('publishLegalDocumentVersion', () => {
  it('locks the document, numbers the version after the highest one and audits it', async () => {
    const row = { id: 'ldv_x', number: 5, requiresRenewal: true, texts: { en: 'E' } };
    state.results = [
      [{ ...DOC, draftText: { en: 'old' }, draftUpdatedAt: new Date() }],
      [{ number: 4 }],
      [row],
      [],
    ];
    const version = await publishLegalDocumentVersion({
      key: 'terms_of_service',
      texts: { en: 'E', de: ' ' },
      requiresRenewal: true,
      changeNote: '  Fees  ',
      publishedByUserId: 'usr_1',
      actor: ACTOR,
    });
    expect(version).toBe(row);
    expect(state.calls).toContainEqual({ kind: 'select', method: 'for', args: ['update'] });
    const values = state.calls.find((c) => c.kind === 'insert' && c.method === 'values');
    expect(values?.args[0]).toMatchObject({
      documentId: 'ldc_000000000001',
      number: 5,
      texts: { en: 'E' },
      requiresRenewal: true,
      changeNote: 'Fees',
    });
    // The draft is cleared in the same transaction.
    const set = state.calls.find((c) => c.kind === 'update' && c.method === 'set');
    expect(set?.args[0]).toMatchObject({ draftText: null, draftUpdatedAt: null });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        entityId: 'ldc_000000000001',
        entityIdSnapshot: 'terms_of_service',
        action: 'version_published',
        after: { versionId: 'ldv_x', number: 5, requiresRenewal: true, languages: ['en'] },
        notes: 'Fees',
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('starts at version 1', async () => {
    state.results = [[DOC], [{ number: 0 }], [{ id: 'ldv_1', number: 1 }]];
    await publishLegalDocumentVersion({
      key: 'terms_of_service',
      texts: { en: 'E' },
      requiresRenewal: false,
      changeNote: null,
      publishedByUserId: null,
      actor: { actor: 'system' },
    });
    const values = state.calls.find((c) => c.kind === 'insert' && c.method === 'values');
    expect(values?.args[0]).toMatchObject({ number: 1, changeNote: null });
    // Every publish raises the revision, the stamp other processes compare (LA-L2).
    const set = state.calls.find((c) => c.kind === 'update' && c.method === 'set');
    expect(set?.args[0]).toHaveProperty('revision');
  });

  it('refuses a publish whose editor loaded another draft time or version number (LA-L1)', async () => {
    const stored = new Date('2026-12-05T10:00:00.000Z');
    const input = {
      key: 'terms_of_service',
      texts: { en: 'E' },
      requiresRenewal: false,
      changeNote: 'x',
      publishedByUserId: 'usr_1',
      actor: ACTOR,
    };
    // Another user saved a draft after the editor loaded none.
    state.results = [[{ ...DOC, draftText: { en: 'B' }, draftUpdatedAt: stored }], [{ number: 2 }]];
    await expect(
      publishLegalDocumentVersion({ ...input, expected: { draftUpdatedAt: null, number: 3 } }),
    ).rejects.toBeInstanceOf(LegalDocumentDraftChangedError);
    // Another user published version 3 after the editor showed 3 as the next one.
    state.results = [[DOC], [{ number: 3 }]];
    await expect(
      publishLegalDocumentVersion({ ...input, expected: { draftUpdatedAt: null, number: 3 } }),
    ).rejects.toBeInstanceOf(LegalDocumentDraftChangedError);
    expect(state.calls.some((c) => c.kind === 'insert')).toBe(false);
    // The state the editor loaded publishes.
    state.results = [
      [{ ...DOC, draftText: { en: 'B' }, draftUpdatedAt: stored }],
      [{ number: 2 }],
      [{ id: 'ldv_3', number: 3 }],
    ];
    await publishLegalDocumentVersion({
      ...input,
      expected: { draftUpdatedAt: new Date(stored.getTime()), number: 3 },
    });
    expect(state.calls.some((c) => c.kind === 'insert')).toBe(true);
  });
});

describe('setLegalDocumentRequirement', () => {
  it('writes and audits a changed requirement', async () => {
    state.results = [[{ ...DOC, requirement: 'none' }], []];
    expect(await setLegalDocumentRequirement('terms_of_service', 'accept', ACTOR)).toEqual({
      changed: true,
      requirement: 'accept',
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'requirement_changed',
        before: { requirement: 'none' },
        after: { requirement: 'accept' },
      }),
      expect.anything(),
      expect.anything(),
    );
    const set = state.calls.find((c) => c.kind === 'update' && c.method === 'set');
    expect(set?.args[0]).toHaveProperty('revision');
  });

  it('writes nothing when the requirement is the same', async () => {
    state.results = [[DOC]];
    expect((await setLegalDocumentRequirement('terms_of_service', 'accept', ACTOR)).changed).toBe(
      false,
    );
    expect(state.calls.some((c) => c.kind === 'update')).toBe(false);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('saveLegalDocumentDraft', () => {
  const stored = new Date('2026-12-05T10:00:00.000Z');

  it('refuses a save that started from another draft time', async () => {
    state.results = [[{ ...DOC, draftText: { en: 'theirs' }, draftUpdatedAt: stored }]];
    const save = saveLegalDocumentDraft(
      'terms_of_service',
      { en: 'mine' },
      new Date('2026-12-05T09:00:00.000Z'),
      'usr_1',
      ACTOR,
    );
    await expect(save).rejects.toBeInstanceOf(LegalDocumentDraftChangedError);
    expect(state.calls.some((c) => c.kind === 'update')).toBe(false);
  });

  it('refuses a first draft when another user saved one in between', async () => {
    state.results = [[{ ...DOC, draftText: { en: 'theirs' }, draftUpdatedAt: stored }]];
    await expect(
      saveLegalDocumentDraft('terms_of_service', { en: 'mine' }, null, 'usr_1', ACTOR),
    ).rejects.toBeInstanceOf(LegalDocumentDraftChangedError);
  });

  it('refuses a save of a draft that was published or discarded meanwhile', async () => {
    state.results = [[DOC]];
    await expect(
      saveLegalDocumentDraft('terms_of_service', { en: 'mine' }, stored, 'usr_1', ACTOR),
    ).rejects.toBeInstanceOf(LegalDocumentDraftChangedError);
  });

  it('saves on the loaded draft time and returns the new one', async () => {
    state.results = [[{ ...DOC, draftText: { en: 'old' }, draftUpdatedAt: stored }], []];
    const result = await saveLegalDocumentDraft(
      'terms_of_service',
      { en: 'new' },
      new Date(stored.getTime()),
      'usr_1',
      ACTOR,
    );
    expect(result.changed).toBe(true);
    expect(result.draftUpdatedAt).toBeInstanceOf(Date);
    const set = state.calls.find((c) => c.kind === 'update' && c.method === 'set');
    expect(set?.args[0]).toMatchObject({ draftText: { en: 'new' }, draftUpdatedBy: 'usr_1' });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'draft_saved', after: { languages: ['en'] } }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('writes nothing when the texts equal the stored draft', async () => {
    state.results = [[{ ...DOC, draftText: { en: 'same' }, draftUpdatedAt: stored }]];
    const result = await saveLegalDocumentDraft(
      'terms_of_service',
      { en: 'same' },
      stored,
      null,
      ACTOR,
    );
    expect(result).toEqual({ changed: false, draftUpdatedAt: stored });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('the document set (Stage 5)', () => {
  const RULES = {
    ...DOC,
    id: 'ldc_rules',
    key: 'charging-rules',
    names: { en: 'Charging Rules' },
    system: false,
    sortOrder: 2,
    requirement: 'none',
  };

  it('creates a document as Show Only, last in the order, under the set lock', async () => {
    state.results = [[{ n: 2 }], [], [{ n: 1 }], [{ ...RULES, revision: 1 }]];
    const doc = await createLegalDocument({
      key: 'charging-rules',
      names: { en: ' Charging Rules ', de: '' },
      actor: ACTOR,
    });
    expect(doc.key).toBe('charging-rules');
    expect(state.calls[0]?.kind).toBe('execute');
    const values = state.calls.find((c) => c.kind === 'insert' && c.method === 'values');
    expect(values?.args[0]).toMatchObject({
      key: 'charging-rules',
      names: { en: 'Charging Rules' },
      system: false,
      sortOrder: 2,
      requirement: 'none',
      revision: 1,
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'document_created', entityIdSnapshot: 'charging-rules' }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('refuses a document beyond the active limit and a key in use, inserting nothing', async () => {
    state.results = [[{ n: 20 }]];
    await expect(
      createLegalDocument({ key: 'charging-rules', names: { en: 'R' }, actor: ACTOR }),
    ).rejects.toBeInstanceOf(LegalDocumentLimitError);
    state.results = [[{ n: 19 }], [{ id: 'ldc_old' }]];
    await expect(
      createLegalDocument({ key: 'charging-rules', names: { en: 'R' }, actor: ACTOR }),
    ).rejects.toBeInstanceOf(LegalDocumentKeyTakenError);
    expect(state.calls.some((c) => c.kind === 'insert')).toBe(false);
  });

  it('never archives or renames a system document', async () => {
    state.results = [[DOC]];
    await expect(archiveLegalDocument('terms_of_service', ACTOR)).rejects.toBeInstanceOf(
      LegalDocumentSystemError,
    );
    state.results = [[DOC]];
    await expect(
      updateLegalDocument('terms_of_service', { names: { en: 'Rules' } }, ACTOR),
    ).rejects.toBeInstanceOf(LegalDocumentSystemError);
    expect(state.calls.some((c) => c.kind === 'update')).toBe(false);
  });

  it('renames and sets the requirement in one transaction under one lock (review INFO-1)', async () => {
    state.results = [[RULES], [], []];
    expect(
      await updateLegalDocument(
        'charging-rules',
        { names: { en: 'House Rules' }, requirement: 'accept' },
        ACTOR,
      ),
    ).toEqual({ changed: true });
    expect(state.transactions).toBe(1);
    expect(state.calls.filter((c) => c.method === 'for')).toHaveLength(1);
    const sets = state.calls.filter((c) => c.kind === 'update' && c.method === 'set');
    expect(sets.map((c) => Object.keys(c.args[0] as object).sort())).toEqual([
      ['names', 'revision', 'updatedAt'],
      ['requirement', 'revision', 'updatedAt'],
    ]);
    expect(writeAudit).toHaveBeenCalledTimes(2);
  });

  it('archives a document an operator added once, raising its revision', async () => {
    state.results = [[RULES], []];
    expect(await archiveLegalDocument('charging-rules', ACTOR)).toEqual({ changed: true });
    const set = state.calls.find((c) => c.kind === 'update' && c.method === 'set');
    expect(set?.args[0]).toHaveProperty('archivedAt');
    expect(set?.args[0]).toHaveProperty('revision');
    state.calls = [];
    state.results = [[{ ...RULES, archivedAt: new Date() }]];
    expect(await archiveLegalDocument('charging-rules', ACTOR)).toEqual({ changed: false });
    expect(state.calls.some((c) => c.kind === 'update')).toBe(false);
  });

  it('brings a document back only below the active limit', async () => {
    const archived = { ...RULES, archivedAt: new Date('2026-12-01T00:00:00.000Z') };
    state.results = [[archived], [{ n: 20 }]];
    await expect(unarchiveLegalDocument('charging-rules', ACTOR)).rejects.toBeInstanceOf(
      LegalDocumentLimitError,
    );
    expect(state.calls.some((c) => c.kind === 'update')).toBe(false);
    state.results = [[archived], [{ n: 19 }], [{ n: 18 }], []];
    expect(await unarchiveLegalDocument('charging-rules', ACTOR)).toEqual({ changed: true });
    const set = state.calls.find((c) => c.kind === 'update' && c.method === 'set');
    expect(set?.args[0]).toMatchObject({ archivedAt: null, sortOrder: 19 });
  });

  it('keeps an archived document read only: no publish, draft, requirement or name change (L6)', async () => {
    const archived = { ...RULES, archivedAt: new Date('2026-12-01T00:00:00.000Z') };
    const attempts: (() => Promise<unknown>)[] = [
      () =>
        publishLegalDocumentVersion({
          key: 'charging-rules',
          texts: { en: 'E' },
          requiresRenewal: false,
          changeNote: 'x',
          publishedByUserId: null,
          actor: ACTOR,
        }),
      () => saveLegalDocumentDraft('charging-rules', { en: 'E' }, null, null, ACTOR),
      () => setLegalDocumentRequirement('charging-rules', 'accept', ACTOR),
      () => updateLegalDocument('charging-rules', { names: { en: 'Other' } }, ACTOR),
    ];
    for (const attempt of attempts) {
      state.results = [[archived]];
      await expect(attempt()).rejects.toBeInstanceOf(LegalDocumentArchivedError);
    }
    expect(state.calls.some((c) => c.kind === 'insert' || c.kind === 'update')).toBe(false);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('reorders only with every active document listed once', async () => {
    const active = [DOC, { ...DOC, id: 'ldc_000000000002', key: 'privacy_policy', sortOrder: 1 }];
    state.results = [active];
    await expect(reorderLegalDocuments(['privacy_policy'], ACTOR)).rejects.toBeInstanceOf(
      LegalDocumentOrderError,
    );
    state.results = [active];
    await expect(
      reorderLegalDocuments(['privacy_policy', 'privacy_policy'], ACTOR),
    ).rejects.toBeInstanceOf(LegalDocumentOrderError);
    state.results = [active, [], []];
    expect(await reorderLegalDocuments(['privacy_policy', 'terms_of_service'], ACTOR)).toEqual({
      changed: true,
    });
    const sets = state.calls.filter((c) => c.kind === 'update' && c.method === 'set');
    expect(sets.map((c) => (c.args[0] as { sortOrder: number }).sortOrder)).toEqual([0, 1]);
  });

  it('locks the active documents in id order, like every other locker (case 685)', async () => {
    state.results = [[DOC], []];
    await reorderLegalDocuments(['terms_of_service'], ACTOR);
    const selectCalls = state.calls.filter((c) => c.kind === 'select');
    const forIndex = selectCalls.findIndex((c) => c.method === 'for' && c.args[0] === 'update');
    expect(forIndex).toBeGreaterThan(0);
    const orderBy = selectCalls[forIndex - 1];
    expect(orderBy?.method).toBe('orderBy');
    expect(orderBy?.args).toEqual([asc(legalDocuments.id)]);
  });
});

describe('getCurrentLegalVersions', () => {
  const publishedAt = new Date('2026-12-01T00:00:00.000Z');
  function queueRead(number: number): void {
    state.results.push(
      [
        {
          id: 'ldc_000000000001',
          key: 'terms_of_service',
          names: { en: 'Terms of Service' },
          system: true,
          requirement: 'accept',
        },
        {
          id: 'ldc_000000000002',
          key: 'privacy_policy',
          names: { en: 'Privacy Policy' },
          system: true,
          requirement: 'acknowledge',
        },
      ],
      [{ stamp: 0 }],
      [
        {
          id: `ldv_${String(number)}`,
          documentId: 'ldc_000000000001',
          number,
          texts: { en: 'E', de: ' ' },
          requiresRenewal: false,
          publishedAt,
        },
      ],
      [{ documentId: 'ldc_000000000001', floor: 2 }],
    );
  }

  it('reads the requirement, the newest version and the renewal floor', async () => {
    queueRead(3);
    const docs = await getCurrentLegalVersions();
    expect(docs.get('terms_of_service')).toEqual({
      id: 'ldc_000000000001',
      key: 'terms_of_service',
      names: { en: 'Terms of Service' },
      system: true,
      requirement: 'accept',
      current: {
        id: 'ldv_3',
        number: 3,
        texts: { en: 'E' },
        requiresRenewal: false,
        publishedAt,
        renewalFloor: 2,
      },
    });
    // Archived documents are filtered by the query, and the order is the query's.
    expect(
      state.calls.find((c) => c.kind === 'select' && c.method === 'where')?.args[0],
    ).toBeDefined();
    expect([...docs.keys()]).toEqual(['terms_of_service', 'privacy_policy']);
    expect(docs.get('privacy_policy')).toEqual({
      id: 'ldc_000000000002',
      key: 'privacy_policy',
      names: { en: 'Privacy Policy' },
      system: true,
      requirement: 'acknowledge',
      current: null,
    });
  });

  it('serves the cache for 60 s and reads again after it expires or is cleared', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-05T10:00:00.000Z'));
      queueRead(1);
      expect((await getCurrentLegalVersions()).get('terms_of_service')?.current?.number).toBe(1);
      queueRead(2);
      vi.setSystemTime(new Date('2026-12-05T10:00:59.000Z'));
      expect((await getCurrentLegalVersions()).get('terms_of_service')?.current?.number).toBe(1);
      vi.setSystemTime(new Date('2026-12-05T10:01:00.000Z'));
      expect((await getCurrentLegalVersions()).get('terms_of_service')?.current?.number).toBe(2);
      queueRead(3);
      clearLegalVersionsCache();
      expect((await getCurrentLegalVersions()).get('terms_of_service')?.current?.number).toBe(3);
      queueRead(4);
      expect(
        (await getCurrentLegalVersions({ fresh: true })).get('terms_of_service')?.current?.number,
      ).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never caches a read that a clear overtook (LA-L2)', async () => {
    // The read starts, a publish clears the cache, then the old read returns.
    let release: (rows: unknown) => void = () => undefined;
    state.results.push(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const pending = getCurrentLegalVersions();
    await Promise.resolve();
    clearLegalVersionsCache();
    release([
      { id: 'ldc_1', key: 'terms_of_service', names: {}, system: true, requirement: 'accept' },
    ]);
    state.results.push([{ stamp: 1 }], [], []);
    await pending;
    // The next read goes to the database, not to the old state.
    queueRead(7);
    expect((await getCurrentLegalVersions()).get('terms_of_service')?.current?.number).toBe(7);
  });

  it('returns the stamp of the documents it read', async () => {
    state.results.push([], [{ stamp: 5 }], [], []);
    expect((await readLegalVersionsSnapshot({ fresh: true })).stamp).toBe(5);
    state.results.push([{ stamp: 6 }]);
    expect(await legalDocumentsStamp()).toBe(6);
  });

  it('throws a read error, so each caller picks its side', async () => {
    state.results = [new Error('database down')];
    await expect(getCurrentLegalVersions()).rejects.toThrow('database down');
  });
});
