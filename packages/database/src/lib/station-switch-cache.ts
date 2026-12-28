// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

const TTL_MS = 60_000;
/** A read that keeps meeting invalidations answers its last value, stored by none. */
const MAX_READS = 3;

/**
 * A switch (on or off) per key, cached 60 s in this process. A change clears
 * it here and, over `cache_invalidate`, in every other process that reads it.
 *
 * A read that began before a clear may carry the value from before the change:
 * it is never stored, and the read runs again. After a failed read the cached
 * value holds, else `false`; a value from before a clear never does.
 */
export class StationSwitchCache {
  private readonly entries = new Map<string, { value: boolean; expiresAt: number }>();
  private generation = 0;

  clear(): void {
    this.generation += 1;
    this.entries.clear();
  }

  async read(
    key: string,
    load: () => Promise<boolean>,
    onError: (err: unknown) => void,
  ): Promise<boolean> {
    const cached = this.entries.get(key);
    if (cached != null && cached.expiresAt > Date.now()) return cached.value;
    try {
      let value = false;
      for (let reads = 0; reads < MAX_READS; reads++) {
        const generation = this.generation;
        const startedAt = Date.now();
        value = await load();
        if (generation === this.generation) {
          this.entries.set(key, { value, expiresAt: startedAt + TTL_MS });
          break;
        }
      }
      return value;
    } catch (err) {
      onError(err);
      return this.entries.get(key)?.value ?? false;
    }
  }
}
