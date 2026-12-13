// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import type { StationLimitIssue } from '@evtivity/load-rules/station-limit-status';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { STATION_LIMIT_TONE_VARIANT, stationLimitTone } from './station-limit-colors';

const stationsOf = (issue: StationLimitIssue): { stations: string } => ({
  stations: (issue.stations ?? []).join(', '),
});

/** The label of one state of a station limit: "Waiting for Reading", "Waiting for CS-1". */
export function stationLimitStatusLabel(t: TFunction, issue: StationLimitIssue): string {
  return t(`loadManagement.limitStatus.${issue.state}.label`, stationsOf(issue));
}

/** What happened, in one sentence; a reset limit names the reboot, clear or settings change. */
export function stationLimitStatusSummary(t: TFunction, issue: StationLimitIssue): string {
  return issue.cause === 'limit_reset'
    ? t('loadManagement.limitStatus.resetCause')
    : t(`loadManagement.limitStatus.${issue.state}.summary`, stationsOf(issue));
}

/** What load management does meanwhile and what ends it, in two sentences. */
export function stationLimitStatusMeanwhile(t: TFunction, issue: StationLimitIssue): string {
  return issue.cause === 'limit_reset'
    ? t('loadManagement.limitStatus.resetMeanwhile')
    : t(`loadManagement.limitStatus.${issue.state}.meanwhile`, stationsOf(issue));
}

/**
 * The one badge of a station's limit status, on the station row, the station
 * pane header and the Dashboard: the most severe issue, colored by its
 * severity. Nothing while every limit is in force. Its explanation is the
 * inline `StationLimitStatusMessage`, never hover text.
 */
export function StationLimitStatusBadge({
  issues,
  testId = 'station-limit-status',
}: {
  /** Most severe first, as the API sends them. */
  issues: readonly StationLimitIssue[] | undefined;
  testId?: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const first = issues?.[0];
  if (first == null) return null;
  return (
    <Badge
      variant={STATION_LIMIT_TONE_VARIANT[stationLimitTone(issues)]}
      className="shrink-0 normal-case"
      data-testid={testId}
      data-state={first.state}
    >
      {stationLimitStatusLabel(t, first)}
    </Badge>
  );
}

function MessageBody({ issues }: { issues: readonly StationLimitIssue[] }): React.JSX.Element {
  const { t } = useTranslation();
  const [first, ...rest] = issues;
  if (first == null) return <></>;
  return (
    <AlertDescription className="space-y-1">
      <p>{`${stationLimitStatusSummary(t, first)} ${stationLimitStatusMeanwhile(t, first)}`}</p>
      {rest.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5" data-testid="station-limit-status-others">
          {rest.map((issue) => (
            <li key={issue.state}>{stationLimitStatusSummary(t, issue)}</li>
          ))}
        </ul>
      )}
    </AlertDescription>
  );
}

/**
 * The inline explanation under the station pane header badges: what happened,
 * what load management does meanwhile and what ends it for the most severe
 * issue, then each other issue in one sentence. Nothing while in force.
 */
export function StationLimitStatusMessage({
  issues,
}: {
  issues: readonly StationLimitIssue[] | undefined;
}): React.JSX.Element | null {
  const first = issues?.[0];
  if (issues == null || first == null) return null;
  const testId = 'station-limit-status-message';
  // The same tone as the badge and the tree icon: red when something is wrong, yellow while waiting.
  if (stationLimitTone(issues) === 'wrong') {
    return (
      <Alert variant="destructive" role="status" data-testid={testId} data-state={first.state}>
        <AlertCircle className="h-4 w-4" />
        <MessageBody issues={issues} />
      </Alert>
    );
  }
  return (
    <Alert variant="warning" role="status" data-testid={testId} data-state={first.state}>
      <AlertTriangle className="h-4 w-4" />
      <MessageBody issues={issues} />
    </Alert>
  );
}
