// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The browser draft of one site: its design plus the browser fields. Reading
// never throws: an unreadable element is skipped with its reason (the page
// shows it), an unreadable draft is refused with a reason, and the caller
// falls back to the generated drawing.

import { z } from 'zod';
import {
  DESIGN_VERSION,
  designFields,
  readStoredFloors,
  withSkippedElements,
  type SiteLayoutDesign,
  type SkippedElement,
} from './design.js';

export const DRAFT_VERSION = DESIGN_VERSION;

const storedDraftSchema = z.strictObject({
  ...designFields,
  siteKey: z.string().min(1).max(128),
  savedAt: z.string().min(1),
  /** The server revision the draft started from (absent in drafts saved before it). */
  baseRevision: z.number().int().min(0).optional(),
});

export interface DesignDraft extends SiteLayoutDesign {
  /** The site the draft belongs to. */
  siteKey: string;
  savedAt: string;
  /** The server revision the draft started from. */
  baseRevision?: number | undefined;
}

export type DraftReadResult =
  | { ok: true; draft: DesignDraft; skipped: SkippedElement[] }
  | { ok: false; reason: string };

/** Reads a stored or imported draft: its floors, and each element it can read. */
export function readDraft(raw: unknown): DraftReadResult {
  const parsed = storedDraftSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: parsed.error.issues[0]?.message ?? 'not a site layout draft' };
  }
  const read = readStoredFloors(parsed.data.floors);
  if (read == null) return { ok: false, reason: 'two floors share an id' };
  return { ok: true, draft: { ...parsed.data, floors: read.floors }, skipped: read.skipped };
}

/**
 * The draft as JSON for Export; elements skipped on read go back in as they
 * were, so a newer element is never dropped from the draft.
 */
export function draftToJson(draft: DesignDraft, skipped: readonly SkippedElement[] = []): string {
  return JSON.stringify(withSkippedElements(draft, skipped));
}
