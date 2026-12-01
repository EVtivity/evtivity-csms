// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AllocationBar } from './AllocationBar';
import { FactPair } from './FactPair';
import { FactRow } from './FactRow';
import { capacityValue } from './infrastructure-detail-format';
import { type DetailCircuit } from './infrastructure-detail-tree';

/** The facts of a circuit. */
export function CircuitFacts({ circuit }: { circuit: DetailCircuit }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindCircuit')}</FactPair>
        <FactPair label={t('loadManagement.breakerRating')}>{circuit.breakerRatingAmps}A</FactPair>
        {circuit.voltageV != null && (
          <FactPair label={t('loadManagement.voltage')}>{circuit.voltageV}V</FactPair>
        )}
      </div>
      <FactRow label={t('loadManagement.capacity')}>{capacityValue(t, circuit)}</FactRow>
      <AllocationBar currentKw={circuit.currentDrawKw} limitKw={circuit.maxContinuousKw} />
    </>
  );
}
