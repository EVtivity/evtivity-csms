// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { initialEditorState, reduceEditor, type Action, type EditorState } from '../tools';
import {
  HISTORY_LIMIT,
  MERGE_WINDOW_MS,
  emptyHistory,
  recordChange,
  redo,
  undo,
  type Draft,
} from '../history';

function run(state: EditorState, ...actions: Action[]) {
  let s = state;
  const commits = [];
  for (const a of actions) {
    const r = reduceEditor(s, a);
    s = r.state;
    if (r.commit != null) commits.push(r.commit);
  }
  return { state: s, commits };
}

const p = (x: number, z: number) => ({ x, z });

describe('editor gestures', () => {
  const start = initialEditorState('ground');

  it('arming one tool disarms the other', () => {
    const { state } = run(start, { type: 'arm', tool: 'pillar' }, { type: 'arm', tool: 'lane' });
    expect(state.tool).toBe('lane');
  });

  it('commits one move at the end of a drag, never on pointer moves', () => {
    const s1 = reduceEditor(start, { type: 'begin-drag', ids: ['a'], at: p(0, 0) });
    const s2 = reduceEditor(s1.state, { type: 'update', at: p(1, 0) });
    const s3 = reduceEditor(s2.state, { type: 'update', at: p(2, 3) });
    expect([s1.commit, s2.commit, s3.commit]).toEqual([null, null, null]);
    const end = reduceEditor(s3.state, { type: 'end' });
    expect(end.commit).toEqual({ type: 'move', ids: ['a'], dx: 2, dz: 3 });
    expect(end.state.gesture).toEqual({ type: 'idle' });
  });

  it('commits nothing for a gesture that changes nothing', () => {
    const { commits } = run(
      start,
      { type: 'begin-drag', ids: ['a'], at: p(1, 1) },
      { type: 'update', at: p(4, 4) },
      { type: 'update', at: p(1, 1) },
      { type: 'end' },
      { type: 'begin-rotate', ids: ['a'], center: p(0, 0), deg: 10 },
      { type: 'end' },
      { type: 'begin-handle', id: 'a', handle: 2, at: p(3, 3) },
      { type: 'end' },
    );
    expect(commits).toEqual([]);
  });

  it('refuses every gesture on a station, unit or EVSE', () => {
    const locked = reduceEditor(start, { type: 'set-locked', ids: ['sta-1', 'evse-1'] }).state;
    expect(
      reduceEditor(locked, { type: 'begin-drag', ids: ['a', 'sta-1'], at: p(0, 0) }),
    ).toMatchObject({
      refused: 'locked',
      state: { gesture: { type: 'idle' } },
    });
    expect(
      reduceEditor(locked, { type: 'begin-handle', id: 'evse-1', handle: 0, at: p(0, 0) }).refused,
    ).toBe('locked');
    expect(
      reduceEditor(locked, { type: 'begin-rotate', ids: ['sta-1'], center: p(0, 0), deg: 0 })
        .refused,
    ).toBe('locked');
  });

  it('draws a polygon only with three points', () => {
    const two = run(
      start,
      { type: 'begin-draw', kind: 'paved_area', at: p(0, 0) },
      { type: 'add-point', at: p(5, 0) },
      { type: 'end' },
    );
    expect(two.commits).toEqual([]);
    const three = run(
      start,
      { type: 'begin-draw', kind: 'paved_area', at: p(0, 0) },
      { type: 'update', at: p(4, 0) },
      { type: 'add-point', at: p(5, 0) },
      { type: 'add-point', at: p(5, 5) },
      { type: 'end' },
    );
    expect(three.commits).toEqual([
      { type: 'draw', kind: 'paved_area', points: [p(0, 0), p(5, 0), p(5, 5)] },
    ]);
  });

  it('collects the calibration points of each mode and stays armed until they are complete', () => {
    const fit = run(
      start,
      { type: 'arm', tool: 'calibrate_fit' },
      { type: 'calibration-image-point', at: { x: 0, y: 0 } },
      { type: 'calibration-image-point', at: { x: 100, y: 0 } },
      { type: 'end' },
    );
    expect(fit.commits).toEqual([]);
    expect(fit.state.gesture.type).toBe('calibrating');
    const done = run(
      fit.state,
      { type: 'calibration-site-point', at: p(0, 0) },
      { type: 'calibration-site-point', at: p(10, 0) },
      { type: 'end' },
    );
    expect(done.commits).toEqual([
      {
        type: 'calibrate',
        mode: 'fit',
        imagePoints: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
        sitePoints: [p(0, 0), p(10, 0)],
      },
    ]);
    expect(done.state.tool).toBeNull();
    const scale = run(start, { type: 'arm', tool: 'calibrate_scale' });
    expect(reduceEditor(scale.state, { type: 'calibration-site-point', at: p(0, 0) }).refused).toBe(
      'no-gesture',
    );
  });

  it('resets the tool, selection and calibration points on a floor switch, keeping the locks', () => {
    const { state } = run(
      start,
      { type: 'set-locked', ids: ['sta-1'] },
      { type: 'select', ids: ['a', 'a', 'b'] },
      { type: 'arm', tool: 'calibrate_scale' },
      { type: 'calibration-image-point', at: { x: 1, y: 1 } },
      { type: 'switch-floor', floorId: 'level-1' },
    );
    expect(state).toMatchObject({
      floorId: 'level-1',
      tool: null,
      selection: [],
      gesture: { type: 'idle' },
    });
    expect(state.locked.has('sta-1')).toBe(true);
  });

  it('cancel drops the gesture without a commit', () => {
    const r = run(
      start,
      { type: 'begin-box', at: p(0, 0) },
      { type: 'update', at: p(5, 5) },
      { type: 'cancel' },
    );
    expect(r.commits).toEqual([]);
    expect(r.state.gesture).toEqual({ type: 'idle' });
  });
});

describe('history', () => {
  const a = { x: 1 };
  const b = { x: 2 };
  const opts = (at: number, mergeKey?: string) => ({
    selectionBefore: ['a'],
    selectionAfter: ['a', 'c'],
    at,
    ...(mergeKey != null ? { mergeKey } : {}),
  });

  it('pushes one step per change, none for no change, and undoes and redoes it', () => {
    const d0: Draft<{ x: number }> = { a };
    const d1 = { a: b, c: a };
    let h = recordChange(emptyHistory(), d0, d0, opts(0));
    expect(h.past).toHaveLength(0);
    h = recordChange(h, d0, d1, opts(0));
    expect(h.past).toHaveLength(1);
    const u = undo(h, d1);
    expect(u?.draft).toEqual(d0);
    expect(u?.selection).toEqual(['a']);
    const r = redo(u!.history, u!.draft);
    expect(r?.draft).toEqual(d1);
    expect(r?.selection).toEqual(['a', 'c']);
    expect(undo(emptyHistory(), d0)).toBeNull();
    expect(redo(emptyHistory(), d0)).toBeNull();
  });

  it('drops selected ids the restored draft no longer holds', () => {
    const h = recordChange(emptyHistory(), { a }, { a, c: b }, opts(0));
    const u = undo(h, { a, c: b });
    // selectionBefore is ['a']; redo's ['a', 'c'] keeps c because it exists again.
    expect(u?.selection).toEqual(['a']);
    const added = recordChange(
      emptyHistory(),
      {},
      { c: b },
      {
        selectionBefore: ['c'],
        selectionAfter: ['c'],
        at: 0,
      },
    );
    expect(undo(added, { c: b })?.selection).toEqual([]);
  });

  it('joins typing in one field within the merge window into one step', () => {
    let h = recordChange(emptyHistory(), { a }, { a: { x: 3 } }, opts(0, 'a.label'));
    h = recordChange(h, { a: { x: 3 } }, { a: { x: 4 } }, opts(MERGE_WINDOW_MS, 'a.label'));
    expect(h.past).toHaveLength(1);
    expect(undo(h, { a: { x: 4 } })?.draft).toEqual({ a });
    h = recordChange(h, { a: { x: 4 } }, { a: { x: 5 } }, opts(2 * MERGE_WINDOW_MS + 1, 'a.label'));
    expect(h.past).toHaveLength(2);
  });

  it('clears redo on a new change and keeps at most the limit', () => {
    let h = emptyHistory<{ x: number }>();
    let d: Draft<{ x: number }> = { a: { x: 0 } };
    for (let i = 1; i <= HISTORY_LIMIT + 5; i++) {
      const next = { a: { x: i } };
      h = recordChange(h, d, next, opts(i * 10_000));
      d = next;
    }
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    const u = undo(h, d)!;
    expect(u.history.future).toHaveLength(1);
    const again = recordChange(u.history, u.draft, { a: { x: -1 } }, opts(1e9));
    expect(again.future).toHaveLength(0);
  });
});
