// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import type { LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isMissingRecord, missingRecordMessage } from '@/lib/error-message';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { LoadingLogo } from '@/components/loading-logo';

/** Loading state of a card or list: the animated logo, `role="status"`. */
export function LoadingState(): React.JSX.Element {
  return <LoadingLogo size="inline" />;
}

interface ErrorStateProps {
  /** Reloads the data; shows an outline Retry button. */
  onRetry?: (() => void) | undefined;
  /** Replaces the standard "Failed to load data" text. */
  message?: React.ReactNode;
  /** What the request failed with: a record that does not exist is named, with no Retry. */
  error?: unknown;
  /** Replaces the standard Retry label. */
  retryLabel?: React.ReactNode;
  className?: string | undefined;
  /** Replaces the `error-state` test id (a page test that tells two errors apart). */
  testId?: string | undefined;
}

/** Load error of a card or list: the message and Retry, centered, `role="alert"`. */
export function ErrorState({
  onRetry,
  message,
  error,
  retryLabel,
  className,
  testId = 'error-state',
}: ErrorStateProps): React.JSX.Element {
  const { t } = useTranslation();
  const missing = isMissingRecord(error);
  return (
    <div
      role="alert"
      data-testid={testId}
      className={cn('flex flex-col items-center gap-3 py-6 text-center', className)}
    >
      <p className={cn('text-sm', missing ? 'text-muted-foreground' : 'text-destructive')}>
        {missing ? missingRecordMessage(error, t) : (message ?? t('common.loadError'))}
      </p>
      {onRetry != null && !missing && (
        <Button type="button" variant="outline" onClick={onRetry}>
          {retryLabel ?? t('common.retry')}
        </Button>
      )}
    </div>
  );
}

interface EmptyStateProps {
  /** A small muted icon above the title. */
  icon?: LucideIcon | undefined;
  /** The main line; with a description it is the title. */
  title?: React.ReactNode;
  /** One help sentence: what belongs here or how to start. */
  description?: React.ReactNode;
  /** The first action to take, such as adding the first record. */
  action?: React.ReactNode;
  /** The one-line form: a single centered muted text. */
  children?: React.ReactNode;
  className?: string | undefined;
  /** Replaces the `empty-state` test id. */
  testId?: string | undefined;
}

/**
 * Nothing to show in a card body, list or table:
 * centered, with an optional small icon, a title, one help sentence and an
 * action. With only `children` it is one centered muted line.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  children,
  className,
  testId = 'empty-state',
}: EmptyStateProps): React.JSX.Element {
  if (Icon == null && title == null && description == null && action == null) {
    return (
      <p
        data-testid={testId}
        className={cn('py-6 text-center text-sm text-muted-foreground', className)}
      >
        {children}
      </p>
    );
  }
  return (
    <div
      data-testid={testId}
      className={cn(
        'mx-auto flex max-w-md flex-col items-center gap-2 py-8 text-center',
        className,
      )}
    >
      {Icon != null && <Icon className="h-8 w-8 text-muted-foreground" aria-hidden="true" />}
      {title != null && <p className="text-sm font-semibold">{title}</p>}
      {description != null && <p className="text-sm text-muted-foreground">{description}</p>}
      {children != null && <p className="text-sm text-muted-foreground">{children}</p>}
      {action != null && (
        <div className="mt-2 flex flex-wrap justify-center gap-2 *:grow sm:*:grow-0">{action}</div>
      )}
    </div>
  );
}
