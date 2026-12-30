// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useParams } from 'react-router';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { isVisibleInsightStatus } from '@evtivity/lib/ai-insights';
import { useCanExplain, useOpenExplain } from '@/components/ai/ExplainButton';
import { aiRequestErrorText } from '@/components/ai/ai-error-text';
import { InsightCard } from '@/components/ai/insights/InsightCard';
import { InsightRecordLink } from '@/components/ai/insights/InsightRecordLink';
import { InsightSuppressShortcuts } from '@/components/ai/insights/InsightSuppressShortcuts';
import { InsightWrongVotesCard } from '@/components/ai/insights/InsightWrongVotesCard';
import { useInsight } from '@/components/ai/insights/insight-api';
import type { AiInsightView } from '@/components/ai/insights/insight-api';
import { insightHeadline } from '@/components/ai/insights/insight-display';
import type { AiPanelContext } from '@/components/ai/use-ai-panel-store';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { LoadingLogo } from '@/components/loading-logo';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { insightStatusVariant } from '@/lib/status-variants';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';

/** "Ask a follow-up" opens the assistant about the insight itself ("Insight ain_..."). */
function explainContext(insight: AiInsightView): AiPanelContext {
  return { kind: 'insight', id: insight.id, label: insight.id };
}

/**
 * One insight (`/ai/insights/:id`, `aiInsights:read`): the standard detail
 * header (back, headline, status, Prev and Next in the list order), the
 * insight card (with the action a background worker suggested, and Reject
 * and Confirm), the records it is about with the action's job, target,
 * precondition and timing, Marked Wrong (the wrong votes with their notes,
 * when there are any), and the history (`ai_insight` audit rows, and the
 * action's `ai_proposal` rows). Rows of the dashboard card and of the
 * insights list open it.
 */
export function AiInsightDetail(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const { insight, isLoading, error, refetch } = useInsight(id ?? null);
  const canExplain = useCanExplain();
  const open = useOpenExplain();

  if (isLoading) return <LoadingLogo />;
  if (insight == null) {
    return (
      <DetailLoadError
        backTo="/ai/insights"
        title={t('aiInsights.list.title')}
        error={error}
        onRetry={refetch}
        message={aiRequestErrorText(error, t)}
      />
    );
  }
  const context = explainContext(insight);
  const action = insight.action;

  return (
    <DetailPage
      backTo="/ai/insights"
      title={<span data-testid="ai-insight-title">{insightHeadline(t, insight)}</span>}
      badges={
        isVisibleInsightStatus(insight.status) && (
          <Badge variant={insightStatusVariant(insight.status)} data-testid="ai-insight-status">
            {t(`aiInsights.status.${insight.status}`)}
          </Badge>
        )
      }
      nav={
        <EntityNavButtons resource="ai/insights" basePath="/ai/insights" currentId={insight.id} />
      }
    >
      <div className="grid gap-6 lg:grid-cols-3">
        <InsightCard
          insight={insight}
          showStatus={false}
          showHeadline={false}
          className="min-w-0 lg:col-span-2"
          onFollowUp={
            canExplain
              ? () => {
                  open(context);
                }
              : undefined
          }
        />
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">{t('aiInsights.detail.recordTitle')}</CardTitle>
          </CardHeader>
          <CardContent>
            <DescriptionList>
              <DescriptionItem label={t('aiInsights.list.kind')}>
                {t(`aiInsights.kind.${insight.kind}`)}
              </DescriptionItem>
              {insight.stationId != null && (
                <DescriptionItem label={t('aiInsights.list.station')}>
                  <InsightRecordLink
                    kind="station"
                    id={insight.stationId}
                    label={insight.stationName}
                  />
                </DescriptionItem>
              )}
              {insight.sessionId != null && (
                <DescriptionItem label={t('aiInsights.detail.session')}>
                  <InsightRecordLink
                    kind="session"
                    id={insight.sessionId}
                    label={insight.sessionId}
                  />
                </DescriptionItem>
              )}
              {insight.reservationId != null && (
                <DescriptionItem label={t('aiInsights.detail.reservation')}>
                  <InsightRecordLink
                    kind="reservation"
                    id={insight.reservationId}
                    label={
                      insight.reservationNumber != null
                        ? `#${String(insight.reservationNumber)}`
                        : null
                    }
                  />
                </DescriptionItem>
              )}
              {insight.tokenId != null && (
                <DescriptionItem label={t('aiInsights.detail.token')}>
                  <InsightRecordLink kind="token" id={insight.tokenId} label={insight.tokenLabel} />
                </DescriptionItem>
              )}
              {insight.driverId != null && (
                <DescriptionItem label={t('aiInsights.detail.driver')}>
                  <InsightRecordLink
                    kind="driver"
                    id={insight.driverId}
                    label={insight.driverName}
                  />
                </DescriptionItem>
              )}
              {insight.siteId != null && (
                <DescriptionItem label={t('aiInsights.list.site')}>
                  <InsightRecordLink kind="site" id={insight.siteId} label={insight.siteName} />
                </DescriptionItem>
              )}
              {insight.parentInsightId != null && (
                <DescriptionItem label={t('aiInsights.detail.partOf')}>
                  <EntityLink
                    to={`/ai/insights/${encodeURIComponent(insight.parentInsightId)}`}
                    className="text-link hover:underline"
                  >
                    {t('aiInsights.kind.site_incident')}
                  </EntityLink>
                </DescriptionItem>
              )}
              <InsightSuppressShortcuts
                stationId={insight.stationId ?? null}
                siteId={insight.siteId ?? null}
                timezone={timezone}
              />
              <DescriptionItem label={t('common.created')}>
                {formatDateTime(insight.createdAt, timezone)}
              </DescriptionItem>
              {insight.resolvedAt != null && (
                <DescriptionItem label={t('aiInsights.status.resolved')}>
                  {formatDateTime(insight.resolvedAt, timezone)}
                </DescriptionItem>
              )}
              {insight.dismissedAt != null && (
                <DescriptionItem label={t('aiInsights.status.dismissed')}>
                  {formatDateTime(insight.dismissedAt, timezone)}
                </DescriptionItem>
              )}
              {insight.skipReason != null && (
                <DescriptionItem label={t('aiInsights.skipped')}>
                  {t(`aiInsights.skipReason.${insight.skipReason}`)}
                </DescriptionItem>
              )}
              {action?.job != null && (
                <DescriptionItem label={t('aiInsights.action.jobLabel')}>
                  {t(`aiInsights.action.job.${action.job}`)}
                </DescriptionItem>
              )}
              {action != null && (
                <DescriptionItem label={t('aiInsights.action.expires')}>
                  {formatDateTime(action.expiresAt, timezone)}
                </DescriptionItem>
              )}
              {action?.decidedAt != null && (
                <DescriptionItem label={t('aiInsights.action.decided')}>
                  {formatDateTime(action.decidedAt, timezone)}
                  {action.decidedByName != null && (
                    <span className="block text-xs text-muted-foreground">
                      {action.decidedByName}
                    </span>
                  )}
                </DescriptionItem>
              )}
              {action?.executedAt != null && (
                <DescriptionItem label={t('aiInsights.action.executedAt')}>
                  {formatDateTime(action.executedAt, timezone)}
                </DescriptionItem>
              )}
            </DescriptionList>
          </CardContent>
        </Card>
      </div>

      <InsightWrongVotesCard
        insightId={insight.id}
        wrongCount={insight.feedback?.wrongCount ?? 0}
      />

      <EntityHistoryTab entityType="ai_insight" entityId={insight.id} />
    </DetailPage>
  );
}
