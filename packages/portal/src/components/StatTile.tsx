// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { LucideIcon } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';

/** One figure of a session (duration, cost, energy). A long label grows the tile. */
export function StatTile({
  icon: Icon,
  label,
  value,
  testId,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  testId?: string;
}): React.JSX.Element {
  return (
    <Card>
      <CardContent className="flex h-full flex-col items-center p-3 text-center">
        <Icon className="mb-1 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <p className="flex min-h-8 w-full grow items-center justify-center text-xs text-muted-foreground wrap-anywhere">
          {label}
        </p>
        <p className="text-base font-bold" data-testid={testId}>
          {value}
        </p>
      </CardContent>
    </Card>
  );
}
