// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useToast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';

/**
 * The one inline result line of an action that keeps its view on screen: a
 * done state ("Test succeeded", "Password changed", "Reset link sent") with
 * `tone="success"` (`role="status"`), or the failure line of the same result
 * with `tone="error"` (`role="alert"`).
 */
export function StatusMessage({
  tone,
  children,
  className,
  'data-testid': testId,
}: {
  tone: 'success' | 'error';
  children: React.ReactNode;
  className?: string | undefined;
  'data-testid'?: string;
}): React.JSX.Element {
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('text-sm', tone === 'error' ? 'text-destructive' : 'text-success', className)}
      data-testid={testId}
    >
      {children}
    </p>
  );
}

/**
 * The one success message of a save that keeps its form on screen, shown next
 * to the Save button once the save succeeded and nothing changed since
 * ("Saved successfully", `common.saved`). Pass children only for a message that
 * says more than that (for example "Storage settings saved."). A save that
 * closes its form (a dialog, an edit mode, a navigation) raises a success toast
 * with the same text instead.
 */
export function SavedMessage({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <StatusMessage
      tone="success"
      className={cn('saved-message', className)}
      data-testid="saved-message"
    >
      {children ?? t('common.saved')}
    </StatusMessage>
  );
}

/**
 * The success toast of a create page, raised as the new record opens
 * ("Created successfully", `common.createdSuccessfully`).
 */
export function useCreatedToast(): () => void {
  const { t } = useTranslation();
  const { toast } = useToast();
  return () => {
    toast({ variant: 'success', title: t('common.createdSuccessfully') });
  };
}

/**
 * The success toast of a save that closes its form (a dialog, an edit mode or
 * a navigation), with the same "Saved successfully" text as `SavedMessage`.
 */
export function useSavedToast(): () => void {
  const { t } = useTranslation();
  const { toast } = useToast();
  return () => {
    toast({ variant: 'success', title: t('common.saved') });
  };
}
