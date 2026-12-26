// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { ELEMENT_KINDS, type ElementKind } from '../../site-layout-design/kinds.js';
import {
  CURRENT_VERSION,
  checkElementForWrite,
  readElement,
  readElements,
  type UpgraderChains,
} from '../../site-layout-design/versions.js';
import { readFileSync } from 'node:fs';

const stored = JSON.parse(
  readFileSync(new URL('../fixtures/site-layout-design/elements-v1.json', import.meta.url), 'utf8'),
) as unknown[];

const fixtures = stored as Array<Record<string, unknown>>;
const space = (): Record<string, unknown> =>
  structuredClone(fixtures.find((e) => e['kind'] === 'parking_space') ?? {});

/** A version 0 of the parking space kept its number as `number`; v1 calls it `spaceNumber`. */
const V0_SPACE = {
  id: 'old-1',
  kind: 'parking_space',
  v: 0,
  geometry: { type: 'rect', center: { x: 1, z: 2 }, widthM: 2.6, depthM: 5.5, angleDeg: 0 },
  stallAngle: 90,
  number: '7',
};
const CHAINS: UpgraderChains = {
  parking_space: {
    0: ({ number, ...rest }) => ({ ...rest, ...(number != null ? { spaceNumber: number } : {}) }),
  },
};

describe('element versions', () => {
  it('stores every kind at version 1', () => {
    for (const k of ELEMENT_KINDS) expect(CURRENT_VERSION[k]).toBe(1);
  });

  it('keeps loading every stored v1 element', () => {
    const { elements, skipped } = readElements(fixtures);
    expect(skipped).toEqual([]);
    expect(elements).toHaveLength(fixtures.length);
    expect(elements).toEqual(fixtures);
  });

  it('reads a v0 element as the current version through its upgrader', () => {
    const r = readElement(V0_SPACE, CHAINS);
    expect(r).toEqual({
      ok: true,
      element: {
        id: 'old-1',
        kind: 'parking_space',
        v: 1,
        geometry: V0_SPACE.geometry,
        stallAngle: 90,
        spaceNumber: '7',
      },
    });
  });

  it('skips an older version without an upgrader', () => {
    const r = readElement(V0_SPACE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('no_upgrader');
  });

  it('skips a newer version and keeps it for the draft', () => {
    const newer = { ...space(), v: 2 };
    const r = readElement(newer);
    expect(r).toMatchObject({ ok: false, reason: 'newer_version', raw: newer });
  });

  it('skips unreadable input with a reason, never throws', () => {
    expect(readElement(null)).toMatchObject({ ok: false, reason: 'not_object' });
    expect(readElement([1])).toMatchObject({ ok: false, reason: 'not_object' });
    expect(readElement({ ...space(), kind: 'helipad' })).toMatchObject({
      ok: false,
      reason: 'unknown_kind',
    });
    expect(readElement({ ...space(), v: undefined })).toMatchObject({
      ok: false,
      reason: 'no_version',
    });
    expect(readElement({ ...space(), stallAngle: 12 })).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
  });

  it('returns the skipped elements next to the readable ones', () => {
    const { elements, skipped } = readElements([space(), { ...space(), v: 9 }]);
    expect(elements).toHaveLength(1);
    expect(skipped.map((s) => s.reason)).toEqual(['newer_version']);
  });

  it('writes only a valid element of the current version', () => {
    expect(checkElementForWrite(space()).ok).toBe(true);
    expect(checkElementForWrite({ ...space(), v: 2 })).toMatchObject({ ok: false });
    expect(checkElementForWrite({ ...space(), v: 0 })).toMatchObject({ ok: false });
    expect(checkElementForWrite({ ...space(), extra: true })).toMatchObject({ ok: false });
    expect(checkElementForWrite({ kind: 'helipad' })).toMatchObject({ ok: false });
  });

  it('refuses on write what a newer reader would store', () => {
    const current = { ...CURRENT_VERSION, parking_space: 2 } as Record<ElementKind, number>;
    expect(checkElementForWrite({ ...space(), v: 2 }, current).ok).toBe(true);
    expect(checkElementForWrite({ ...space(), v: 2 }).ok).toBe(false);
  });
});
