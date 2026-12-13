// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { IdTagInfoType } from '@evtivity/ocpp-protocol/generated/v1_6/types/common/IdTagInfoType';
import type { AuthorizeDecision, AuthorizeStatus } from '../../authorization/authorize-context.js';

// OCPP 1.6 has no NoCredit status: a prepaid idTag without credit is Blocked.
const STATUS: Record<
  AuthorizeStatus,
  'Accepted' | 'Blocked' | 'Expired' | 'Invalid' | 'ConcurrentTx'
> = {
  accepted: 'Accepted',
  blocked: 'Blocked',
  expired: 'Expired',
  invalid: 'Invalid',
  no_credit: 'Blocked',
  concurrent_tx: 'ConcurrentTx',
  // 1.6 has no location or time status: a fleet card outside its charge
  // scope or past its daily session count is Blocked.
  not_at_this_location: 'Blocked',
  not_at_this_time: 'Blocked',
};

/**
 * The 1.6 idTagInfo for an authorize decision (Authorize and StartTransaction).
 * A prepaid idTag expires from the station's authorization cache at once
 * (expiryDate = now), so every start asks the CSMS for the current balance;
 * so does an Autocharge vehicle, so turning Autocharge off or a block applies
 * to the next start.
 * An accepted token with an expiry sends it.
 */
export function idTagInfoFor(decision: AuthorizeDecision): IdTagInfoType {
  const idTagInfo: IdTagInfoType = { status: STATUS[decision.status] };
  if (decision.prepaid || (decision.source === 'vehicle' && decision.status === 'accepted')) {
    idTagInfo.expiryDate = new Date().toISOString();
  } else if (decision.status === 'accepted' && decision.expiresAt != null) {
    idTagInfo.expiryDate = decision.expiresAt.toISOString();
  }
  return idTagInfo;
}
