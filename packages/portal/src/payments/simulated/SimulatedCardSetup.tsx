// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/error-message';
import type { CardSetupProps, SetupStepResult } from '../types';
import { challengeMethodId, readTestCards, refusedMessage } from './cards';
import { SimulatedChallenge, type ChallengeOutcome } from './SimulatedChallenge';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SimulatedCardFields, useCardForm } from './SimulatedCardFields';
import { CancelButton } from '@/components/cancel-button';
import { FieldError, SaveError } from '@/components/ui/field-error';

/** Card setup of the test provider: a card form, then the challenge of a card that has one. */
export function SimulatedCardSetup({
  session,
  submit,
  submitDetails,
  onSaved,
  onCancel,
}: CardSetupProps): React.JSX.Element {
  const { t } = useTranslation();
  const cards = readTestCards(session);
  const form = useCardForm(cards);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  function apply(result: SetupStepResult): void {
    if (result.status === 'saved') {
      onSaved();
      return;
    }
    if (result.status === 'refused') {
      setChallenge(null);
      setError(refusedMessage(result.reason, t));
      return;
    }
    const methodId = challengeMethodId(result.action.data);
    if (methodId == null) {
      setChallenge(null);
      setError(t('payments.cardSetupFailed'));
      return;
    }
    setChallenge(methodId);
  }

  async function run(step: () => Promise<SetupStepResult>): Promise<void> {
    setError('');
    setLoading(true);
    try {
      apply(await step());
    } catch (err: unknown) {
      setError(getErrorMessage(err, t, 'payments.failedSave'));
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    if (loading) return;
    setError('');
    const card = form.check();
    if (card.status === 'invalid') return;
    if (card.status === 'declined') {
      setError(refusedMessage('card_declined', t));
      return;
    }
    void run(() => submit({ testCard: card.testCard }));
  }

  function handleChallenge(outcome: ChallengeOutcome): void {
    if (loading || challenge == null) return;
    const methodId = challenge;
    void run(() => submitDetails({ methodId, outcome }));
  }

  if (cards.length === 0) {
    return <FieldError>{t('payments.cardSetupFailed')}</FieldError>;
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      {error !== '' && <SaveError>{error}</SaveError>}
      {challenge != null ? (
        <SimulatedChallenge busy={loading} onResolve={handleChallenge} />
      ) : (
        <SimulatedCardFields form={form} disabled={loading} />
      )}
      <div className="flex gap-2">
        {challenge == null && (
          <Button type="submit" className="relative flex-1" disabled={loading}>
            <ButtonPendingLabel pending={loading}>{t('payments.saveCard')}</ButtonPendingLabel>
          </Button>
        )}
        <CancelButton
          {...(challenge == null ? {} : { className: 'flex-1' })}
          onClick={onCancel}
          disabled={loading}
        />
      </div>
    </form>
  );
}
