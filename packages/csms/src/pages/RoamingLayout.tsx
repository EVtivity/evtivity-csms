// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ListPageHeader } from '@/components/ui/list-page-header';
import { useState, useEffect } from 'react';
import { Outlet, useLocation, useNavigate, useOutletContext } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent } from '@/components/ui/card';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { api } from '@/lib/api';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useHasAllSiteAccess } from '@/lib/auth';

// `allSites`: company-wide tab, hidden from site-restricted users (the API
// answers them 404).
const TABS = [
  {
    value: 'partners',
    path: '/roaming/partners',
    labelKey: 'nav.roamingPartners' as const,
    allSites: true,
  },
  { value: 'locations', path: '/roaming/locations', labelKey: 'nav.roamingLocations' as const },
  { value: 'sessions', path: '/roaming/sessions', labelKey: 'nav.roamingSessions' as const },
  { value: 'cdrs', path: '/roaming/cdrs', labelKey: 'nav.roamingCdrs' as const },
  {
    value: 'tariffs',
    path: '/roaming/tariffs',
    labelKey: 'nav.roamingTariffs' as const,
    allSites: true,
  },
  // The history of the partners: a user of some sites reads none of it.
  {
    value: 'history',
    path: '/roaming/history',
    labelKey: 'audit.history' as const,
    allSites: true,
  },
];

interface RoamingOutletContext {
  setTabAction: (node: React.ReactNode) => void;
}

export function useRoamingTabAction(node: React.ReactNode): void {
  const { setTabAction } = useOutletContext<RoamingOutletContext>();
  useEffect(() => {
    setTabAction(node);
    return () => {
      setTabAction(null);
    };
  }, [node, setTabAction]);
}

export function RoamingLayout(): React.JSX.Element {
  const { t } = useTranslation();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const location = useLocation();
  const navigate = useNavigate();
  const [tabAction, setTabAction] = useState<React.ReactNode>(null);

  // Same flags as the navigation (Layout), which hides Roaming while it is off.
  // Off only when the features endpoint says so; if it fails, the pages show and
  // answer for themselves.
  const {
    flags: { roamingEnabled },
    isLoading: settingsLoading,
    isLoaded,
  } = useFeatureFlags();
  const roamingDisabled = isLoaded && !roamingEnabled;

  // A charge a partner sends for one of our drivers is stored, not billed: said where it matters.
  const { data: driverCharges } = useQuery({
    queryKey: ['ocpi-cdrs', 'driver-charges'],
    queryFn: () =>
      api.get<{ cardsPublished: boolean; chargesReceived: boolean }>('/v1/ocpi/driver-charges'),
    enabled: isLoaded && roamingEnabled && hasAllSiteAccess,
  });

  const visibleTabs = TABS.filter((tab) => hasAllSiteAccess || tab.allSites !== true);
  const activeTab =
    visibleTabs.find((tab) => location.pathname.startsWith(tab.path))?.value ??
    visibleTabs[0]?.value ??
    'locations';

  // Without Partners and Tariffs, the introduction does not name them.
  const subtitle = t(hasAllSiteAccess ? 'roaming.subtitle' : 'roaming.subtitleSomeSites');

  if (settingsLoading) {
    return <div />;
  }

  if (roamingDisabled) {
    return (
      <div>
        <div className="mb-6">
          <ListPageHeader title={t('nav.roaming')} subtitle={subtitle} />
        </div>
        <Card>
          <CardContent className="p-6">
            <h2 className="text-lg font-semibold">{t('roaming.disabled.title')}</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {t('roaming.disabled.description')}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6">
        <ListPageHeader title={t('nav.roaming')} subtitle={subtitle} />
      </div>
      {(driverCharges?.cardsPublished === true || driverCharges?.chargesReceived === true) && (
        <Alert variant="info" className="mb-6 items-start" data-testid="roaming-driver-charges">
          <Info className="mt-0.5 h-4 w-4" />
          <AlertDescription>{t('roaming.driverChargesNotBilled')}</AlertDescription>
        </Alert>
      )}
      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          const tab = visibleTabs.find((tab) => tab.value === value);
          if (tab != null) void navigate(tab.path);
        }}
      >
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-4">
          <TabsList className="md:flex-1">
            {visibleTabs.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value}>
                {t(tab.labelKey)}
              </TabsTrigger>
            ))}
          </TabsList>
          {tabAction != null && (
            <div className="flex *:w-full md:shrink-0 md:*:w-auto">{tabAction}</div>
          )}
        </div>
      </Tabs>
      <div className="mt-4">
        <Outlet context={{ setTabAction } satisfies RoamingOutletContext} />
      </div>
    </div>
  );
}
