// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';

/**
 * Whether a station is connected: the green Online or the outline (grey) Offline
 * badge (owner decision 2026-12-12: offline is grey everywhere, red stays for
 * faults). An offline member of an offline Local Controller reads Offline (via
 * local controller).
 */
export function StationOnlineBadge({
  isOnline,
  viaLocalController = false,
  size,
  className,
}: {
  isOnline: boolean;
  /** Offline because its Local Controller is offline. */
  viaLocalController?: boolean | undefined;
  /** `sm` in a dense card (the 2D site layout charger card). */
  size?: 'default' | 'sm' | undefined;
  /** Layout classes only (margin, shrink), never colors or size. */
  className?: string | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Badge
      variant={isOnline ? 'success' : 'outline'}
      size={size}
      className={className}
      data-testid="station-online-badge"
    >
      {isOnline
        ? t('status.online')
        : viaLocalController
          ? t('status.offlineViaLocalController')
          : t('status.offline')}
    </Badge>
  );
}
