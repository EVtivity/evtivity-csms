// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { PowerBar } from './PowerBar';
import { type DetailNode } from './infrastructure-detail-tree';
import { limitAfterMargin } from './safety-margin';

/**
 * The load bars of a panel or transformer: per phase for three-phase (each phase keeps a
 * third of the safety margin), plus the credit.
 * Plain bars without calculation tooltips.
 */
export function NodeLoadBars({ node }: { node: DetailNode }): React.JSX.Element {
  const { t } = useTranslation();
  const creditKw = node.supplyCreditKw ?? 0;
  const total = (
    <PowerBar
      currentKw={node.currentDrawKw}
      limitKw={limitAfterMargin(node)}
      maxKw={node.maxContinuousKw}
      creditKw={creditKw}
    />
  );
  const phaseLoad = node.phaseLoad;
  const perPhase = node.perPhaseCapacityKw;
  if (node.phases === 3 && phaseLoad != null && perPhase != null) {
    return (
      <div className="space-y-1">
        {creditKw > 0 && total}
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
  return total;
}
