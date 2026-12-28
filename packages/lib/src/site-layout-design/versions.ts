// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Versions of the stored element shapes. Every element carries `v`; reading
// runs the upgraders from its version to the current one, an element of a
// newer version is skipped with a reason (kept in the draft as it was), and
// writing refuses anything but a valid element of the current version.

import { SHAPE_FAULT } from './geometry.js';
import {
  ELEMENT_KINDS,
  ELEMENT_SCHEMAS,
  isElementKind,
  type DesignElement,
  type ElementKind,
} from './kinds.js';

/** The current stored version of each kind. Version 1 is the first one stored. */
export const CURRENT_VERSION: Readonly<Record<ElementKind, number>> = Object.fromEntries(
  ELEMENT_KINDS.map((k) => [k, 1]),
) as Record<ElementKind, number>;

/** Turns a stored element of version `from` into version `from + 1`. */
export type Upgrader = (raw: Record<string, unknown>) => Record<string, unknown>;
/** Per kind, the upgrader that leaves each older version. */
export type UpgraderChains = Partial<Record<ElementKind, Readonly<Record<number, Upgrader>>>>;

/** No stored shape has changed yet, so there is nothing to upgrade. */
export const UPGRADERS: UpgraderChains = {};

export type SkipReason =
  | 'not_object'
  | 'unknown_kind'
  | 'no_version'
  | 'newer_version'
  | 'no_upgrader'
  | 'invalid';

export type ReadResult =
  | { ok: true; element: DesignElement }
  | { ok: false; reason: SkipReason; detail: string; raw: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value != null && !Array.isArray(value);
}

function skip(reason: SkipReason, detail: string, raw: unknown): ReadResult {
  return { ok: false, reason, detail, raw };
}

/** Reads one stored element: upgrades it to the current version and validates it. */
export function readElement(
  raw: unknown,
  chains: UpgraderChains = UPGRADERS,
  current: Readonly<Record<ElementKind, number>> = CURRENT_VERSION,
): ReadResult {
  if (!isRecord(raw)) return skip('not_object', 'not an object', raw);
  const kind = raw['kind'];
  if (!isElementKind(kind)) return skip('unknown_kind', `unknown kind ${String(kind)}`, raw);
  const v = raw['v'];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    return skip('no_version', `${kind} has no version`, raw);
  }
  const target = current[kind];
  if (v > target)
    return skip('newer_version', `${kind} v${String(v)} is newer than v${String(target)}`, raw);
  let shape: Record<string, unknown> = raw;
  for (let from = v; from < target; from++) {
    const up = chains[kind]?.[from];
    if (up == null)
      return skip('no_upgrader', `${kind} has no upgrader from v${String(from)}`, raw);
    shape = { ...up(shape), v: from + 1 };
  }
  const parsed = ELEMENT_SCHEMAS[kind].safeParse(shape);
  if (!parsed.success) {
    return skip('invalid', `${kind}: ${parsed.error.issues[0]?.message ?? 'invalid'}`, raw);
  }
  return { ok: true, element: parsed.data };
}

/** Why an element cannot be stored, for the page to say in the user's language. */
export type ElementFault =
  | keyof typeof SHAPE_FAULT
  /** A point lies more than `MAX_COORD_M` from the site. */
  | 'tooFar'
  /** A side is longer than `MAX_SIZE_M`. */
  | 'tooLarge'
  /** More than `MAX_POINTS` corners. */
  | 'tooManyCorners'
  | 'other';

/** Why `ELEMENT_SCHEMAS` refuses an element. */
export function elementFault(element: unknown): ElementFault {
  if (!isRecord(element) || !isElementKind(element['kind'])) return 'other';
  const parsed = ELEMENT_SCHEMAS[element['kind']].safeParse(element);
  const issues = parsed.success ? [] : parsed.error.issues;
  // Two crossed halves can cancel each other's area out: the crossing is named first.
  for (const [fault, message] of Object.entries(SHAPE_FAULT)) {
    if (issues.some((i) => i.message === message)) return fault as keyof typeof SHAPE_FAULT;
  }
  const [issue] = issues;
  if (issue == null) return 'other';
  if (issue.path[0] !== 'geometry') return 'other';
  const at = issue.path.at(-1);
  if (at === 'x' || at === 'z') return 'tooFar';
  if (issue.code !== 'too_big') return 'other';
  return at === 'points' ? 'tooManyCorners' : 'tooLarge';
}

export type WriteResult = { ok: true; element: DesignElement } | { ok: false; detail: string };

/** Checks an element before it is stored: a known kind at its current version, valid. */
export function checkElementForWrite(
  element: unknown,
  current: Readonly<Record<ElementKind, number>> = CURRENT_VERSION,
): WriteResult {
  if (!isRecord(element) || !isElementKind(element['kind'])) {
    return { ok: false, detail: 'unknown kind' };
  }
  const kind = element['kind'];
  if (element['v'] !== current[kind]) {
    return { ok: false, detail: `${kind} must be stored at v${String(current[kind])}` };
  }
  const parsed = ELEMENT_SCHEMAS[kind].safeParse(element);
  if (!parsed.success) return { ok: false, detail: parsed.error.issues[0]?.message ?? 'invalid' };
  return { ok: true, element: parsed.data };
}

/** Reads a list of stored elements: the readable ones, and every skipped one with its reason. */
export function readElements(
  raws: readonly unknown[],
  chains: UpgraderChains = UPGRADERS,
): { elements: DesignElement[]; skipped: Array<Extract<ReadResult, { ok: false }>> } {
  const elements: DesignElement[] = [];
  const skipped: Array<Extract<ReadResult, { ok: false }>> = [];
  for (const raw of raws) {
    const r = readElement(raw, chains);
    if (r.ok) elements.push(r.element);
    else skipped.push(r);
  }
  return { elements, skipped };
}
