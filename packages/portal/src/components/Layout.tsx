// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Home, Activity, PlugZap, User, Bell, Star, Eye, CalendarClock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { api } from '@/lib/api';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { useAuthBranding } from './AuthBranding';
import { NotificationDrawer } from './NotificationDrawer';
import { DriverAvatar } from './account/DriverAvatar';
import { useDriverAvatar } from '@/lib/avatar';
import { useAuth } from '@/lib/auth';
import { usePortalEvents } from '@/hooks/use-portal-events';
import { CountBadge } from '@/components/ui/count-badge';
import { PressArea } from '@/components/ui/press-area';
import { RoundIconButton } from '@/components/ui/round-icon-button';

const navItems = [
  { to: '/', labelKey: 'nav.home', icon: Home },
  { to: '/start', labelKey: 'nav.findCharger', icon: PlugZap },
  { to: '/activity', labelKey: 'nav.activity', icon: Activity },
  { to: '/reservations', labelKey: 'nav.reservations', icon: CalendarClock },
  { to: '/account', labelKey: 'nav.account', icon: User },
];

/** The pages reached from Account, which keeps its tab marked on them. */
const ACCOUNT_PAGES = [
  '/support',
  '/payment-methods',
  '/rfid-cards',
  '/vehicles',
  '/favorites',
  '/station-watches',
  '/fleet-invitations',
];

export function Layout(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const onAccountPage = ACCOUNT_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const { companyName, companyLogo } = useAuthBranding();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const driver = useAuth((s) => s.driver);
  // The API refuses every driver route until the email address is verified.
  const verified = driver?.emailVerified === true;
  usePortalEvents(verified);

  useEffect(() => {
    const handleOnline = (): void => {
      setIsOffline(false);
    };
    const handleOffline = (): void => {
      setIsOffline(true);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const { data: unreadData } = useQuery({
    queryKey: ['portal-notifications-unread'],
    queryFn: () => api.get<{ count: number }>('/v1/portal/notifications/unread-count'),
    refetchInterval: 60000,
    enabled: verified,
  });
  const unreadCount = unreadData?.count ?? 0;

  const { data: favorites } = useQuery({
    queryKey: ['portal-favorites'],
    queryFn: () => api.get<unknown[]>('/v1/portal/favorites'),
    staleTime: 60_000,
    enabled: verified,
  });
  const hasFavorites = (favorites?.length ?? 0) > 0;

  const { data: watches } = useQuery({
    queryKey: ['portal-station-watches'],
    queryFn: () => api.get<unknown[]>('/v1/portal/station-watches'),
    staleTime: 60_000,
    enabled: verified,
  });
  const watchCount = watches?.length ?? 0;

  // Public feature flags. Drives conditional nav (Reservations, Support) so
  // operators can disable the feature system-wide without dead links.
  // Defaults to enabled while loading to avoid a flash of missing tab on
  // every page load.
  const { data: features } = usePortalFeatures();
  const reservationEnabled = features?.reservationEnabled ?? true;
  const { data: avatar } = useDriverAvatar(verified);
  const visibleNavItems = navItems.filter(
    (item) => item.to !== '/reservations' || reservationEnabled,
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {/* Header */}
      <header className="flex items-center justify-between border-b px-4 py-3">
        <PressArea
          onClick={() => {
            void navigate('/');
          }}
          className="flex items-center gap-2"
        >
          <img
            src={companyLogo ?? '/evtivity-logo-animated.svg'}
            alt={companyName ?? 'EVtivity'}
            className="h-6 w-6 object-contain"
          />
          <span className="font-bold">{companyName ?? 'EVtivity'}</span>
        </PressArea>
        <div className="flex items-center gap-2">
          <RoundIconButton
            icon={Star}
            title={t('favorites.title')}
            highlighted={hasFavorites}
            onClick={() => {
              void navigate('/favorites');
            }}
          />
          <RoundIconButton
            icon={Eye}
            title={t('watch.title')}
            badge={<CountBadge count={watchCount} tone="count" placement="corner" />}
            onClick={() => {
              void navigate('/station-watches');
            }}
          />
          <RoundIconButton
            icon={Bell}
            title={t('notifications.title')}
            badge={<CountBadge count={unreadCount} tone="unread" placement="corner" />}
            onClick={() => {
              setDrawerOpen(true);
            }}
          />
          <PressArea
            onClick={() => {
              void navigate('/account');
            }}
            className="h-10 w-10 flex items-center justify-center rounded-full"
            aria-label={t('nav.account')}
          >
            <DriverAvatar
              avatar={avatar}
              firstName={driver?.firstName}
              lastName={driver?.lastName}
              size="md"
            />
          </PressArea>
        </div>
      </header>

      {/* Offline banner */}
      {isOffline && (
        <div className="bg-warning text-warning-foreground px-4 py-2 text-center text-sm font-medium">
          {t('common.offline')}
        </div>
      )}

      {/* Main content */}
      <main className="flex flex-1 flex-col overflow-auto px-4 py-4 pb-20">
        <Outlet />
      </main>

      {/* Bottom tab navigation */}
      <nav className="fixed bottom-0 left-0 right-0 h-16 z-30 border-t border-border bg-background pb-[env(safe-area-inset-bottom)]">
        <div className="flex">
          {visibleNavItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                cn(
                  'flex flex-1 flex-col items-center gap-1 py-2 text-xs font-medium transition-colors',
                  isActive || (item.to === '/account' && onAccountPage)
                    ? 'text-link'
                    : 'text-muted-foreground',
                )
              }
            >
              <item.icon className="h-5 w-5" />
              {t(item.labelKey)}
            </NavLink>
          ))}
        </div>
      </nav>

      <NotificationDrawer
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
        }}
      />
    </div>
  );
}
