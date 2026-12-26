// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  exportDraft,
  importDraft,
  deleteDraft,
  indexedDbStorage,
  memoryStorage,
  newDraft,
  saveDraft,
  storedDraft,
  userStorage,
  type DraftStorage,
} from '../draft-store';
import { savePlanImage } from '../plan-store';
import { DESIGNER_DB_NAME, clearDesignerBrowserData } from '../designer-browser-data';
import { readDraft } from '@evtivity/lib/site-layout-design';
import { convertGenerated } from '@evtivity/lib/site-layout-generate';
import { designTemplate, type TemplateCounts } from '@evtivity/lib/site-layout-generate';
import { DESIGN_SITE_TYPES, type DesignSiteType } from '@evtivity/lib/site-layout-design';
import { fixtureInputs, type FixtureSite } from './helpers/fixture-site';
import type { LayoutStation } from '../../StationCard';
import harbor from './fixtures/harbor-point.json';

const fixture = harbor as unknown as FixtureSite;
const generate = () => {
  const { stations, settings } = fixtureInputs(fixture);
  return convertGenerated(stations, settings).floors;
};
const NOW = new Date('2026-12-09T12:00:00Z');

const templates = import.meta.glob<{
  name: string;
  designType: DesignSiteType;
  counts: TemplateCounts;
  stations: LayoutStation[];
}>('./fixtures/templates/*.json', { import: 'default', eager: true });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('local drafts', () => {
  const fresh = () => newDraft('harbor-point', generate(), NOW);
  const reload = async (storage: DraftStorage) =>
    readDraft(await storedDraft(storage, 'harbor-point'));

  it('holds nothing for a site without kept changes', async () => {
    expect(await storedDraft(memoryStorage(), 'harbor-point')).toBeNull();
  });

  it('keeps a saved draft across a reload', async () => {
    const storage = memoryStorage();
    const floor = fresh().floors[0];
    if (floor == null) throw new Error('no floor');
    const edited = {
      ...fresh(),
      baseRevision: 3,
      floors: [{ ...floor, name: 'Street Level', elements: floor.elements.slice(1) }],
    };
    await saveDraft(storage, edited, [], NOW);
    expect(await reload(storage)).toEqual({
      ok: true,
      draft: { ...edited, savedAt: NOW.toISOString() },
      skipped: [],
    });
  });

  it('gives the same draft after Export then Import', () => {
    const draft = fresh();
    const back = importDraft(exportDraft(draft), 'harbor-point');
    expect(back).toEqual({ ok: true, draft, skipped: [] });
  });

  it('refuses an Import of another site or of a broken file', () => {
    expect(importDraft('{', 'harbor-point')).toMatchObject({ ok: false });
    expect(importDraft('{"v":1}', 'harbor-point')).toMatchObject({ ok: false });
    expect(importDraft(exportDraft(fresh()), 'other-site')).toMatchObject({ ok: false });
  });

  it('drops the kept draft', async () => {
    const storage = memoryStorage();
    await saveDraft(storage, fresh());
    await deleteDraft(storage, 'harbor-point');
    expect(await storedDraft(storage, 'harbor-point')).toBeNull();
  });

  it('keeps an element of a newer version in the draft it cannot read', async () => {
    const storage = memoryStorage();
    const draft = fresh();
    const floor = draft.floors[0];
    if (floor == null) throw new Error('no floor');
    const newer = { id: 'future-1', kind: 'parking_space', v: 2, geometry: { type: 'future' } };
    await storage.set('draft:harbor-point', {
      ...JSON.parse(exportDraft(draft)),
      floors: [{ ...JSON.parse(JSON.stringify(floor)), elements: [...floor.elements, newer] }],
    });
    const loaded = await reload(storage);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.skipped).toMatchObject([
      { reason: 'newer_version', floorId: floor.id, raw: newer },
    ]);
    await saveDraft(storage, loaded.draft, loaded.skipped, NOW);
    const raw = (await storage.get('draft:harbor-point')) as {
      floors: Array<{ elements: unknown[] }>;
    };
    expect(raw.floors[0]?.elements).toContainEqual(newer);
  });

  it('reads nothing when the browser storage fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken: DraftStorage = {
      get: () => Promise.reject(new Error('blocked')),
      set: () => Promise.reject(new Error('blocked')),
      delete: () => Promise.reject(new Error('blocked')),
    };
    expect(await storedDraft(broken, 'harbor-point')).toBeNull();
    expect(warn).toHaveBeenCalled();
    await expect(indexedDbStorage(null).get('x')).rejects.toThrow('IndexedDB is not available');
  });
});

describe('drafts per user', () => {
  it('keys drafts and floor plan pictures by user and site', async () => {
    const base = memoryStorage();
    const ada = userStorage(base, 'usr_ada');
    const bob = userStorage(base, 'usr_bob');
    await saveDraft(ada, newDraft('site:sit_1', generate(), NOW));
    await savePlanImage(ada, 'plan_1', new Blob(['png']));

    expect(await base.get('usr_ada:draft:site:sit_1')).not.toBeUndefined();
    // jsdom's structuredClone drops the Blob's bytes: check where it is kept, not its type.
    expect(await base.get('usr_ada:plan:plan_1')).not.toBeUndefined();
    expect(await base.get('plan:plan_1')).toBeUndefined();
    expect(readDraft(await storedDraft(ada, 'site:sit_1')).ok).toBe(true);
    // Another user on the same browser opens neither.
    expect(await storedDraft(bob, 'site:sit_1')).toBeNull();
    expect(await bob.get('plan:plan_1')).toBeUndefined();
  });

  it('sign-out deletes the designer database', async () => {
    const request = {} as IDBOpenDBRequest;
    const deleteDatabase = vi.fn(() => {
      queueMicrotask(() => {
        request.onsuccess?.call(request, new Event('success'));
      });
      return request;
    });
    await clearDesignerBrowserData({ deleteDatabase } as unknown as IDBFactory);
    expect(deleteDatabase).toHaveBeenCalledWith(DESIGNER_DB_NAME);
    expect(DESIGNER_DB_NAME).toBe('evtivity-layout-designer');
  });

  it('clearing fails open without IndexedDB or when the delete fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await clearDesignerBrowserData(null);
    const failing = {
      deleteDatabase: () => {
        throw new Error('blocked');
      },
    } as unknown as IDBFactory;
    await clearDesignerBrowserData(failing);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('hand-made fixtures of the new site types', () => {
  it('has one fixture per new type', () => {
    expect(
      Object.values(templates)
        .map((t) => t.designType)
        .sort(),
    ).toEqual([...DESIGN_SITE_TYPES].sort());
  });

  it.each(Object.values(templates))('$name gives every EVSE a space', (t) => {
    const { floors, report } = designTemplate(t.designType, t.counts, t.stations);
    expect(report).toEqual([]);
    const links = floors.flatMap((f) => f.evseSpaces);
    expect(links).toHaveLength(t.stations.reduce((n, s) => n + s.evses.length, 0));
  });
});
