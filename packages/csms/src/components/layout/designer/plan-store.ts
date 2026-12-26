// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The pictures of imported floor plans not saved to the server yet, kept in
// the browser beside the drafts (the same storage), one per image key.

import type { DraftStorage } from './draft-store';

const planKey = (imageKey: string): string => `plan:${imageKey}`;

/** A new key for a plan picture. */
export function newPlanImageKey(): string {
  return `plan_${crypto.randomUUID().replaceAll('-', '')}`;
}

export async function savePlanImage(
  storage: DraftStorage,
  imageKey: string,
  blob: Blob,
): Promise<void> {
  await storage.set(planKey(imageKey), blob);
}

/** The picture of a plan, or null when this browser does not hold it. */
export async function loadPlanImage(storage: DraftStorage, imageKey: string): Promise<Blob | null> {
  const value = await storage.get(planKey(imageKey));
  return value instanceof Blob ? value : null;
}

export async function deletePlanImage(storage: DraftStorage, imageKey: string): Promise<void> {
  await storage.delete(planKey(imageKey));
}
