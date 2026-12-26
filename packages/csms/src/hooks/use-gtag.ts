// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { analyticsPage, showAnalyticsPage } from '@evtivity/lib/google-analytics';
import { usableMeasurementId } from '@evtivity/lib/text-settings';
import { api } from '@/lib/api';
import { ANALYTICS_PAGES } from '@/lib/analytics-pages';

/**
 * Reports each page to Google Analytics while the operator stored an ID for the CSMS. The one
 * place that starts it: `@evtivity/lib/google-analytics` says what is sent.
 */
export function useGtag(): void {
  const { data: branding } = useQuery({
    queryKey: ['branding'],
    queryFn: () => api.get<Record<string, string>>('/v1/portal/branding'),
  });
  const id = usableMeasurementId(branding?.gtagCsms);
  const { pathname } = useLocation();

  useEffect(() => {
    if (id == null) return;
    showAnalyticsPage(id, analyticsPage(pathname, ANALYTICS_PAGES));
  }, [id, pathname]);
}
