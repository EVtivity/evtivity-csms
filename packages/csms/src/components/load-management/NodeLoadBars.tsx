// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { PowerBar } from './PowerBar';
import { type DetailNode } from './infrastructure-detail-tree';

/**
 * The load bars of the phases of a three-phase panel or transformer (each phase keeps a
 * third of the safety margin), none elsewhere: the bar of the whole node is in `MarginFacts`.
 * Plain bars without calculation tooltips.
 */
export function NodeLoadBars({ node }: { node: DetailNode }): React.JSX.Element | null {
  const { t } = useTranslation();
  const phaseLoad = node.phaseLoad;
  const perPhase = node.perPhaseCapacityKw;
  if (node.phases !== 3 || phaseLoad == null || perPhase == null) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{t('loadManagement.perPhaseUtilization')}</p>
      {(['L1', 'L2', 'L3'] as const).map((phase) => (
        <PowerBar
          key={phase}
          currentKw={phaseLoad[phase]}
          limitKw={Math.max(0, perPhase - node.safetyMarginKw / 3)}
          maxKw={perPhase}
          label={phase}
        />
      ))}
    </div>
  );
}
