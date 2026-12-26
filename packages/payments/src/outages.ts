// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Calls without an answer in a row after which a run leaves a provider alone. */
export const NO_ANSWER_LIMIT = 3;

/**
 * The providers that do not answer in this run, each counted on its own: an
 * outage of one never keeps the payments of another waiting. What counts as no
 * answer is decided by `isNoAnswer` (provider-failure.ts).
 */
export class Outages {
  private readonly missed = new Map<string, number>();

  isDown(provider: string | null): boolean {
    return (this.missed.get(provider ?? '') ?? 0) >= NO_ANSWER_LIMIT;
  }

  /** The providers to leave alone, for a query that picks the next payments. */
  down(): string[] {
    return [...this.missed.keys()].filter((provider) => this.isDown(provider));
  }

  record(provider: string | null, answered: boolean): void {
    const key = provider ?? '';
    this.missed.set(key, answered ? 0 : (this.missed.get(key) ?? 0) + 1);
  }
}
