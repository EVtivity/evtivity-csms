// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { toIso3166Alpha2 } from '@evtivity/lib';
import { readSnapshotSources } from './invoice-snapshot.js';

/** Why a fleet with reverse charge on is billed with VAT: the countries do not show a cross-border supply. */
export type ReverseChargeRefusal =
  | 'same_country'
  | 'buyer_country_unknown'
  | 'seller_country_unknown';

export interface ReverseChargeDecision {
  applies: boolean;
  /** Set when the fleet asked for reverse charge and the invoice bills VAT instead. */
  refusal: ReverseChargeRefusal | null;
  buyerCountry: string | null;
  sellerCountry: string | null;
}

/**
 * The one reverse charge rule at issue: a business fleet with reverse charge on
 * is billed at 0 % only when the bill-to country and the seller country are
 * both known and differ. A domestic supply, or one whose countries are not
 * known, is billed with VAT (no domestic reverse charge).
 */
export function decideReverseCharge(input: {
  requested: boolean;
  buyerCountry: string | null | undefined;
  sellerCountry: string | null | undefined;
}): ReverseChargeDecision {
  const buyerCountry = toIso3166Alpha2(input.buyerCountry);
  const sellerCountry = toIso3166Alpha2(input.sellerCountry);
  if (!input.requested) return { applies: false, refusal: null, buyerCountry, sellerCountry };
  const refusal: ReverseChargeRefusal | null =
    sellerCountry == null
      ? 'seller_country_unknown'
      : buyerCountry == null
        ? 'buyer_country_unknown'
        : buyerCountry === sellerCountry
          ? 'same_country'
          : null;
  return { applies: refusal == null, refusal, buyerCountry, sellerCountry };
}

/** decideReverseCharge with the seller country read from the settings the snapshot freezes. */
export async function reverseChargeAtIssue(
  tx: Parameters<typeof readSnapshotSources>[0],
  requested: boolean,
  buyerCountry: string | null | undefined,
): Promise<ReverseChargeDecision> {
  if (!requested) return decideReverseCharge({ requested, buyerCountry, sellerCountry: null });
  const sources = await readSnapshotSources(tx);
  return decideReverseCharge({ requested, buyerCountry, sellerCountry: sources.seller.country });
}
