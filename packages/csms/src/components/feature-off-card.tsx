// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Card, CardContent } from '@/components/ui/card';

/** In place of the content of a page whose feature is off: says so, and where to turn it on. */
export function FeatureOffCard({ children }: { children: string }): React.JSX.Element {
  return (
    <Card>
      <CardContent className="p-6 text-center text-muted-foreground">{children}</CardContent>
    </Card>
  );
}
