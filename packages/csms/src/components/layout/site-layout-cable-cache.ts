// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Remembers the route of each plugged cable. Laying one (its spare length in
// turns on the hook, clear of itself, the car and the guards) takes about a
// tenth of a second, and the scene is built again on every live status change
// and every edit, so an unchanged cable is laid once. The key is every input
// of the calculation, never the station: a moved car or charger, another
// connector or another ground is another key, so an old cable never shows.

/** A function a cable's route reads, with a `key` that names everything its answers depend on. */
export interface KeyedFunction {
  readonly key?: string;
}

/** The most cables kept (derived: 300 charging cars with a few holsters compared each); the longest unused goes first. */
export const CABLE_CACHE_MAX = 2000;

const cables = new Map<string, unknown>();

/**
 * What `lay` answers, remembered by `kind`, `inputs` and `functions`. `inputs`
 * holds every plain value `lay` reads, `functions` every function it calls
 * (the ground, what blocks the cable). One without a `key` could answer
 * anything: such a cable is laid each time. The answer is shared between
 * callers, so nobody changes it.
 */
export function cachedCable<T>(
  kind: string,
  inputs: Readonly<Record<string, unknown>>,
  functions: readonly KeyedFunction[],
  lay: () => T,
): T {
  if (functions.some((f) => f.key == null)) return lay();
  const key = JSON.stringify([kind, inputs, functions.map((f) => f.key)]);
  if (cables.has(key)) {
    const known = cables.get(key) as T;
    // Used again: the last to go.
    cables.delete(key);
    cables.set(key, known);
    return known;
  }
  const laid = lay();
  cables.set(key, laid);
  if (cables.size > CABLE_CACHE_MAX) {
    const oldest = cables.keys().next().value;
    if (oldest !== undefined) cables.delete(oldest);
  }
  return laid;
}
