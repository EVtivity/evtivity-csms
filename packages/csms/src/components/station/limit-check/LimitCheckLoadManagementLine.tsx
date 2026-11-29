// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { useHasPermission } from '@/lib/auth';
import { formatDateTime } from '@/lib/timezone';
import { METHOD_STATUS_VARIANT, type LimitMethodStatusView } from './limit-check-types';

interface Props {
  stationId: string;
  status: LimitMethodStatusView;
  timezone: string;
}

/** The site Load Management tab with the station's row in view. */
export function loadManagementPath(siteId: string, stationId: string): string {
  return `/sites/${siteId}?tab=load-management&station=${encodeURIComponent(stationId)}`;
}

/** Where the station sits in load management and the limit method it is held with. */
export function LimitCheckLoadManagementLine({
  stationId,
  status,
  timezone,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const canReadLoadManagement = useHasPermission('loadManagement:read');
  const lm = status.loadManagement;
  const link =
    canReadLoadManagement && lm.siteId != null ? (
      <Link
        to={loadManagementPath(lm.siteId, stationId)}
        className="text-sm text-link hover:underline"
        data-testid="limit-check-open-load-management"
      >
        {t('limitCheck.lm.open')}
      </Link>
    ) : null;
  return (
    <div className="space-y-1 text-sm" data-testid="limit-check-load-management">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t('limitCheck.lm.title')}</span>
        <Badge variant={lm.enabled ? 'success' : 'outline'}>
          {lm.enabled ? t('limitCheck.lm.on') : t('limitCheck.lm.off')}
        </Badge>
        {canReadLoadManagement && lm.onCircuit && lm.circuitName != null && (
          <span className="text-muted-foreground" data-testid="limit-check-circuit">
            {t('limitCheck.lm.circuitAt', { circuit: lm.circuitName, site: lm.siteName ?? '' })}
          </span>
        )}
        {link}
      </div>
      {!lm.onCircuit ? (
        <p className="text-muted-foreground" data-testid="limit-check-lm-state">
          {t('limitCheck.lm.notOnCircuit')}
        </p>
      ) : !lm.enabled ? (
        <p className="text-muted-foreground" data-testid="limit-check-lm-state">
          {t('limitCheck.lm.offNote')}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2" data-testid="limit-method-status">
        <span className="font-medium">{t('limitCheck.methodStatus')}</span>
        <span>
          {status.method != null
            ? t(`limitCheck.methods.${status.method}` as const)
            : t('limitCheck.lm.defaultMethod')}
        </span>
        <Badge variant={METHOD_STATUS_VARIANT[status.status]}>
          {t(`limitCheck.methodStatuses.${status.status}` as const)}
        </Badge>
        {status.status === 'confirmed' && status.appliedAt != null && (
          <span className="text-muted-foreground">
            {t('limitCheck.lm.confirmedAt', { time: formatDateTime(status.appliedAt, timezone) })}
          </span>
        )}
      </div>
    </div>
  );
}
