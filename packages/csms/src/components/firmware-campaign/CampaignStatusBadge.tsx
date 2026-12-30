// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';

const VARIANT: Record<string, 'outline' | 'warning' | 'success' | 'secondary'> = {
  draft: 'outline',
  active: 'warning',
  completed: 'success',
  cancelled: 'secondary',
};

/** The status of a firmware campaign, in the list, on its page and on the page of its run. */
export function CampaignStatusBadge({ status }: { status: string }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Badge variant={VARIANT[status] ?? 'outline'}>
      {t(`firmwareCampaigns.statuses.${status}`, { defaultValue: status })}
    </Badge>
  );
}
