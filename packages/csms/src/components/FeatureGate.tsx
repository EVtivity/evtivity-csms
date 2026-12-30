// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router';
import { FeatureOffCard } from '@/components/feature-off-card';
import { LoadingLogo } from '@/components/loading-logo';
import { DetailPage } from '@/components/ui/detail-page';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { useFeatureFlags } from '@/hooks/use-feature-flags';

const FEATURES = {
  fleets: {
    path: '/fleets',
    flag: 'fleetEnabled',
    title: 'fleets.title',
    off: 'fleets.featureOff',
  },
  supportCases: {
    path: '/support-cases',
    flag: 'supportEnabled',
    title: 'supportCases.title',
    off: 'supportCases.featureOff',
  },
  roaming: {
    path: '/roaming',
    flag: 'roamingEnabled',
    title: 'nav.roaming',
    off: 'roaming.disabled.description',
  },
  localControllers: {
    path: '/local-controllers',
    flag: 'localControllerEnabled',
    title: 'localControllers.title',
    off: 'localControllers.featureOff',
  },
} as const;

/**
 * The pages of a feature that can be off, as the element of their routes or around one page. While
 * the feature is off the API refuses every route of it, so a page opened by its address says so
 * instead of failing to load. Off only when the features endpoint says so: if it fails, the pages
 * show and answer for themselves.
 */
export function FeatureGate({
  feature,
  children,
}: {
  feature: keyof typeof FEATURES;
  children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { flags, isLoading, isLoaded } = useFeatureFlags();
  const { path, flag, title, off } = FEATURES[feature];
  if (isLoading) return <LoadingLogo />;
  if (!isLoaded || flags[flag]) return <>{children ?? <Outlet />}</>;
  const card = <FeatureOffCard>{t(off)}</FeatureOffCard>;
  // The list page has no way back to itself.
  if (pathname !== path) {
    return (
      <DetailPage backTo="/" title={t(title)}>
        {card}
      </DetailPage>
    );
  }
  return (
    <div className="space-y-6">
      <ListPageHeader title={t(title)} />
      {card}
    </div>
  );
}
