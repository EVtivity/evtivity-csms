// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import {
  CheckCircle2,
  CircleDashed,
  Clock,
  MinusCircle,
  TriangleAlert,
  XCircle,
} from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

export type CheckListState =
  | 'ok'
  | 'waiting'
  | 'warning'
  | 'problem'
  /** Not checked yet. */
  | 'open'
  /** Only needed in some cases. */
  | 'conditional'
  | 'not_needed';

export interface CheckListItem {
  id: string;
  state: CheckListState;
  text: React.ReactNode;
  /** A muted line under the text: the reason, or what to do. */
  detail?: React.ReactNode;
  testId?: string;
}

/** The one icon and color of a check in this state, also outside the list. */
export function CheckStateIcon({
  state,
  className,
}: {
  state: CheckListState;
  className?: string;
}): React.JSX.Element {
  const size = cn('h-4 w-4 shrink-0', className);
  switch (state) {
    case 'ok':
      return <CheckCircle2 className={`${size} text-success`} aria-hidden="true" />;
    case 'waiting':
      return <Spinner className={size} />;
    case 'warning':
      return <TriangleAlert className={`${size} text-warning-text`} aria-hidden="true" />;
    case 'problem':
      return <XCircle className={`${size} text-destructive`} aria-hidden="true" />;
    case 'open':
      return <CircleDashed className={`${size} text-muted-foreground`} aria-hidden="true" />;
    case 'conditional':
      return <Clock className={`${size} text-muted-foreground`} aria-hidden="true" />;
    case 'not_needed':
      return <MinusCircle className={`${size} text-muted-foreground`} aria-hidden="true" />;
  }
}

/** What was checked, one row each: met, waiting, a warning, a problem or not needed. */
export function CheckList({
  items,
  divided = false,
  'aria-label': label,
}: {
  items: readonly CheckListItem[];
  /** Rows with a border, for a long list with several lines each. */
  divided?: boolean;
  'aria-label': string;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <ul
      className={cn('text-sm', divided ? 'divide-y rounded-md border' : 'space-y-3')}
      aria-label={label}
    >
      {items.map((item) => (
        <li
          key={item.id}
          className={cn('flex items-start gap-2.5', divided && 'p-3')}
          data-testid={item.testId ?? `check-${item.id}`}
          data-state={item.state}
        >
          <CheckStateIcon state={item.state} className="mt-0.5" />
          <div className="min-w-0 wrap-anywhere">
            <span className="sr-only">{`${t(`checkList.${item.state}`)}: `}</span>
            {item.text}
            {item.detail != null && (
              <div className="mt-0.5 text-xs text-muted-foreground">{item.detail}</div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
