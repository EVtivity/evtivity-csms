// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { isVisibleInsightStatus } from '@evtivity/lib/ai-insights';
import { Badge } from '@/components/ui/badge';
import { Pagination } from '@/components/ui/pagination';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { insightStatusVariant } from '@/lib/status-variants';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import type { InsightFilter } from './insight-api';
import { useInsightPage } from './insight-api';
import { insightHeadline, shownCategory } from './insight-display';
import { InsightRecordLink } from './InsightRecordLink';
import { useListPage } from '@/hooks/use-list-page';

/**
 * Every automatic insight about one record (a station, session, reservation
 * or site), newest first: the page's AI Insights tab. A row opens the
 * insight page. The site tab names each insight's station and the station
 * tab each insight's session, linked to their pages (`InsightRecordLink`).
 * Pages on the server at the list page size (`useListPage`).
 */
export function RecordInsightsTab({ filter }: { filter: InsightFilter }): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const timezone = useUserTimezone();
  const { page, setPage, pageSize, pageCount } = useListPage();
  const { insights, total, isLoading, isError, refetch } = useInsightPage(filter, page, pageSize);
  const totalPages = pageCount(total);
  // Another record starts on page 1; a list that shrank past the page steps back.
  const filterKey = JSON.stringify(filter);
  useEffect(() => {
    setPage(1);
  }, [filterKey]);
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);
  const rows = insights.filter((i) => isVisibleInsightStatus(i.status));
  const showStation = filter.siteId != null;
  const showSession = filter.stationId != null;

  return (
    <TabPanel
      title={t('aiInsights.list.title')}
      isLoading={isLoading}
      isError={isError}
      onRetry={refetch}
      isEmpty={rows.length === 0}
      emptyMessage={t('aiInsights.empty')}
    >
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('aiInsights.list.insight')}</TableHead>
              {showStation && <TableHead>{t('aiInsights.list.station')}</TableHead>}
              {showSession && <TableHead>{t('aiInsights.detail.session')}</TableHead>}
              <TableHead>{t('common.status')}</TableHead>
              <TableHead>{t('aiInsights.categoryLabel')}</TableHead>
              <TableHead>{t('common.created')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((insight) => {
              const category = shownCategory(insight);
              return (
                <TableRow
                  key={insight.id}
                  className={
                    canOpen(`/ai/insights/${encodeURIComponent(insight.id)}`)
                      ? 'cursor-pointer'
                      : undefined
                  }
                  data-testid={`record-insight-row-${insight.id}`}
                  onClick={
                    canOpen(`/ai/insights/${encodeURIComponent(insight.id)}`)
                      ? () => {
                          void navigate(`/ai/insights/${encodeURIComponent(insight.id)}`);
                        }
                      : undefined
                  }
                >
                  <TableCell className="font-medium text-link">
                    {insightHeadline(t, insight)}
                  </TableCell>
                  {showStation && (
                    <TableCell className="whitespace-nowrap">
                      {insight.stationId != null ? (
                        <InsightRecordLink
                          kind="station"
                          id={insight.stationId}
                          label={insight.stationName}
                        />
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </TableCell>
                  )}
                  {showSession && (
                    <TableCell className="whitespace-nowrap">
                      {insight.sessionId != null ? (
                        <InsightRecordLink
                          kind="session"
                          id={insight.sessionId}
                          label={insight.sessionId}
                        />
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </TableCell>
                  )}
                  <TableCell data-testid="row-click-target">
                    {isVisibleInsightStatus(insight.status) && (
                      <Badge variant={insightStatusVariant(insight.status)}>
                        {t(`aiInsights.status.${insight.status}`)}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {category != null ? t(`aiInsights.category.${category}`) : t('common.na')}
                  </TableCell>
                  <TableCell>{formatDateTime(insight.createdAt, timezone)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </TabPanel>
  );
}
