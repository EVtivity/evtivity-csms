// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { formatNumber } from '@/lib/formatting';

/** Names each panel and transformer whose stored safety margin stops all charging below it. */
export function SafetyMarginAlert({
  nodes,
}: {
  nodes: readonly { id: string; name: string; maxContinuousKw: number; safetyMarginKw: number }[];
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (nodes.length === 0) return null;
  return (
    <Alert variant="destructive" className="items-start" data-testid="safety-margin-alert">
      <AlertCircle className="mt-0.5" />
      <div className="min-w-0 space-y-1">
        <AlertTitle>{t('loadManagement.safetyMarginAlertTitle')}</AlertTitle>
        {nodes.map((node) => (
          <AlertDescription key={node.id}>
            {t('loadManagement.safetyMarginAlert', {
              name: node.name,
              margin: `${formatNumber(node.safetyMarginKw, 1)} kW`,
              capacity: `${formatNumber(node.maxContinuousKw, 1)} kW`,
            })}
          </AlertDescription>
        ))}
      </div>
    </Alert>
  );
}
