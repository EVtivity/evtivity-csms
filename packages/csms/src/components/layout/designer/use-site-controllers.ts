// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import {
  LOCAL_CONTROLLERS_KEY,
  type LocalController,
} from '@/components/local-controllers/local-controller-types';
import type { DesignerController } from './use-component-styles';

/**
 * The site's Local Controllers, read as the station page reads them; none
 * while the Local Controller switch is off (the API answers 400
 * LOCAL_CONTROLLER_DISABLED then, so it is not asked) or the read fails.
 */
export function useSiteControllers(siteId: string): readonly DesignerController[] {
  const { localControllerEnabled } = useFeatureFlags().flags;
  const query = useQuery({
    queryKey: [...LOCAL_CONTROLLERS_KEY, 'site', siteId],
    queryFn: () =>
      api.get<{ data: LocalController[] }>(
        `/v1/local-controllers?limit=100&siteId=${encodeURIComponent(siteId)}`,
      ),
    enabled: localControllerEnabled && siteId !== '',
    retry: false,
  });
  return useMemo(
    () =>
      localControllerEnabled && query.data != null
        ? query.data.data.map((c) => ({ id: c.id, stationId: c.stationId }))
        : [],
    [localControllerEnabled, query.data],
  );
}
