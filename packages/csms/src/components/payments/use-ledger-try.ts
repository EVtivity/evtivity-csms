// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import type { TFunction } from 'i18next';
import { isRecordedAlready } from '@/components/payments/PaymentAgainDialog';
import { isAnswerLost, isFirstTrySaved } from '@/lib/answer-lost';
import { getErrorMessage } from '@/lib/error-message';

/** The error of a ledger write. The API texts speak of request ids, which a person never sees. */
export function ledgerErrorMessage(error: unknown, t: TFunction): string {
  return isFirstTrySaved(error) ? t('finance.payments.firstTrySaved') : getErrorMessage(error, t);
}

/** One try: the values of the form when it was sent, and the body sent for them. */
export interface LedgerTry<Body> {
  form: string;
  body: Body;
}

export interface LedgerTries<Body> {
  /**
   * An answer was lost, or the API said that an earlier try is saved. It stays so while the form
   * is open, so no text claims that nothing was saved.
   */
  maybeSaved: boolean;
  /** The next try repeats one whose answer was lost, so what the form checks no longer matters. */
  repeats: boolean;
  /**
   * The next try: the body of the one whose answer was lost when the form holds its values
   * (kept, or typed again), else a new one. The API records the same request once, however the amounts
   * around it change meanwhile.
   */
  next: (build: () => Body) => LedgerTry<Body>;
  /** Call it with every failed try. */
  failed: (error: unknown, sent: LedgerTry<Body>) => void;
}

/** What a form of the payment ledger remembers of its tries. `values` is what the person entered. */
export function useLedgerTries<Body>(values: readonly unknown[]): LedgerTries<Body> {
  const form = JSON.stringify(values);
  const [maybeSaved, setMaybeSaved] = useState(false);
  const [lost, setLost] = useState<readonly LedgerTry<Body>[]>([]);
  const same = lost.find((sent) => sent.form === form);
  return {
    maybeSaved,
    repeats: same != null,
    next: (build) => same ?? { form, body: build() },
    failed: (error, sent) => {
      const answerLost = isAnswerLost(error);
      // Every lost try is kept: values typed again after other ones repeat their own try.
      setLost((tries) => [
        ...tries.filter((other) => other.form !== sent.form),
        ...(answerLost ? [sent] : []),
      ]);
      if (answerLost || isFirstTrySaved(error) || isRecordedAlready(error)) setMaybeSaved(true);
    },
  };
}
