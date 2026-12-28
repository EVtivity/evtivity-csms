// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isTokenUsable } from '@evtivity/lib/token-usable';
import { ocpiTokenTypeOf as sharedOcpiTokenTypeOf } from '@evtivity/lib';
import type { OcpiToken, OcpiTokenType, OcpiVersion } from '../types/ocpi.js';

/**
 * A driver token as the eMSP serves it, or a tombstone: a token value that no
 * longer exists (deleted, or its value or type changed). OCPI cannot delete a
 * Token (12.1.1), so a tombstone is served as valid = false, with
 * last_updated = the time it stopped existing.
 */
export interface EmspTokenRow {
  idToken: string;
  tokenType: string;
  isActive: boolean;
  expiresAt: Date | null;
  revokedAt: Date | null;
  updatedAt: Date;
  tombstone: boolean;
}

interface TokenTransformInput {
  token: EmspTokenRow;
  countryCode: string;
  partyId: string;
  driverName?: string;
}

/** The OCPI Token type of a driver token type (the `type` URL parameter of a push). */
export function ocpiTokenTypeOf(tokenType: string): OcpiTokenType {
  return sharedOcpiTokenTypeOf(tokenType);
}

export function transformToken(input: TokenTransformInput, version: OcpiVersion): OcpiToken {
  const { token, countryCode, partyId } = input;

  // Valid only while our own stations accept it, else a driver is accepted by a partner and
  // refused here. The driver account is part of `isActive` (emsp-tokens.ts).
  const valid = !token.tombstone && isTokenUsable({ ...token, driverIsActive: null }, new Date());

  const result: OcpiToken = {
    country_code: countryCode,
    party_id: partyId,
    uid: token.idToken,
    type: ocpiTokenTypeOf(token.tokenType),
    contract_id: token.idToken,
    issuer: partyId,
    valid,
    whitelist: 'ALLOWED',
    last_updated: token.updatedAt.toISOString(),
  };

  if (version === '2.3.0') {
    // 2.3.0-specific token fields will be added here
  }

  return result;
}
