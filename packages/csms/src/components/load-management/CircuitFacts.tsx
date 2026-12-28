// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { formatNumber } from '@/lib/formatting';
import { AllocationBar } from './AllocationBar';
import { treeCircuitMinimumKwMissed } from './circuit-minimum';
import { CircuitMinimumWarning } from './CircuitMinimumWarning';
import { FactPair } from './FactPair';
import { FactRow } from './FactRow';
import { type DetailCircuit, type DetailNode } from './infrastructure-detail-tree';
import { circuitCapacityFormula } from './infrastructure-formulas';

/** The facts of a circuit; `panel` is the panel it is on, for its capacity calculation. */
export function CircuitFacts({
  circuit,
  panel,
}: {
  circuit: DetailCircuit;
  panel: DetailNode | null;
}): React.JSX.Element {
  const { t } = useTranslation();
  const capacityTip = panel == null ? null : circuitCapacityFormula(t, circuit, panel);
  const missedMinimumKw = panel == null ? null : treeCircuitMinimumKwMissed(circuit, panel);
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindCircuit')}</FactPair>
        <FactPair label={t('loadManagement.breakerRating')}>{circuit.breakerRatingAmps} A</FactPair>
        {circuit.voltageV != null && (
          <FactPair label={t('loadManagement.voltage')}>{circuit.voltageV} V</FactPair>
        )}
      </div>
      <FactRow label={t('loadManagement.capacity')} tip={capacityTip}>
        <span className="tabular-nums">{`${formatNumber(circuit.maxContinuousKw, 1)} kW`}</span>
        {(circuit.totalConnectedKw ?? 0) > circuit.maxContinuousKw &&
          circuit.maxContinuousKw > 0 && (
            <Badge variant="warning" className="ml-2" data-testid="circuit-oversubscribed">
              {`${t('loadManagement.oversubscribed')} ${formatNumber((circuit.totalConnectedKw ?? 0) / circuit.maxContinuousKw, 2)}x`}
            </Badge>
          )}
      </FactRow>
      {missedMinimumKw != null && (
        <CircuitMinimumWarning capacityKw={circuit.maxContinuousKw} minimumKw={missedMinimumKw} />
      )}
      <AllocationBar value={circuit.currentDrawKw} limit={circuit.maxContinuousKw} />
    </>
  );
}
