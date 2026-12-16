// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { resolveListPageSizes, type ListPageSizes } from '@evtivity/lib/list-page-size';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { MD_MEDIA_QUERY, XL_MEDIA_QUERY, useMediaQuery } from '@/hooks/use-media-query';

/**
 * The three list page sizes of the operator's Settings > System > List Page
 * Size from the public `GET /v1/portal/features`. It reads the cache entry of
 * `usePortalFeatures`, which `Layout` loads on every page, and sends no
 * request of its own, so a list adds no request. 10 for each until it
 * answers or when it fails.
 */
export function useListPageSizes(): ListPageSizes {
  const { data } = usePortalFeatures({ enabled: false });
  return resolveListPageSizes(data?.listPageSize);
}

/**
 * Rows per page of a paged list for the current viewport: the desktop size
 * from 1280 px (`xl`), the tablet size from 768 px (`md`), else the mobile
 * size. Every paged list reads it through `useListPage`.
 */
export function usePageSize(): number {
  const sizes = useListPageSizes();
  const desktop = useMediaQuery(XL_MEDIA_QUERY);
  const tablet = useMediaQuery(MD_MEDIA_QUERY);
  if (desktop) return sizes.desktop;
  if (tablet) return sizes.tablet;
  return sizes.mobile;
}
