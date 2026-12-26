// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  designToStored,
  type DesignDraft,
  type DesignFloor,
} from '@evtivity/lib/site-layout-design';
import { convertGenerated } from '@evtivity/lib/site-layout-generate';
import { fixtureInputs, type FixtureSite } from './helpers/fixture-site';
import { emptyHistory, recordChange } from '../history';
import {
  documentForSave,
  historyWithPlanKeys,
  isServerPlanKey,
  localPlanKeys,
  openingDraft,
  withPlanKeys,
} from '../design-open';
import harbor from './fixtures/harbor-point.json';

const fixture = harbor as unknown as FixtureSite;
const generate = (): DesignFloor[] => {
  const { stations, settings } = fixtureInputs(fixture);
  return convertGenerated(stations, settings).floors;
};
const NOW = new Date('2026-12-17T12:00:00Z');
const SITE = 'site:sit_1';
const PLAN_ID = 'sfp_6f1c2b8e3d4a';
const NEWER = { id: 'future-1', kind: 'parking_space', v: 99, geometry: { type: 'future' } };

/** A stored design: the generated floors, the first renamed, with a newer element kept. */
function serverDocument(name = 'Ground'): Record<string, unknown> {
  const floors = generate();
  const first = floors[0];
  if (first == null) throw new Error('no floor');
  const stored = designToStored({ v: 1, floors: [{ ...first, name }, ...floors.slice(1)] });
  const [f0, ...rest] = stored.floors;
  if (f0 == null) throw new Error('no floor');
  return { ...stored, floors: [{ ...f0, elements: [...f0.elements, NEWER] }, ...rest] };
}

function browserDraft(base: number | undefined, name: string): Record<string, unknown> {
  const doc = serverDocument(name);
  return { ...doc, siteKey: SITE, savedAt: '2026-12-17T11:00:00Z', baseRevision: base };
}

const docOf = (opened: { draft: DesignDraft; skipped: Parameters<typeof documentForSave>[1] }) =>
  canonicalJson(documentForSave(opened.draft, opened.skipped));

describe('openingDraft', () => {
  it('opens the generated drawing on revision 0 when the site has no design', () => {
    const opened = openingDraft({ revision: 0, document: null }, null, SITE, generate, NOW);
    expect(opened).toMatchObject({
      dirty: false,
      discardBrowser: false,
      older: null,
      warning: null,
    });
    expect(opened.draft).toEqual({
      v: 1,
      siteKey: SITE,
      savedAt: NOW.toISOString(),
      baseRevision: 0,
      floors: generate(),
    });
  });

  it('opens the server design, keeping the elements it cannot read for the save', () => {
    const doc = serverDocument();
    const opened = openingDraft({ revision: 3, document: doc }, null, SITE, generate, NOW);
    expect(opened.dirty).toBe(false);
    expect(opened.draft.baseRevision).toBe(3);
    expect(opened.skipped).toMatchObject([{ reason: 'newer_version', raw: NEWER }]);
    expect(docOf(opened)).toBe(canonicalJson(doc));
  });

  it('opens the unsaved changes of the same revision as dirty', () => {
    const opened = openingDraft(
      { revision: 3, document: serverDocument() },
      browserDraft(3, 'Changed'),
      SITE,
      generate,
      NOW,
    );
    expect(opened).toMatchObject({ dirty: true, discardBrowser: false, older: null });
    expect(opened.draft.floors[0]?.name).toBe('Changed');
    expect(opened.draft.baseRevision).toBe(3);
  });

  it('opens the server design and keeps changes made on an older revision beside it', () => {
    const opened = openingDraft(
      { revision: 4, document: serverDocument() },
      browserDraft(3, 'Changed'),
      SITE,
      generate,
      NOW,
    );
    expect(opened).toMatchObject({ dirty: false, discardBrowser: false });
    expect(opened.draft.floors[0]?.name).toBe('Ground');
    expect(opened.draft.baseRevision).toBe(4);
    // Opened by the user they save over revision 4, nothing of them lost.
    expect(opened.older?.draft.floors[0]?.name).toBe('Changed');
    expect(opened.older?.draft.baseRevision).toBe(4);
    expect(opened.older?.skipped).toMatchObject([{ raw: NEWER }]);
  });

  it('keeps the changes of a draft from before revisions were recorded', () => {
    const opened = openingDraft(
      { revision: 0, document: null },
      browserDraft(undefined, 'Changed'),
      SITE,
      generate,
      NOW,
    );
    expect(opened).toMatchObject({ dirty: false, discardBrowser: false });
    expect(opened.older?.draft.floors[0]?.name).toBe('Changed');
  });

  it('drops a draft equal to the server design without a notice', () => {
    const opened = openingDraft(
      { revision: 3, document: serverDocument() },
      browserDraft(3, 'Ground'),
      SITE,
      generate,
      NOW,
    );
    expect(opened).toMatchObject({ dirty: false, discardBrowser: true, older: null });
  });

  it('opens changes to a site without a design on revision 0', () => {
    const floors = generate();
    const first = floors[0];
    if (first == null) throw new Error('no floor');
    const browser = {
      v: 1,
      siteKey: SITE,
      savedAt: 'x',
      baseRevision: 0,
      floors: JSON.parse(
        JSON.stringify([{ ...first, name: 'Mine' }, ...floors.slice(1)]),
      ) as unknown,
    };
    const opened = openingDraft({ revision: 0, document: null }, browser, SITE, generate, NOW);
    expect(opened.dirty).toBe(true);
    expect(opened.draft.floors[0]?.name).toBe('Mine');
  });

  it('drops an unreadable draft or one of another site without a notice', () => {
    const server = { revision: 3, document: serverDocument() };
    for (const browser of [{ v: 99 }, { ...browserDraft(3, 'Changed'), siteKey: 'site:other' }]) {
      expect(openingDraft(server, browser, SITE, generate, NOW)).toMatchObject({
        dirty: false,
        discardBrowser: true,
        older: null,
      });
    }
  });

  it('opens the generated drawing with a warning when the server design is unreadable', () => {
    const opened = openingDraft({ revision: 2, document: { v: 7 } }, null, SITE, generate, NOW);
    expect(opened.warning).not.toBeNull();
    expect(opened.draft.floors).toEqual(generate());
    expect(opened.draft.baseRevision).toBe(2);
  });
});

describe('documentForSave', () => {
  it('drops the browser fields and puts the skipped elements back', () => {
    const opened = openingDraft(
      { revision: 3, document: serverDocument() },
      null,
      SITE,
      generate,
      NOW,
    );
    const doc = documentForSave(opened.draft, opened.skipped);
    expect(doc).not.toHaveProperty('siteKey');
    expect(doc).not.toHaveProperty('savedAt');
    expect(doc).not.toHaveProperty('baseRevision');
    expect(doc.floors[0]?.elements).toContainEqual(NEWER);
  });
});

describe('plan keys', () => {
  const withPlans = (keys: Array<string | null>): DesignDraft => {
    const floors = generate();
    const first = floors[0];
    if (first == null) throw new Error('no floor');
    return {
      v: 1,
      siteKey: SITE,
      savedAt: 'x',
      floors: keys.map((k, i) => ({
        ...first,
        id: `f${String(i)}`,
        plan:
          k == null
            ? null
            : {
                imageKey: k,
                widthPx: 10,
                heightPx: 10,
                calibration: null,
                opacity: 1,
                locked: false,
              },
      })),
    };
  };

  it('tells server plan ids from keys only this browser holds', () => {
    expect(isServerPlanKey(PLAN_ID)).toBe(true);
    expect(isServerPlanKey('plan_6f1c2b8e3d4a4f5b9c6d7e8f9a0b1c2d')).toBe(false);
    // Browser keys are plan_ and 32 hex digits; a server id never takes that form.
    expect(isServerPlanKey('plan_6f1c2b8e3d4a')).toBe(false);
    expect(isServerPlanKey('6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d')).toBe(false);
    expect(isServerPlanKey('SFP_6F1C2B8E3D4A')).toBe(false);
    expect(isServerPlanKey('sfp_6f1c2b8e3d4a0')).toBe(false);
    expect(localPlanKeys(withPlans(['plan_a', PLAN_ID, null, 'plan_a', 'plan_b']))).toEqual([
      'plan_a',
      'plan_b',
    ]);
  });

  it('replaces mapped keys and keeps the draft when nothing maps', () => {
    const draft = withPlans(['plan_a', PLAN_ID]);
    const next = withPlanKeys(draft, new Map([['plan_a', 'new-id']]));
    expect(next.floors.map((f) => f.plan?.imageKey)).toEqual(['new-id', PLAN_ID]);
    expect(withPlanKeys(draft, new Map([['plan_z', 'x']]))).toBe(draft);
  });

  it('replaces the keys in every undo step', () => {
    const before = withPlans([null]);
    const after = withPlans(['plan_a']);
    const history = recordChange(
      emptyHistory<DesignDraft>(),
      { draft: before },
      { draft: after },
      { selectionBefore: [], selectionAfter: [], at: 0 },
    );
    const mapped = historyWithPlanKeys(history, new Map([['plan_a', PLAN_ID]]));
    expect(mapped.past[0]?.patch['draft']?.floors[0]?.plan?.imageKey).toBe(PLAN_ID);
    expect(historyWithPlanKeys(history, new Map())).toBe(history);
  });
});
