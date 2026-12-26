// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  analyticsPage,
  forgetAnalyticsVisitor,
  showAnalyticsPage,
  stopAnalytics,
} from '@evtivity/lib/google-analytics';
import { usableMeasurementId } from '@evtivity/lib/text-settings';
import { api } from '@/lib/api';
import { useAnalyticsChoice } from '@/lib/analytics-consent';
import { ANALYTICS_PAGES } from '@/lib/analytics-pages';

/** The Google Analytics ID the operator stored for the portal, null without one. */
export function useAnalyticsId(): string | null {
  const { data: branding } = useQuery({
    queryKey: ['branding'],
    queryFn: () => api.get<Record<string, string>>('/v1/portal/branding'),
  });
  return usableMeasurementId(branding?.gtagPortal);
}

/**
 * Reports each page to Google Analytics once this visitor accepted it, and stops it when they
 * decline. The one place that starts it: `@evtivity/lib/google-analytics` says what is sent.
 */
export function useGtag(): void {
  const id = useAnalyticsId();
  const accepted = useAnalyticsChoice() === 'accepted';
  const { pathname } = useLocation();

  useEffect(() => {
    if (id == null) return;
    if (accepted) {
      showAnalyticsPage(id, analyticsPage(pathname, ANALYTICS_PAGES));
    } else {
      stopAnalytics();
      forgetAnalyticsVisitor();
    }
  }, [id, accepted, pathname]);
}
