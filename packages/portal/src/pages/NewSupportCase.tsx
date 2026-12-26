// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { isVisitStart, useBackToParent } from '@/hooks/use-back-to-parent';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { Select } from '@/components/ui/select';
import { PageHeader } from '@/components/PageHeader';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { formatDate } from '@/lib/utils';
import { useDriverTimezone } from '@/lib/timezone';
import { api } from '@/lib/api';
import { PORTAL_FEATURES_QUERY_KEY } from '@/hooks/use-portal-features';
import { getErrorMessage } from '@/lib/error-message';
import { ApiError } from '@/lib/api';
import { LoadingLogo } from '@/components/loading-logo';
import type { DriverAiConsentDecision } from '@evtivity/lib/driver-ai';
import { AiConsentStep } from '@/components/support/AiConsentStep';
import { consentLanguage, useDriverAiFeature } from '@/components/support/driver-ai';
import { Label } from '@/components/ui/label';
import { FieldError, SaveError } from '@/components/ui/field-error';

const CATEGORY_OPTIONS = [
  'billing_dispute',
  'charging_failure',
  'connector_damage',
  'account_issue',
  'payment_problem',
  'reservation_issue',
  'general_inquiry',
] as const;

export function NewSupportCase(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const backToList = useBackToParent('/support');
  const [searchParams] = useSearchParams();

  const sessionId = searchParams.get('sessionId') ?? undefined;
  const stationId = searchParams.get('stationId') ?? undefined;
  const stationName = searchParams.get('stationName') ?? undefined;
  const sessionStartedAt = searchParams.get('sessionStartedAt') ?? undefined;
  const timezone = useDriverTimezone();
  // The linked session by its station and start time, never its internal id.
  const sessionText =
    [stationName, sessionStartedAt != null ? formatDate(sessionStartedAt, timezone) : undefined]
      .filter((part): part is string => part != null && part !== '')
      .join(', ') || t('supportCases.linkedSessionFallback');

  const [category, setCategory] = useState<string>('general_inquiry');
  const [subject, setSubject] = useState(
    stationName != null ? t('supportCases.defaultSubject', { station: stationName }) : '',
  );
  const [description, setDescription] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // The AI consent choice of this request, with the notice version the driver
  // saw: none until the driver presses one.
  const [aiChoice, setAiChoice] = useState<{
    decision: DriverAiConsentDecision;
    noticeVersion: number;
  } | null>(null);
  const aiDecision = aiChoice?.decision ?? null;
  const driverAi = useDriverAiFeature();

  const queryClient = useQueryClient();

  const sending = useRef(false);
  const createMutation = useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post<{ id: string }>('/v1/portal/support-cases', data),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['portal-support-cases'] });
      // The case takes the form's place, so its back goes where the form's did.
      void navigate(`/support/${result.id}`, {
        replace: true,
        state: isVisitStart(location) ? { visitStart: true } : (location.state as unknown),
      });
    },
    onError: (err: unknown) => {
      sending.current = false;
      // A newer notice: reload the features and ask again with its text.
      const code =
        err instanceof ApiError ? (err.body as { code?: unknown } | null)?.code : undefined;
      if (code === 'DRIVER_AI_NOTICE_OUTDATED') {
        setAiChoice(null);
        void queryClient.invalidateQueries({ queryKey: PORTAL_FEATURES_QUERY_KEY });
      }
    },
  });

  function getErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (subject.trim() === '') errors.subject = t('validation.required');
    if (description.trim() === '') errors.description = t('validation.required');
    return errors;
  }

  const errors = getErrors();

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    // Two clicks before the first render of the pending state would open two cases.
    if (sending.current) return;
    sending.current = true;
    const body: Record<string, unknown> = { category, subject, description };
    if (sessionId != null) body.sessionId = sessionId;
    else if (stationId != null) body.stationId = stationId;
    if (driverAi.available && aiChoice != null) {
      body.aiConsent = {
        decision: aiChoice.decision,
        noticeVersion: aiChoice.noticeVersion,
        language: consentLanguage(i18n.resolvedLanguage ?? i18n.language),
      };
    }
    createMutation.mutate(body);
  }

  // Consent comes first: the form waits until the features are known.
  if (driverAi.isLoading) {
    return <LoadingLogo />;
  }

  const noticeVersion = driverAi.noticeVersion;
  if (driverAi.available && noticeVersion != null && aiChoice == null) {
    return (
      <div className="space-y-4">
        <PageHeader title={t('supportCases.newCase')} onBack={backToList} />
        <AiConsentStep
          noticeVersion={noticeVersion}
          onChoose={(decision) => {
            setAiChoice({ decision, noticeVersion });
          }}
        />
      </div>
    );
  }
  const choiceText =
    aiDecision === 'granted' ? t('supportCases.ai.choiceAi') : t('supportCases.ai.choiceTeam');

  return (
    <div className="space-y-4">
      <PageHeader title={t('supportCases.newCase')} onBack={backToList} />

      <form onSubmit={handleSubmit} className="space-y-4">
        {driverAi.available && aiDecision != null && (
          <div className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
            <div className="min-w-0">
              <span className="text-muted-foreground">{t('supportCases.ai.yourChoice')}: </span>
              <span className="font-medium">{choiceText}</span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`${t('supportCases.ai.changeChoice')}: ${choiceText}`}
              onClick={() => {
                setAiChoice(null);
              }}
            >
              {t('supportCases.ai.changeChoice')}
            </Button>
          </div>
        )}

        <div>
          <Label htmlFor="portal-case-category">{t('supportCases.selectCategory')}</Label>
          <Select
            id="portal-case-category"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
            }}
            className="mt-1"
          >
            {CATEGORY_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {t(`supportCases.categories.${c}`)}
              </option>
            ))}
          </Select>
        </div>

        <div>
          <Label htmlFor="portal-case-subject">{t('supportCases.subject')}</Label>
          <Input
            id="portal-case-subject"
            // After the AI choice the step unmounts: keep focus in the form.
            autoFocus={aiChoice != null}
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value);
            }}
            className="mt-1"
            invalid={hasSubmitted && Boolean(errors.subject)}
          />
          {hasSubmitted && errors.subject && (
            <FieldError className="mt-1">{errors.subject}</FieldError>
          )}
        </div>

        <div>
          <Label htmlFor="portal-case-description">{t('supportCases.description')}</Label>
          <Textarea
            id="portal-case-description"
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
            }}
            rows={5}
            aria-invalid={hasSubmitted && errors.description ? true : undefined}
            className="mt-1"
            invalid={hasSubmitted && errors.description != null}
          />
          {hasSubmitted && errors.description && (
            <FieldError className="mt-1">{errors.description}</FieldError>
          )}
        </div>

        {sessionId != null && (
          <p className="text-xs text-muted-foreground">
            {t('supportCases.linkedSession')}: {sessionText}
          </p>
        )}

        {sessionId == null && stationId != null && (
          <p className="text-xs text-muted-foreground">
            {t('supportCases.linkedStation')}:{' '}
            {stationName ?? t('supportCases.linkedStationFallback')}
          </p>
        )}

        {createMutation.isError && (
          <SaveError>
            {getErrorMessage(createMutation.error, t, 'supportCases.createFailed')}
          </SaveError>
        )}

        <Button type="submit" className="relative w-full" disabled={createMutation.isPending}>
          <ButtonPendingLabel pending={createMutation.isPending}>
            {t('supportCases.submitCase')}
          </ButtonPendingLabel>
        </Button>
      </form>
    </div>
  );
}
