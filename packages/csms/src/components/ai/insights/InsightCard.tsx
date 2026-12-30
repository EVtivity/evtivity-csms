// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useId, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { MessageSquare, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import {
  INSIGHT_FEEDBACK_REASON_MAX_LENGTH,
  INSIGHT_REGENERATABLE_STATUSES,
  isVisibleInsightStatus,
} from '@evtivity/lib/ai-insights';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { IconBadge } from '@/components/ui/icon-badge';
import { FormField } from '@/components/ui/form-field';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip } from '@/components/ui/tooltip';
import { useHasPermission } from '@/lib/auth';
import { insightStatusVariant } from '@/lib/status-variants';
import { formatDateTime, formatRelativeTime, useUserTimezone } from '@/lib/timezone';
import { formatDurationMinutes } from '@/lib/formatting';
import { cn } from '@/lib/utils';
import { aiRequestErrorText } from '../ai-error-text';
import { InsightActionError, InsightActionSection } from './InsightAction';
import { stepsBesideAction } from './insight-action';
import type { AiInsightView } from './insight-api';
import {
  isSummaryInsight,
  useClearInsightFeedback,
  useDecideInsightAction,
  useDismissInsight,
  useInsight,
  useInsightFeedback,
  useRegenerateInsight,
} from './insight-api';
import { INSIGHT_ICONS, insightHeadline, insightSize } from './insight-display';
import { RefreshButton } from '@/components/refresh-button';
import { HelpTip } from '@/components/ui/help-tip';
import { SectionHeading } from '@/components/ui/section-heading';
import { SaveError } from '@/components/ui/field-error';

interface InsightCardProps {
  insight: AiInsightView;
  /**
   * Shows the insight's one status badge in the eyebrow (default). The detail
   * page shows it in its header instead, so a view never shows two.
   */
  showStatus?: boolean;
  /** Shows the headline (default). The detail page has it as its title instead. */
  showHeadline?: boolean;
  /** "Ask a follow-up" opens the assistant about the record. Hidden when omitted. */
  onFollowUp?: (() => void) | undefined;
  className?: string | undefined;
}

/**
 * One automatic insight: the shared card with a left accent in the kind's tone.
 * Top to bottom: an eyebrow (kind icon, "Automatic insight", the one status
 * badge of the insight and its action, confidence, relative time), the headline built from structured
 * fields (the same builder as the dashboard card), the summary as plain
 * text (the only model text, never markdown or links), a label and value list
 * (likely cause, suggested fixes), and a footer with the
 * translation note, the helpful count and the actions. No provider or model
 * name (D14). Helpful and Wrong are one vote per user: the chosen thumb is
 * pressed (`aria-pressed`) and pressing it again removes the vote. Wrong
 * opens an optional note (shown on the insight page; sent to the model only
 * when its author regenerates) with Regenerate and Dismiss right there;
 * Regenerate saves a typed note first. A regeneration that read its
 * requester's note says so under the summary.
 * After Regenerate the card says that a new insight is being prepared, and
 * once it is there links to it: this card keeps the old one.
 * Analyzing shows a skeleton of the same shape; skipped, failed or out of
 * date shows one muted line with Regenerate where allowed.
 */
export function InsightCard({
  insight: given,
  showStatus = true,
  showHeadline = true,
  onFollowUp,
  className,
}: InsightCardProps): React.JSX.Element {
  // The detail answer asks for the summary in the UI language (a missing
  // translation is requested on the server) and is refetched by the SSE event
  // `ai.insight.updated` when it is ready, so a card fed by a list swaps to the
  // translation in place. The detail page passes the same query's data.
  const { insight: detail } = useInsight(given.id);
  const insight = detail ?? given;
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const canWrite = useHasPermission('aiInsights:write');
  const regenerate = useRegenerateInsight();
  const dismiss = useDismissInsight();
  const decide = useDecideInsightAction();
  const feedback = useInsightFeedback();
  const clearFeedback = useClearInsightFeedback();
  const [showOriginal, setShowOriginal] = useState(false);
  // The Wrong panel opens when the user marks the insight wrong here.
  const [wrongOpen, setWrongOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonSaved, setReasonSaved] = useState(false);
  const reasonId = useId();

  // The new insight has its own id. Its analysis can end at once (a known cause
  // needs no model), so the card follows the new insight, never this one's change.
  const newInsightId = regenerate.data?.id ?? null;
  const { insight: newInsight } = useInsight(newInsightId);
  const shownId = useRef(insight.id);
  const resetRegenerate = regenerate.reset;
  const resetDecide = decide.reset;
  useEffect(() => {
    if (shownId.current === insight.id) return;
    shownId.current = insight.id;
    resetRegenerate();
    resetDecide();
  }, [insight.id, resetRegenerate, resetDecide]);

  const { icon, tone } = INSIGHT_ICONS[insight.kind];
  const original =
    insight.originalSummary != null && insight.originalSummary !== ''
      ? insight.originalSummary
      : null;
  const translated = insight.summary != null && insight.summary !== '' ? insight.summary : null;
  // Until the translation arrives (or when none can be made) the canonical text shows.
  const waiting = insight.textStatus !== 'ready' && translated == null;
  // A rule insight (or a worker run without a narrative) has no text at all: no note.
  const showTextNote = waiting && (insight.textStatus === 'pending' || original != null);
  const summaryKind = isSummaryInsight(insight);
  const hasOriginal =
    !waiting &&
    ((original != null && original !== translated) ||
      insight.fixes.some((fix) => fix.originalNote != null));
  const summary = waiting || showOriginal ? (original ?? translated) : translated;
  const actionError = regenerate.error ?? dismiss.error ?? feedback.error ?? clearFeedback.error;
  const busy =
    regenerate.isPending || dismiss.isPending || feedback.isPending || clearFeedback.isPending;
  const mine = insight.feedback?.mine ?? null;
  const helpfulCount = insight.feedback?.helpfulCount ?? 0;
  // A worker suggestion is regenerated by its job, never by hand; while its
  // action waits (status pending), Reject is the way to drop it (Dismiss is
  // hidden). Dismiss is for an open insight only.
  const hasAction = insight.action != null;
  const canRegenerate =
    !hasAction &&
    insight.parentInsightId == null &&
    (INSIGHT_REGENERATABLE_STATUSES as readonly string[]).includes(insight.status);
  const canDismiss = insight.status === 'open';
  // The generation runs: a skeleton, never a status badge (internal state).
  const pending = insight.status === 'analyzing';
  const visibleStatus = isVisibleInsightStatus(insight.status) ? insight.status : null;
  // Ended by the newer insight that Regenerate made (a member of a site incident names it in Details).
  const replaced = insight.status === 'superseded' && insight.parentInsightId == null;
  const stale = insight.stale && insight.status !== 'resolved' && !replaced;
  const brief = insight.status === 'skipped' || insight.status === 'failed' || stale;
  const category = summaryKind || insight.category == null ? null : insight.category;

  const regenerateButton =
    canWrite && canRegenerate && (brief || insight.status === 'resolved') ? (
      <RefreshButton
        label={t('aiInsights.regenerate')}
        disabled={busy}
        isPending={regenerate.isPending}
        testId="ai-insight-regenerate"
        onClick={() => {
          regenerate.mutate({ id: insight.id });
        }}
      />
    ) : null;

  // One vote per user: pressing the chosen thumb again removes the vote.
  const vote = (helpful: boolean): void => {
    setReasonSaved(false);
    if (mine === helpful) {
      clearFeedback.mutate({ id: insight.id });
      setWrongOpen(false);
      return;
    }
    feedback.mutate({ id: insight.id, body: { helpful } });
    setWrongOpen(!helpful);
  };
  const saveReason = (): void => {
    feedback.mutate(
      { id: insight.id, body: { helpful: false, reason: reason.trim() === '' ? null : reason } },
      {
        onSuccess: () => {
          setReasonSaved(true);
        },
      },
    );
  };
  // Regenerate from the Wrong panel saves a typed note first, so the new
  // analysis reads it (the server sends only the requester's own note).
  const regenerateWithNote = (): void => {
    if (reason.trim() === '' || reasonSaved) {
      regenerate.mutate({ id: insight.id });
      return;
    }
    feedback.mutate(
      { id: insight.id, body: { helpful: false, reason } },
      {
        onSuccess: () => {
          setReasonSaved(true);
          regenerate.mutate({ id: insight.id });
        },
      },
    );
  };
  const size = insightSize(insight);
  const steps = stepsBesideAction(insight.fixes, insight.action).map((fix) => ({
    code: fix.code,
    note: showOriginal ? (fix.originalNote ?? fix.note) : fix.note,
  }));
  const stationOffline = insight.scope.stationOffline ?? null;
  const concurrent = insight.scope.concurrentSession ?? null;
  // A stored Wrong vote keeps the panel open on a later visit, so Regenerate stays reachable.
  // Only a viewer with aiInsights:write gets the panel (its controls all write).
  const canUseWrongPanel =
    canWrite && (wrongOpen || mine === false) && mine !== true && !pending && !brief;

  return (
    <Card
      accent={tone}
      aria-label={t('aiInsights.title')}
      aria-busy={pending || undefined}
      data-testid="ai-insight-card"
      className={cn('space-y-4 p-6 text-sm', className)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <IconBadge icon={icon} tone={tone} size="sm" />
        <h3 className="text-xs font-semibold text-muted-foreground">{t('aiInsights.title')}</h3>
        {showStatus && visibleStatus != null && (
          <Badge variant={insightStatusVariant(visibleStatus)} data-testid="ai-insight-status">
            {t(`aiInsights.status.${visibleStatus}`)}
          </Badge>
        )}
        {stale && (
          <Badge variant="outline" data-testid="ai-insight-stale">
            {t('aiInsights.badge.outOfDate')}
          </Badge>
        )}
        {insight.generatedBy === 'rule' && (
          <Badge variant="outline">{t('aiInsights.knownCause')}</Badge>
        )}
        {!pending && !brief && category != null && insight.confidence != null && (
          <Badge variant="outline">{t(`aiInsights.confidenceBadge.${insight.confidence}`)}</Badge>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {formatRelativeTime(insight.basisAt ?? insight.createdAt, timezone)}
        </span>
      </div>

      {showHeadline && (
        <p
          className="text-base font-semibold leading-snug wrap-anywhere"
          data-testid="ai-insight-headline"
        >
          {insightHeadline(t, insight)}
        </p>
      )}

      {pending ? (
        <div className="space-y-3" role="status" aria-label={t('aiInsights.analyzing')}>
          <Skeleton className="h-4 w-full max-w-[65ch]" />
          <Skeleton className="h-4 w-4/5 max-w-[52ch]" />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[8rem_1fr]">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-56" />
          </div>
        </div>
      ) : brief ? (
        <p className="text-muted-foreground" data-testid="ai-insight-brief">
          {stale
            ? regenerateButton != null
              ? t('aiInsights.staleNote')
              : t('aiInsights.staleNoteOnly')
            : insight.status === 'failed'
              ? t('aiInsights.failedNote')
              : t('aiInsights.skippedNote', { reason: skipReasonText(t, insight.skipReason) })}
        </p>
      ) : (
        <>
          {summary != null && (
            <p
              className="max-w-[65ch] whitespace-pre-line break-words leading-relaxed"
              data-testid="ai-insight-summary"
            >
              {summary}
            </p>
          )}
          {insight.feedbackUsed && (
            <p className="text-xs text-muted-foreground" data-testid="ai-insight-feedback-used">
              {insight.feedbackFromYou === true
                ? t('aiInsights.feedback.usedYours')
                : t('aiInsights.feedback.usedOther')}
            </p>
          )}
          {category != null && (
            <DescriptionList>
              <DescriptionItem
                label={t('aiInsights.likelyCause')}
                valueTestId="ai-insight-category"
              >
                {t(`aiInsights.category.${category}`)}
              </DescriptionItem>
            </DescriptionList>
          )}
          {size != null && (
            <p className="text-muted-foreground" data-testid="ai-insight-size">
              {t('aiInsights.widget.atDetection', {
                value: t(`aiInsights.scope.${size.key}`, { count: size.count }),
              })}
            </p>
          )}
        </>
      )}

      {!pending && (insight.action != null || steps.length > 0 || concurrent != null) && (
        // One Suggested Fix: the executable action first, then the other steps as plain text.
        <section
          aria-label={t('aiInsights.fixesLabel')}
          data-testid="ai-insight-fix"
          className="space-y-3 border-t pt-4"
        >
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <SectionHeading title={t('aiInsights.fixesLabel')} />
            {insight.status === 'pending' && insight.action?.decidedAt === null && (
              <span
                className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground"
                data-testid="ai-insight-action-expiry"
              >
                {t('aiInsights.action.expiresAt', {
                  time: formatDateTime(insight.action.expiresAt, timezone),
                })}
                <HelpTip
                  content={<div className="max-w-64">{t('aiInsights.action.expiresInfo')}</div>}
                />
              </span>
            )}
          </div>
          {stationOffline != null && insight.stationId != null && (
            // A stuck session at an offline station leads with getting it back online.
            <div className="space-y-1" data-testid="ai-insight-station-offline">
              <p className="wrap-anywhere">
                {t('aiInsights.stationOffline.advice', {
                  station: insight.stationName ?? insight.stationId,
                  duration: formatDurationMinutes(
                    Math.max(
                      0,
                      Math.floor((Date.now() - Date.parse(stationOffline.since)) / 60_000),
                    ),
                  ),
                  since: formatDateTime(stationOffline.since, timezone),
                })}
              </p>
              <EntityLink
                fallback={null}
                to={`/stations/${insight.stationId}?tab=security`}
                className="text-link hover:underline text-sm"
                data-testid="ai-insight-connection-history"
              >
                {t('aiInsights.stationOffline.connectionHistory')}
              </EntityLink>
            </div>
          )}
          {concurrent != null && (
            // A token refused for a session it already runs: what to do depends on that session.
            <div className="space-y-1" data-testid="ai-insight-concurrent-session">
              <p className="wrap-anywhere">
                {t(`aiInsights.concurrentSession.${concurrent.step}`, {
                  station: concurrent.station,
                  since:
                    concurrent.startedAt != null
                      ? formatDateTime(concurrent.startedAt, timezone)
                      : t('common.na'),
                })}
              </p>
              <EntityLink
                fallback={null}
                to={`/sessions/${concurrent.sessionId}`}
                className="text-link hover:underline text-sm"
                data-testid="ai-insight-concurrent-session-link"
              >
                {t('aiInsights.concurrentSession.viewSession')}
              </EntityLink>
            </div>
          )}
          {steps.length > 0 && (
            <ul className="list-disc space-y-1 pl-5" data-testid="ai-insight-fixes">
              {steps.map((fix) => (
                <li key={fix.code}>
                  {t(`aiInsights.fix.${fix.code}`)}
                  {fix.note != null && fix.note !== '' && (
                    <span className="block break-words text-xs text-muted-foreground">
                      {fix.note}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <InsightActionSection insight={insight} decide={decide} />
        </section>
      )}
      <InsightActionError error={decide.error} />

      {canUseWrongPanel && (
        <div className="space-y-3 border-t pt-4" data-testid="ai-insight-wrong-panel">
          <p className="text-muted-foreground">{t('aiInsights.feedback.wrongPrompt')}</p>
          <FormField id={reasonId} label={t('aiInsights.feedback.reasonLabel')} as="custom">
            <Textarea
              id={reasonId}
              value={reason}
              maxLength={INSIGHT_FEEDBACK_REASON_MAX_LENGTH}
              placeholder={t('aiInsights.feedback.reasonPlaceholder')}
              aria-describedby={`${reasonId}-hint`}
              data-testid="ai-insight-wrong-reason"
              onChange={(e) => {
                setReason(e.target.value);
                setReasonSaved(false);
              }}
            />
            <p id={`${reasonId}-hint`} className="text-xs text-muted-foreground">
              {t('aiInsights.feedback.reasonHint')}
            </p>
          </FormField>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy || reason.trim() === ''}
              data-testid="ai-insight-wrong-save"
              onClick={saveReason}
            >
              {t('aiInsights.feedback.saveReason')}
            </Button>
            {canRegenerate && (
              <RefreshButton
                label={t('aiInsights.regenerate')}
                disabled={busy}
                isPending={regenerate.isPending}
                testId="ai-insight-wrong-regenerate"
                onClick={regenerateWithNote}
              />
            )}
            {canDismiss && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                data-testid="ai-insight-wrong-dismiss"
                onClick={() => {
                  dismiss.mutate({ id: insight.id });
                }}
              >
                <X className="h-4 w-4" />
                {t('aiInsights.dismiss')}
              </Button>
            )}
            {reasonSaved && (
              <span role="status" className="text-xs text-muted-foreground">
                {t('aiInsights.feedback.reasonSaved')}
              </span>
            )}
          </div>
        </div>
      )}

      {actionError != null && <SaveError>{aiRequestErrorText(actionError, t)}</SaveError>}
      {replaced && newInsightId == null && (
        <p className="text-muted-foreground" data-testid="ai-insight-replaced">
          {t('aiInsights.replacedNote')}
        </p>
      )}
      {newInsightId != null && <NewInsightNote id={newInsightId} insight={newInsight} />}

      <div className="flex flex-wrap items-center gap-2 border-t pt-4 text-xs text-muted-foreground">
        {showTextNote && (
          <span className="inline-flex items-center gap-1" data-testid="ai-insight-translating">
            {insight.textStatus === 'pending' && <Spinner className="h-3 w-3" />}
            {insight.textStatus === 'pending'
              ? t('aiInsights.summaryTranslating')
              : t('aiInsights.summaryUnavailable')}
          </span>
        )}
        {hasOriginal && !brief && (
          <Button
            type="button"
            variant="link"
            size="xs"
            onClick={() => {
              setShowOriginal((v) => !v);
            }}
          >
            {showOriginal ? t('aiInsights.hideOriginal') : t('aiInsights.showOriginal')}
          </Button>
        )}
        {helpfulCount > 0 && !pending && (
          <span data-testid="ai-insight-helpful-count">
            {t('aiInsights.feedback.helpfulCount', { count: helpfulCount })}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {onFollowUp != null && !pending && (
            <Button
              type="button"
              variant="outline"
              onClick={onFollowUp}
              data-testid="ai-insight-follow-up"
            >
              <MessageSquare className="h-4 w-4" />
              {t('ai.explain.followUp')}
            </Button>
          )}
          {regenerateButton}
          {canWrite && canDismiss && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                dismiss.mutate({ id: insight.id });
              }}
            >
              <X className="h-4 w-4" />
              {t('aiInsights.dismiss')}
            </Button>
          )}
          {canWrite && !pending && !brief && (
            <>
              <Tooltip
                content={
                  mine === true ? t('aiInsights.feedback.removeVote') : t('aiInsights.helpful')
                }
              >
                <Button
                  type="button"
                  size="icon"
                  variant={mine === true ? 'default' : 'outline'}
                  aria-label={t('aiInsights.helpful')}
                  aria-pressed={mine === true}
                  disabled={busy}
                  data-testid="ai-insight-helpful"
                  onClick={() => {
                    vote(true);
                  }}
                >
                  <ThumbsUp className="h-4 w-4" />
                </Button>
              </Tooltip>
              <Tooltip
                content={
                  mine === false ? t('aiInsights.feedback.removeVote') : t('aiInsights.wrong')
                }
              >
                <Button
                  type="button"
                  size="icon"
                  variant={mine === false ? 'default' : 'outline'}
                  aria-label={t('aiInsights.wrong')}
                  aria-pressed={mine === false}
                  disabled={busy}
                  data-testid="ai-insight-wrong"
                  onClick={() => {
                    vote(false);
                  }}
                >
                  <ThumbsDown className="h-4 w-4" />
                </Button>
              </Tooltip>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

/** What became of the insight that Regenerate asked for, until the card shows another one. */
function NewInsightNote({
  id,
  insight,
}: {
  id: string;
  /** Undefined until it is loaded. */
  insight: AiInsightView | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  const status = insight?.status ?? 'analyzing';
  return (
    <p role="status" className="text-muted-foreground" data-testid="ai-insight-regenerated">
      {status === 'analyzing' ? (
        t('aiInsights.regenerateQueued')
      ) : status === 'failed' ? (
        t('aiInsights.failedNote')
      ) : status === 'skipped' ? (
        t('aiInsights.skippedNote', { reason: skipReasonText(t, insight?.skipReason) })
      ) : (
        <>
          {t('aiInsights.regenerateReady')}{' '}
          <EntityLink
            fallback={null}
            to={`/ai/insights/${encodeURIComponent(id)}`}
            className="text-link hover:underline"
            data-testid="ai-insight-open-new"
          >
            {t('aiInsights.openNew')}
          </EntityLink>
        </>
      )}
    </p>
  );
}

function skipReasonText(t: TFunction, reason: AiInsightView['skipReason'] | undefined): string {
  return reason != null ? t(`aiInsights.skipReason.${reason}`) : t('aiInsights.skipped');
}
