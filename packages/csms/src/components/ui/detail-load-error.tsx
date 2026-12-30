// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type * as React from 'react';
import { DetailPage, type DetailPageBack } from '@/components/ui/detail-page';
import { ErrorState } from '@/components/ui/content-state';

export type DetailLoadErrorProps = DetailPageBack & {
  title: React.ReactNode;
  /** What the request of the record failed with. */
  error: unknown;
  /** Loads the record again. */
  onRetry: () => unknown;
  /** Replaces the standard text of an error that is not "not found". */
  message?: React.ReactNode;
};

/**
 * The page of a record that did not load: Back and the title of its kind, then "not found" for a
 * 404 or an id of the wrong form (400), and for every other error that it could not be loaded, with Retry. Shown while there
 * is no record (`record == null`): a failed refresh keeps the record already on the page.
 */
export function DetailLoadError({
  error,
  onRetry,
  message,
  ...page
}: DetailLoadErrorProps): React.JSX.Element {
  return (
    <DetailPage {...page}>
      <ErrorState
        error={error}
        message={message}
        onRetry={() => {
          void onRetry();
        }}
      />
    </DetailPage>
  );
}
