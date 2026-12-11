// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { StationLimitIssue } from '@evtivity/lib/station-limit-status';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InfoTooltip } from '@/components/ui/info-tooltip';
import { EmptyState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  ScrollSnapRow,
  type ScrollSnapControl,
  type ScrollSnapState,
} from '@/components/ui/scroll-snap-row';
import { LoadingLogo } from '@/components/loading-logo';
import { LoadErrorRetry } from '@/components/charts/ChartBody';
import { PowerBar } from '@/components/load-management/PowerBar';
import {
  stationLimitStatusLabel,
  stationLimitStatusSummary,
} from '@/components/load-management/StationLimitStatusBadge';
import {
  STATION_LIMIT_TONE_EDGE_CLASS,
  STATION_LIMIT_TONE_FILL_CLASS,
  STATION_LIMIT_TONE_TEXT_CLASS,
  STATION_LIMIT_TONE_VARIANT,
  stationLimitTone,
  type StationLimitTone,
} from '@/components/load-management/station-limit-colors';
import { useClientPage } from '@/hooks/use-client-page';
import { api } from '@/lib/api';
import { formatNumber } from '@/lib/formatting';
import { cn } from '@/lib/utils';

type ToneCounts = Record<StationLimitTone, number>;

interface HealthStation {
  id: string;
  stationId: string;
  limitStatus: StationLimitIssue[];
}

/** One site of GET /v1/dashboard/load-management. */
export interface DashboardLoadManagementSite {
  siteId: string;
  siteName: string;
  at: string | null;
  drawKw: number;
  capacityKw: number;
  overCapacity: boolean;
  stationCount: number;
  counts: ToneCounts;
  tones: StationLimitTone[];
  issues: HealthStation[];
  issueStationCount: number;
}

/** The reply of GET /v1/dashboard/load-management. */
export interface DashboardLoadManagement {
  totals: ToneCounts & {
    stations: number;
    sites: number;
    sitesNeedingAttention: number;
    drawKw: number;
    capacityKw: number;
  };
  sites: DashboardLoadManagementSite[];
  needsAction: Array<HealthStation & { siteId: string; siteName: string }>;
  needsActionCount: number;
}

export const DASHBOARD_LOAD_MANAGEMENT_KEY = ['dashboard', 'load-management'] as const;

/** Most severe first: the order of the count buttons, the bar and the legend is the reverse. */
const TONES: readonly StationLimitTone[] = ['in_force', 'waiting', 'wrong'];

function loadManagementPath(siteId: string, stationDbId?: string): string {
  const base = `/sites/${encodeURIComponent(siteId)}?tab=load-management`;
  return stationDbId == null ? base : `${base}&station=${encodeURIComponent(stationDbId)}`;
}

/** The color of a site: red with a red station or a draw above its capacity, yellow while one waits. */
export function siteTone(site: DashboardLoadManagementSite): StationLimitTone {
  if (site.overCapacity || site.counts.wrong > 0) return 'wrong';
  return site.counts.waiting > 0 ? 'waiting' : 'in_force';
}

/** The color of the whole card: the worst of its sites. */
export function verdictTone(data: DashboardLoadManagement): StationLimitTone {
  if (data.totals.sitesNeedingAttention > 0 || data.totals.wrong > 0) return 'wrong';
  return data.totals.waiting > 0 ? 'waiting' : 'in_force';
}

function Verdict({ data }: { data: DashboardLoadManagement }): React.JSX.Element {
  const { t } = useTranslation();
  const tone = verdictTone(data);
  const { wrong, waiting } = data.totals;
  const title =
    tone === 'wrong'
      ? t('dashboard.loadManagement.verdictRed', { count: data.totals.sitesNeedingAttention })
      : tone === 'waiting'
        ? t('dashboard.loadManagement.verdictYellow', { count: waiting })
        : t('dashboard.loadManagement.verdictGreen');
  const body =
    tone === 'wrong'
      ? `${t('dashboard.loadManagement.verdictRedStations', { count: wrong })} ${t('dashboard.loadManagement.verdictWaitingStations', { count: waiting })}`
      : tone === 'waiting'
        ? t('dashboard.loadManagement.verdictYellowBody')
        : t('dashboard.loadManagement.verdictGreenBody');
  return (
    <div
      role="status"
      className="flex items-start gap-3"
      data-testid="dashboard-lm-verdict"
      data-tone={tone}
    >
      <span
        className={cn('mt-1.5 h-3 w-3 shrink-0 rounded-full', STATION_LIMIT_TONE_FILL_CLASS[tone])}
        aria-hidden="true"
      />
      <div className="min-w-0 space-y-1">
        <p className={cn('text-lg font-semibold', STATION_LIMIT_TONE_TEXT_CLASS[tone])}>{title}</p>
        <p className="text-sm text-muted-foreground">{body}</p>
      </div>
    </div>
  );
}

function Legend(): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {TONES.map((tone) => (
        <span key={tone} className="inline-flex items-center gap-1.5">
          <span
            className={cn('h-2.5 w-2.5 rounded-sm', STATION_LIMIT_TONE_FILL_CLASS[tone])}
            aria-hidden="true"
          />
          {t(`dashboard.loadManagement.legend.${tone}`)}
        </span>
      ))}
    </p>
  );
}

function Totals({
  data,
  filter,
  onFilter,
}: {
  data: DashboardLoadManagement;
  filter: StationLimitTone | null;
  onFilter: (tone: StationLimitTone | null) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { totals } = data;
  const share = (n: number): number => (totals.stations > 0 ? (n / totals.stations) * 100 : 0);
  return (
    <div className="space-y-3">
      <div
        role="group"
        aria-label={t('dashboard.loadManagement.filterGroup')}
        className="grid grid-cols-1 gap-2 sm:grid-cols-3"
      >
        {TONES.map((tone) => (
          <Button
            key={tone}
            variant="outline"
            aria-pressed={filter === tone}
            data-testid={`dashboard-lm-count-${tone}`}
            className={cn('justify-start gap-2', filter === tone && 'bg-accent')}
            onClick={() => {
              onFilter(filter === tone ? null : tone);
            }}
          >
            <span
              className={cn('h-2.5 w-2.5 shrink-0 rounded-sm', STATION_LIMIT_TONE_FILL_CLASS[tone])}
              aria-hidden="true"
            />
            <span className="font-semibold tabular-nums">{formatNumber(totals[tone], 0)}</span>
            <span className="truncate">{t(`dashboard.loadManagement.count.${tone}`)}</span>
          </Button>
        ))}
      </div>
      <div
        role="img"
        aria-label={t('dashboard.loadManagement.stackLabel', {
          green: formatNumber(totals.in_force, 0),
          yellow: formatNumber(totals.waiting, 0),
          red: formatNumber(totals.wrong, 0),
          total: formatNumber(totals.stations, 0),
        })}
        className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
        data-testid="dashboard-lm-stack"
      >
        {TONES.map((tone) =>
          totals[tone] > 0 ? (
            <span
              key={tone}
              className={STATION_LIMIT_TONE_FILL_CLASS[tone]}
              style={{ width: `${String(share(totals[tone]))}%` }}
            />
          ) : null,
        )}
      </div>
      <p className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <span data-testid="dashboard-lm-totals">
          {t('dashboard.loadManagement.totalsStations', {
            count: totals.stations,
            stations: formatNumber(totals.stations, 0),
            sites: formatNumber(totals.sites, 0),
          })}
        </span>
        <span className="tabular-nums">
          {t('dashboard.loadManagement.totalDraw', {
            draw: formatNumber(totals.drawKw, 1),
            capacity: formatNumber(totals.capacityKw, 1),
          })}
        </span>
      </p>
      <Legend />
    </div>
  );
}

function SiteCard({ site }: { site: DashboardLoadManagementSite }): React.JSX.Element {
  const { t } = useTranslation();
  const tone = siteTone(site);
  const free =
    site.capacityKw > 0
      ? Math.max(0, ((site.capacityKw - site.drawKw) / site.capacityKw) * 100)
      : 0;
  const pill =
    site.counts.wrong > 0
      ? t('dashboard.loadManagement.pillRed', { count: site.counts.wrong })
      : site.overCapacity
        ? t('dashboard.loadManagement.overCapacity')
        : site.counts.waiting > 0
          ? t('dashboard.loadManagement.pillWaiting', { count: site.counts.waiting })
          : t('dashboard.loadManagement.pillInForce');
  const moreSquares = Math.max(0, site.stationCount - site.tones.length);
  const moreIssues = Math.max(0, site.issueStationCount - site.issues.length);
  return (
    <article
      className={cn(
        'h-full space-y-3 rounded-lg border border-t-4 bg-card p-4',
        STATION_LIMIT_TONE_EDGE_CLASS[tone],
      )}
      data-testid={`dashboard-lm-site-${site.siteId}`}
      data-tone={tone}
    >
      <div className="flex items-start justify-between gap-2">
        <Link
          to={loadManagementPath(site.siteId)}
          className="min-w-0 font-medium text-link wrap-anywhere hover:underline"
        >
          {site.siteName}
        </Link>
        <Badge variant={STATION_LIMIT_TONE_VARIANT[tone]} className="shrink-0 normal-case">
          {pill}
        </Badge>
      </div>
      <div className="space-y-1">
        <p className="flex flex-wrap justify-between gap-x-3 text-sm tabular-nums">
          <span>
            {t('dashboard.loadManagement.drawOfCapacity', {
              draw: formatNumber(site.drawKw, 1),
              capacity: formatNumber(site.capacityKw, 1),
            })}
          </span>
          <span className="text-muted-foreground">
            {t('dashboard.loadManagement.percentFree', { percent: formatNumber(free, 0) })}
          </span>
        </p>
        <PowerBar
          currentKw={site.drawKw}
          limitKw={site.capacityKw}
          maxKw={site.capacityKw}
          showFigures={false}
        />
      </div>
      {site.at == null ? (
        <p className="text-sm text-muted-foreground">{t('dashboard.loadManagement.noHealthYet')}</p>
      ) : (
        <>
          <div
            role="img"
            aria-label={t('dashboard.loadManagement.stackLabel', {
              green: formatNumber(site.counts.in_force, 0),
              yellow: formatNumber(site.counts.waiting, 0),
              red: formatNumber(site.counts.wrong, 0),
              total: formatNumber(site.stationCount, 0),
            })}
            className="flex flex-wrap items-center gap-1"
            data-testid={`dashboard-lm-squares-${site.siteId}`}
          >
            {site.tones.map((squareTone, i) => (
              <span
                key={i}
                className={cn('h-2.5 w-2.5 rounded-sm', STATION_LIMIT_TONE_FILL_CLASS[squareTone])}
                data-tone={squareTone}
              />
            ))}
            {moreSquares > 0 && (
              <span className="text-xs text-muted-foreground">{`+${formatNumber(moreSquares, 0)}`}</span>
            )}
          </div>
          {site.issues.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('dashboard.loadManagement.allHold', {
                count: site.stationCount,
                stations: formatNumber(site.stationCount, 0),
              })}
            </p>
          ) : (
            <ul className="space-y-1" data-testid={`dashboard-lm-issues-${site.siteId}`}>
              {site.issues.map((station) => {
                const first = station.limitStatus[0];
                return (
                  <li key={station.id} className="flex min-w-0 items-center gap-2 text-sm">
                    <span
                      className={cn(
                        'h-2.5 w-2.5 shrink-0 rounded-sm',
                        STATION_LIMIT_TONE_FILL_CLASS[stationLimitTone(station.limitStatus)],
                      )}
                      aria-hidden="true"
                    />
                    <Link
                      to={loadManagementPath(site.siteId, station.id)}
                      className="shrink-0 font-medium text-link hover:underline"
                    >
                      {station.stationId}
                    </Link>
                    {first != null && (
                      <span className="min-w-0 truncate text-muted-foreground">
                        {stationLimitStatusLabel(t, first)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {moreIssues > 0 && (
            <Link
              to={loadManagementPath(site.siteId)}
              className="text-sm text-link hover:underline"
            >
              {t('dashboard.loadManagement.moreIssues', {
                count: moreIssues,
                more: formatNumber(moreIssues, 0),
              })}
            </Link>
          )}
        </>
      )}
    </article>
  );
}

function SiteSlider({ sites }: { sites: DashboardLoadManagementSite[] }): React.JSX.Element {
  const { t } = useTranslation();
  const control = useRef<ScrollSnapControl>(null);
  const [state, setState] = useState<ScrollSnapState>({ current: 0, positions: 1 });
  return (
    <section className="space-y-3" aria-labelledby="dashboard-lm-sites-heading">
      <div className="flex items-center justify-between gap-2">
        <h3 id="dashboard-lm-sites-heading" className="text-sm font-semibold">
          {t('dashboard.loadManagement.sitesWorstFirst')}
        </h3>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label={t('dashboard.loadManagement.previousSites')}
            disabled={state.current <= 0}
            onClick={() => control.current?.previous()}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={t('dashboard.loadManagement.nextSites')}
            disabled={state.current >= state.positions - 1}
            onClick={() => control.current?.next()}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <ScrollSnapRow
        testId="dashboard-lm-sites"
        controlRef={control}
        onStateChange={setState}
        keyboardLabel={t('dashboard.loadManagement.sitesLabel')}
        gap="gap-4"
        itemClassName="w-full md:w-[calc((100%-1rem)/2)] lg:w-[calc((100%-2rem)/3)]"
        items={sites.map((site) => ({ id: site.siteId, content: <SiteCard site={site} /> }))}
      />
    </section>
  );
}

function NeedsAction({ data }: { data: DashboardLoadManagement }): React.JSX.Element {
  const { t } = useTranslation();
  const { pageItems, page, totalPages, setPage } = useClientPage(data.needsAction);
  return (
    <section className="space-y-3" aria-labelledby="dashboard-lm-needs-action-heading">
      <h3 id="dashboard-lm-needs-action-heading" className="text-sm font-semibold">
        {t('dashboard.loadManagement.needsAction')}
      </h3>
      {data.needsAction.length === 0 ? (
        <EmptyState>{t('dashboard.loadManagement.needsActionNone')}</EmptyState>
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table data-testid="dashboard-lm-needs-action">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('dashboard.loadManagement.columns.station')}</TableHead>
                  <TableHead>{t('dashboard.loadManagement.columns.site')}</TableHead>
                  <TableHead>{t('dashboard.loadManagement.columns.problem')}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t('dashboard.loadManagement.openStation')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pageItems.map((station) => {
                  const first = station.limitStatus[0];
                  return (
                    <TableRow
                      key={station.id}
                      data-testid={`dashboard-lm-red-${station.stationId}`}
                    >
                      <TableCell>
                        <Link
                          to={loadManagementPath(station.siteId, station.id)}
                          className="font-medium text-link hover:underline"
                        >
                          {station.stationId}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Link
                          to={loadManagementPath(station.siteId)}
                          className="hover:underline wrap-anywhere"
                        >
                          {station.siteName}
                        </Link>
                      </TableCell>
                      <TableCell className="min-w-48">
                        {first != null && stationLimitStatusSummary(t, first)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Link
                          to={`/stations/${encodeURIComponent(station.id)}`}
                          className="whitespace-nowrap text-link hover:underline"
                        >
                          {t('dashboard.loadManagement.openStation')}
                        </Link>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          {data.needsActionCount > data.needsAction.length && (
            <p
              className="text-sm text-muted-foreground"
              data-testid="dashboard-lm-needs-action-capped"
            >
              {t('dashboard.loadManagement.needsActionCapped', {
                shown: formatNumber(data.needsAction.length, 0),
                total: formatNumber(data.needsActionCount, 0),
              })}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function HealthBody({ data }: { data: DashboardLoadManagement }): React.JSX.Element {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<StationLimitTone | null>(null);
  const sites = filter == null ? data.sites : data.sites.filter((s) => s.counts[filter] > 0);
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <Verdict data={data} />
        <Totals data={data} filter={filter} onFilter={setFilter} />
      </div>
      {sites.length === 0 ? (
        <EmptyState>{t('dashboard.loadManagement.filterEmpty')}</EmptyState>
      ) : (
        <SiteSlider key={filter ?? 'all'} sites={sites} />
      )}
      <NeedsAction data={data} />
    </div>
  );
}

/**
 * The Load Management health card of the Dashboard: a verdict colored by the
 * worst site, the stations by color (each count filters the sites), the sites
 * worst first in a slider and the stations that need action. It reads the
 * health each load management cycle stores, and only while it is shown.
 */
export function LoadManagementWidget(): React.JSX.Element {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: DASHBOARD_LOAD_MANAGEMENT_KEY,
    queryFn: () => api.get<DashboardLoadManagement>('/v1/dashboard/load-management'),
    refetchInterval: 60_000,
  });
  let body: React.JSX.Element;
  if (query.isLoading) {
    body = <LoadingLogo size="inline" />;
  } else if (query.isError || query.data == null) {
    body = <LoadErrorRetry onRetry={() => void query.refetch()} />;
  } else if (query.data.sites.length === 0) {
    body = (
      <div className="space-y-2" data-testid="dashboard-lm-empty">
        <EmptyState>{t('dashboard.loadManagement.noSites')}</EmptyState>
        <p className="text-center text-sm">
          <Link to="/sites" className="text-link hover:underline">
            {t('dashboard.loadManagement.openSites')}
          </Link>
        </p>
      </div>
    );
  } else {
    body = <HealthBody data={query.data} />;
  }
  return (
    <Card data-testid="load-management-widget">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-1.5">
          {t('dashboard.loadManagement.title')}
          <InfoTooltip
            content={<div className="max-w-56">{t('dashboard.loadManagement.info')}</div>}
          />
        </CardTitle>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
}
