// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export interface UnboundBreachNode {
  nodeId: string;
  stationIds: string[];
}

/** Every station of the breach once, in natural order (CS-2 before CS-10). */
export function breachStationIds(nodes: readonly UnboundBreachNode[], locale: string): string[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  return [...new Set(nodes.flatMap((n) => n.stationIds))].sort((a, b) => collator.compare(a, b));
}

/** The destructive alert naming every station load management cannot bound that puts a component over its limit. */
export function UnboundBreachAlert({
  nodes,
}: {
  nodes: readonly UnboundBreachNode[];
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const stationIds = breachStationIds(nodes, i18n.language);
  return (
    <Alert variant="destructive" className="items-start" data-testid="unbound-breach">
      <AlertCircle className="mt-0.5" />
      <div className="min-w-0 space-y-3">
        <div className="space-y-1">
          <AlertTitle>{t('loadManagement.unboundBreachTitle')}</AlertTitle>
          <AlertDescription>{t('loadManagement.unboundBreachLead')}</AlertDescription>
        </div>
        <ul className="list-disc space-y-0.5 pl-5 text-sm" data-testid="unbound-breach-stations">
          {stationIds.map((id) => (
            <li key={id} className="wrap-anywhere">
              {id}
            </li>
          ))}
        </ul>
      </div>
    </Alert>
  );
}
