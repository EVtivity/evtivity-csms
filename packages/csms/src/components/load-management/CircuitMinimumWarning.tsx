// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { formatNumber } from '@/lib/formatting';

/** Says that a circuit gives less than one vehicle needs (`circuit-minimum.ts`); it blocks nothing. */
export function CircuitMinimumWarning({
  capacityKw,
  minimumKw,
}: {
  capacityKw: number;
  minimumKw: number;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Alert variant="warning" data-testid="circuit-minimum-warning">
      <AlertTriangle className="h-4 w-4" aria-hidden="true" />
      <AlertDescription>
        {t('loadManagement.circuitBelowMinimum', {
          capacity: formatNumber(capacityKw, 1),
          minimum: formatNumber(minimumKw, 1),
        })}
      </AlertDescription>
    </Alert>
  );
}
