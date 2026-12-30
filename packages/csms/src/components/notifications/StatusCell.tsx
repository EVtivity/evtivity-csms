// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { type NotificationRecord, statusBadgeClass, formatFailureReason } from './shared';

interface StatusCellProps {
  status: NotificationRecord['status'];
  metadata: NotificationRecord['metadata'];
}

export function StatusCell({ status, metadata }: StatusCellProps): React.JSX.Element {
  const { t } = useTranslation();
  const failureText = status === 'failed' ? formatFailureReason(t, metadata?.failureReason) : null;
  return (
    <div className="flex flex-col gap-1">
      <Badge className={statusBadgeClass(status)}>{stateText(t, status)}</Badge>
      {failureText != null && <span className="text-xs text-muted-foreground">{failureText}</span>}
    </div>
  );
}
