// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type * as React from 'react';
import { PageHeader, type PageBack } from '@/components/PageHeader';
import { ErrorState } from '@/components/ui/content-state';

type DetailLoadErrorProps = PageBack & {
  title: React.ReactNode;
  /** What the request of the record failed with. */
  error: unknown;
  /** Loads the record again. */
  onRetry: () => unknown;
};

/**
 * The page of a record that did not load: Back and the title of its kind, then "not found" for a
 * 404 or an id of the wrong form (400), and for every other error that it could not be loaded, with Retry. Shown while there
 * is no record (`record == null`): a failed refresh keeps the record already on the page.
 */
export function DetailLoadError({
  error,
  onRetry,
  ...header
}: DetailLoadErrorProps): React.JSX.Element {
  return (
    <div className="space-y-4">
      <PageHeader {...header} />
      <ErrorState
        error={error}
        onRetry={() => {
          void onRetry();
        }}
      />
    </div>
  );
}
