// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect } from 'react';
import { useBlocker, type Location } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { hasUnsavedChanges, requestStarted, watchForms } from '@/lib/unsaved-changes';

/** The URL parameters whose change shows another panel in place of the current one. */
const PANEL_PARAMS = ['tab', 'sub', 'plan', 'depotTab'];

type Leaving = 'page' | 'panel' | null;

/** What a navigation takes away: the page, one inner panel, or nothing (a filter, a sort). */
export function leavingOf(
  current: Pick<Location, 'pathname' | 'search'>,
  next: Pick<Location, 'pathname' | 'search'>,
): Leaving {
  if (current.pathname !== next.pathname) return 'page';
  const before = new URLSearchParams(current.search);
  const after = new URLSearchParams(next.search);
  const changed = PANEL_PARAMS.filter((name) => before.get(name) !== after.get(name));
  if (changed.length === 0) return null;
  return changed.includes('tab') ? 'page' : 'panel';
}

/**
 * Asks before a link, a tab or the back button leaves a form with unsaved
 * changes, on every page (`lib/unsaved-changes.ts`). Mounted once, inside the
 * router.
 */
export function UnsavedChangesQuestion(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  useEffect(() => watchForms(), []);
  // `requestSucceeded` runs in `lib/query.ts`, before the page of the save navigates away.
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type !== 'updated') return;
        if (event.action.type === 'pending') requestStarted();
      }),
    [queryClient],
  );
  // Closing the browser tab or reloading: the browser shows its own question.
  useEffect(() => {
    const onLeave = (event: BeforeUnloadEvent): void => {
      if (hasUnsavedChanges()) event.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => {
      window.removeEventListener('beforeunload', onLeave);
    };
  }, []);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const leaving = leavingOf(currentLocation, nextLocation);
    return leaving != null && hasUnsavedChanges(leaving === 'panel');
  });

  return (
    <ConfirmDialog
      open={blocker.state === 'blocked'}
      onOpenChange={(open) => {
        if (!open && blocker.state === 'blocked') blocker.reset();
      }}
      title={t('common.unsavedChangesTitle')}
      description={t('common.unsavedChangesDescription')}
      confirmLabel={t('common.leaveWithoutSaving')}
      cancelLabel={t('common.keepEditing')}
      onConfirm={() => {
        if (blocker.state === 'blocked') blocker.proceed();
        // The question closes with the blocker. Closing it here too would call `reset`, and Back,
        // which leaves a moment later, would be stopped again.
        return false;
      }}
    />
  );
}
