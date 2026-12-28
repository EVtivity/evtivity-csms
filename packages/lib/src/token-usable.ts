// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Whether a driver's token may charge at all: the one rule of the authorize check, of the local
 * list a station keeps and of what roaming partners are told. Blocked when it is inactive or
 * revoked, and when its driver account is deactivated: deactivating a driver deactivates the
 * tokens, but one reactivated or added later must not charge on a closed account.
 */
export interface TokenUsability {
  isActive: boolean;
  revokedAt: Date | null;
  expiresAt: Date | null;
  driverIsActive: boolean | null;
}

export function isTokenBlocked(token: Omit<TokenUsability, 'expiresAt'>): boolean {
  return !token.isActive || token.revokedAt != null || token.driverIsActive === false;
}

export function isTokenExpired(token: Pick<TokenUsability, 'expiresAt'>, now: Date): boolean {
  return token.expiresAt != null && token.expiresAt.getTime() <= now.getTime();
}

export function isTokenUsable(token: TokenUsability, now: Date): boolean {
  return !isTokenBlocked(token) && !isTokenExpired(token, now);
}
