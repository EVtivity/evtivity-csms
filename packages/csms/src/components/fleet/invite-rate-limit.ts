// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ApiError } from '@/lib/api';

export type InviteRateLimit = 'address' | 'user' | 'fleet';

export interface InviteRateLimitDetails {
  limit: InviteRateLimit;
  max: number;
  /** When the limit lets the next invitation through. */
  freeAt: Date;
}

const LIMITS: readonly InviteRateLimit[] = ['address', 'user', 'fleet'];

/** The limit a 429 FLEET_INVITATION_RATE_LIMITED reply names, or null for any other error. */
export function inviteRateLimitDetails(
  err: unknown,
  now: Date = new Date(),
): InviteRateLimitDetails | null {
  if (!(err instanceof ApiError) || err.status !== 429) return null;
  const body = err.body as { code?: unknown; details?: unknown } | null;
  if (body?.code !== 'FLEET_INVITATION_RATE_LIMITED') return null;
  const details = body.details as
    | { limit?: unknown; max?: unknown; retryAfterSeconds?: unknown }
    | null
    | undefined;
  const limit = LIMITS.find((l) => l === details?.limit);
  const max = details?.max;
  const seconds = details?.retryAfterSeconds;
  if (limit == null || typeof max !== 'number' || typeof seconds !== 'number') return null;
  if (!Number.isFinite(max) || !Number.isFinite(seconds) || seconds < 0) return null;
  return { limit, max, freeAt: new Date(now.getTime() + seconds * 1000) };
}
