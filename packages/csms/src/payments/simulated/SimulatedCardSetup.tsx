// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { CreateButton } from '@/components/create-button';
import { CancelButton } from '@/components/cancel-button';
import { Select } from '@/components/ui/select';
import { getErrorMessage } from '@/lib/error-message';
import { useHasPermission } from '@/lib/auth';
import { useRoleCeilingAllows } from '@/lib/permission-ceiling';
import type { CardSetupProps, SetupStepResult } from '../types';
import { challengeMethodId, readTestCards, refusedMessage, testCardLabel } from './cards';
import { SimulatedChallenge, type ChallengeOutcome } from './SimulatedChallenge';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

/**
 * Card setup of the test provider: pick one of the allowlisted test cards (no free
 * text) and answer its challenge if it has one.
 */
export function SimulatedCardSetup({
  session,
  submit,
  submitDetails,
  onSaved,
  onCancel,
}: CardSetupProps): React.JSX.Element {
  const { t } = useTranslation();
  const cards = readTestCards(session);
  // authorizeDriverAccounts('payments:write'): the role ceiling must also reach drivers:write.
  const canWritePayments = useHasPermission('payments:write');
  const ceilingReachesDrivers = useRoleCeilingAllows('drivers:write');
  const [testCard, setTestCard] = useState(cards[0]?.number ?? '');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setError(t('payments.setupFailed'));
      return;
    }
    setChallenge(methodId);
  }

  async function run(step: () => Promise<SetupStepResult>): Promise<void> {
    setError(null);
    setLoading(true);
    try {
      apply(await step());
    } catch (err: unknown) {
      setError(getErrorMessage(err, t, 'payments.setupFailed'));
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    if (loading || testCard === '') return;
    void run(() => submit({ testCard }));
  }

  function handleChallenge(outcome: ChallengeOutcome): void {
    if (loading || challenge == null) return;
    const methodId = challenge;
    void run(() => submitDetails({ methodId, outcome }));
  }

  if (cards.length === 0) {
    return (
      <div className="space-y-4">
        <SaveError>{t('payments.setupFailed')}</SaveError>
        <div className="flex justify-end">
          <CancelButton onClick={onCancel} />
        </div>
      </div>
    );
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      <Alert variant="warning">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription>{t('paymentProviders.simulated.testMode')}</AlertDescription>
      </Alert>
      {challenge != null ? (
        <SimulatedChallenge busy={loading} onResolve={handleChallenge} />
      ) : (
        <FormField id="simulated-test-card" label={t('paymentProviders.simulated.testCard')}>
          <Select
            id="simulated-test-card"
            value={testCard}
            disabled={loading}
            onChange={(e) => {
              setTestCard(e.target.value);
            }}
          >
            {cards.map((card) => (
              <option key={card.number} value={card.number}>
                {testCardLabel(card, t)}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {error != null && <FieldError>{error}</FieldError>}
      <div className="flex justify-end gap-2">
        {challenge == null && (
          <CreateButton
            access={canWritePayments && ceilingReachesDrivers}
            type="submit"
            disabled={loading}
            label={t('payments.addCard')}
            pending={loading}
          />
        )}
        <CancelButton onClick={onCancel} />
      </div>
    </form>
  );
}
