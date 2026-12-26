// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Logger } from 'pino';
import {
  NOTHING_TO_TELL,
  notifyPaymentAttention,
  runPaymentReconciliation,
} from '@evtivity/payments';
import { config } from '../lib/config.js';
import { PAYMENT_TEMPLATES_DIRS, paymentContext } from '../lib/payments.js';

export async function paymentReconciliationHandler(log: Logger): Promise<void> {
  const result = await runPaymentReconciliation(paymentContext(log, 'payment-reconciliation'));
  if (result.discrepancies.length > 0) {
    log.warn(
      { discrepancies: result.discrepancies.length, checked: result.checked },
      'Payment reconciliation found discrepancies',
    );
    await notifyPaymentAttention(
      { ...NOTHING_TO_TELL, differences: result.discrepancies.length },
      { templatesDirs: PAYMENT_TEMPLATES_DIRS, csmsUrl: config.CSMS_URL, logger: log },
    );
  } else {
    log.info(
      { checked: result.checked, matched: result.matched },
      'Payment reconciliation completed',
    );
  }
}
