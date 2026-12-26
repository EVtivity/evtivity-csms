// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { OpenPaymentCall } from '@evtivity/database';
import type { PaymentRecord, RecordedRefunds } from '../../payment-records.js';
import { mergeRefunds, openAfterRefunds, refundMetadata, refundTotals } from '../../refund-list.js';
import type { RefundReport } from '../../refund-list.js';

function metadataOf(locked: PaymentRecord, patch: Record<string, unknown>): unknown {
  return Object.keys(patch).length === 0
    ? locked.metadata
    : { ...(locked.metadata as object | null), ...patch };
}

/** `recordRefunds` of payment-records.ts without a database: the record as it would be stored. */
export function recordedRefunds(
  locked: PaymentRecord,
  report: RefundReport & {
    openCall?: OpenPaymentCall | null;
    refused?: boolean;
    actorUserId?: string | null;
    actionReason?: string | null;
  },
): RecordedRefunds {
  const { list, changes } = mergeRefunds(locked, report);
  const { topUps, ...totals } = refundTotals(locked, list);
  const asked = report.openCall !== undefined ? report.openCall : locked.openCall;
  return {
    record: {
      ...locked,
      ...totals,
      providerRefunds: list,
      openCall: openAfterRefunds(asked, list, totals.status),
      metadata: metadataOf(locked, refundMetadata(locked, topUps, report.refused === true)),
      lastActorUserId: report.actorUserId ?? locked.lastActorUserId,
      lastActionReason: report.actionReason ?? locked.lastActionReason,
    },
    changes,
  };
}
