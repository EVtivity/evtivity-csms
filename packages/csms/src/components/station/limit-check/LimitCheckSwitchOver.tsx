// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type { LimitSwitchOverView } from './limit-check-types';

/** The move of a station to the method an operator applied: new limits in force, old ones cleared. */
export function LimitCheckSwitchOver({
  switchOver,
}: {
  switchOver: LimitSwitchOverView;
}): React.JSX.Element {
  const { t } = useTranslation();
  if (!switchOver.managed) {
    return (
      <Alert variant="info" data-testid="limit-check-switch-over">
        <Info className="h-4 w-4" aria-hidden="true" />
        <AlertDescription>{t('limitCheck.switchOver.notManaged')}</AlertDescription>
      </Alert>
    );
  }
  const next = switchOver.newLimits;
  const problems = next?.problems ?? [];
  const body = (
    <div>
      <AlertTitle>
        {switchOver.done ? t('limitCheck.switchOver.done') : t('limitCheck.switchOver.title')}
      </AlertTitle>
      <AlertDescription>
        <ul className="space-y-1">
          <li data-testid="limit-check-switch-over-new">
            {next == null
              ? t('limitCheck.switchOver.newPending')
              : next.kind === 'evse_defaults'
                ? t('limitCheck.switchOver.newEvses', { inForce: next.inForce, total: next.total })
                : next.inForce === 1
                  ? t('limitCheck.switchOver.newStationInForce')
                  : t('limitCheck.switchOver.newStationPending')}
          </li>
          <li data-testid="limit-check-switch-over-old">
            {switchOver.oldLimitsWaiting > 0
              ? t('limitCheck.switchOver.oldWaiting', { count: switchOver.oldLimitsWaiting })
              : t('limitCheck.switchOver.oldCleared')}
          </li>
          {problems.map((p) => (
            <li key={`${String(p.evseId)}-${p.reason}`}>
              {p.evseId === 0
                ? t(`limitCheck.switchOver.stationProblem.${p.reason}` as const)
                : t(`limitCheck.switchOver.evseProblem.${p.reason}` as const, { evse: p.evseId })}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </div>
  );
  if (switchOver.done) {
    return (
      <Alert variant="success" className="items-start" data-testid="limit-check-switch-over">
        <CheckCircle2 className="mt-0.5 h-4 w-4" aria-hidden="true" />
        {body}
      </Alert>
    );
  }
  if (problems.length > 0) {
    return (
      <Alert variant="warning" className="items-start" data-testid="limit-check-switch-over">
        <AlertTriangle className="mt-0.5 h-4 w-4" aria-hidden="true" />
        {body}
      </Alert>
    );
  }
  return (
    <Alert variant="info" className="items-start" data-testid="limit-check-switch-over">
      <Info className="mt-0.5 h-4 w-4" aria-hidden="true" />
      {body}
    </Alert>
  );
}
