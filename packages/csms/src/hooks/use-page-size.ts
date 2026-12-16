// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { resolveListPageSizes, type ListPageSizes } from '@evtivity/lib/list-page-size';
import { api } from '@/lib/api';
import { MD_MEDIA_QUERY, XL_MEDIA_QUERY, useMediaQuery } from '@/hooks/use-media-query';

/**
 * The three list page sizes of Settings > System > List Page Size from the
 * public `GET /v1/portal/features`, so every signed-in operator gets them.
 * It reads the cache entry of `useFeatureFlags` (`['settings', 'features']`),
 * which `Layout` loads on every signed-in page and a settings save refreshes,
 * and sends no request of its own, so a list adds no request. 10 for each
 * until it answers or when it fails.
 */
export function useListPageSizes(): ListPageSizes {
  const { data } = useQuery({
    queryKey: ['settings', 'features'],
    queryFn: () => api.get<{ listPageSize?: unknown }>('/v1/portal/features'),
    enabled: false,
  });
  return resolveListPageSizes(data?.listPageSize);
}

/**
 * Rows per page of a paged list for the current viewport: the desktop size
 * from 1280 px (`xl`), the tablet size from 768 px (`md`), else the mobile
 * size. Every paged list reads it, through `useListPage`,
 * `usePaginatedQuery` or `useClientPage`.
 */
export function usePageSize(): number {
  const sizes = useListPageSizes();
  const desktop = useMediaQuery(XL_MEDIA_QUERY);
  const tablet = useMediaQuery(MD_MEDIA_QUERY);
  if (desktop) return sizes.desktop;
  if (tablet) return sizes.tablet;
  return sizes.mobile;
}
