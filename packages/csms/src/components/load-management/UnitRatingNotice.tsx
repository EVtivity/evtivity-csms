// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { EntityLink } from '@/components/entity-link';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { SaveError } from '@/components/ui/field-error';
import { getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

/** A unit whose rating may not be held, because EVSEs lack the value it counts them by. */
export interface UnitWithoutRatings {
  /** Station row id, for the link. */
  stationDbId: string;
  /** OCPP station identifier; left out where the page shows one station. */
  stationId?: string;
  unitId: string;
  unitName: string;
  evseNumbers: number[];
}

const LINK = 'font-medium underline wrap-anywhere';

function connectorsTab(stationDbId: string): string {
  return `/stations/${stationDbId}?tab=connectors`;
}

/**
 * The warning that names the EVSEs without a value, for the Load Management page and the unit
 * cards. Renders nothing without one, so it goes away once every value is entered.
 */
export function UnitRatingNotice({
  units,
}: {
  units: readonly UnitWithoutRatings[];
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (units.length === 0) return null;
  return (
    <Alert variant="warning" className="items-start" data-testid="unit-ratings-missing">
      <AlertTriangle className="mt-0.5" />
      <div className="min-w-0 space-y-3">
        <div className="space-y-1">
          <AlertTitle>{t('loadManagement.unitRatingMissingTitle')}</AlertTitle>
          <AlertDescription>{t('loadManagement.unitRatingMissingLead')}</AlertDescription>
        </div>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {units.map((unit) => (
            <li key={unit.unitId} className="wrap-anywhere">
              {unit.stationId != null && `${unit.stationId}, `}
              {unit.unitName}
              {': '}
              <EntityLink to={connectorsTab(unit.stationDbId)} className={LINK}>
                {unit.evseNumbers.map((id) => t('charts.evse', { id })).join(', ')}
              </EntityLink>
            </li>
          ))}
        </ul>
      </div>
    </Alert>
  );
}

/** True for a save the API refused because EVSEs of the unit lack a value. */
export function isUnitRatingMissing(error: unknown): boolean {
  return error != null && getApiErrorCode(error) === 'UNIT_RATING_NEEDS_EVSE_VALUES';
}

/** The refused save of a unit window: which EVSEs lack a value, and the way to them. */
export function UnitRatingError({
  error,
  stationDbId,
}: {
  error: unknown;
  stationDbId: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <SaveError>
      {getErrorMessage(error, t)}{' '}
      <EntityLink to={connectorsTab(stationDbId)} className={LINK}>
        {t('stations.evseConnectorsTab')}
      </EntityLink>
    </SaveError>
  );
}
