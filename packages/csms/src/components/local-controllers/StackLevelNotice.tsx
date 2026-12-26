// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { Alert, AlertDescription } from '@/components/ui/alert';

/**
 * The warning about chargers that do not report their highest stack level, on the station page
 * (no `stations`: the station itself) and on the page of its Local Controller, which names them.
 */
export function StackLevelNotice({
  stations,
}: {
  stations?: readonly { id: string; stationId: string }[];
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (stations?.length === 0) return null;
  return (
    <Alert variant="warning" data-testid="lc-stack-level">
      <AlertTriangle className="h-4 w-4" />
      <AlertDescription>
        <p>{t('localControllers.stackLevelUnknown', { count: stations?.length ?? 1 })}</p>
        {stations != null && (
          <ul className="list-disc pl-5">
            {stations.map((s) => (
              <li key={s.id}>
                <EntityLink to={`/stations/${s.id}`} className="text-link hover:underline">
                  {s.stationId}
                </EntityLink>
              </li>
            ))}
          </ul>
        )}
      </AlertDescription>
    </Alert>
  );
}
