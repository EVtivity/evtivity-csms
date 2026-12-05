// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import {
  User,
  ShieldCheck,
  BellRing,
  LayoutGrid,
  CreditCard,
  FileText,
  Nfc,
  Car,
  Star,
  LifeBuoy,
  ChevronRight,
  LogOut,
  Users,
  Scale,
  Database,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { useDriverAvatar } from '@/lib/avatar';
import { DriverAvatar } from '@/components/account/DriverAvatar';
import { useSupportEnabled } from '@/hooks/use-support-enabled';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { api } from '@/lib/api';
import { FLEET_INVITATIONS_QUERY_KEY } from '@/lib/fleet-invitations';
import type { FleetInvitationView } from '@/lib/fleet-invitations';

interface RowProps {
  icon: React.ReactNode;
  title: string;
  to: string;
  divider?: boolean;
  /** A count shown at the end of the row when above 0. */
  count?: number;
}

function Row({ icon, title, to, divider, count }: RowProps): React.JSX.Element {
  const navigate = useNavigate();

  return (
    <button
      type="button"
      onClick={() => {
        void navigate(to);
      }}
      className={`flex w-full items-center gap-3 px-5 py-4 text-left transition-colors hover:bg-accent ${
        divider ? 'border-t border-border' : ''
      }`}
    >
      <span className="text-muted-foreground">{icon}</span>
      <span className="flex-1 text-sm font-medium">{title}</span>
      {count != null && count > 0 && (
        <span
          data-testid="account-row-count"
          className="rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground"
        >
          {count}
        </span>
      )}
      <ChevronRight className="h-4 w-4 text-muted-foreground" />
    </button>
  );
}

export function Account(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const driver = useAuth((s) => s.driver);
  const logout = useAuth((s) => s.logout);
  const { data: avatar } = useDriverAvatar();
  const supportEnabled = useSupportEnabled();
  const fleetEnabled = usePortalFeatures().data?.fleetEnabled === true;
  // The open invitations, shared with the Home notice (same query key).
  const { data: invitations } = useQuery({
    queryKey: FLEET_INVITATIONS_QUERY_KEY,
    queryFn: () => api.get<FleetInvitationView[]>('/v1/portal/fleet-invitations'),
    enabled: fleetEnabled,
    staleTime: 30_000,
  });

  const fullName = driver != null ? `${driver.firstName} ${driver.lastName}`.trim() : '';

  function handleLogout(): void {
    void logout();
    void navigate('/login');
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        <button
          type="button"
          className="rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t('account.editAvatar')}
          onClick={() => {
            void navigate('/account/personal');
          }}
        >
          <DriverAvatar
            avatar={avatar}
            firstName={driver?.firstName}
            lastName={driver?.lastName}
            size="lg"
          />
        </button>
        <div className="min-w-0">
          <h1 className="text-xl font-bold">
            {fullName.length > 0 ? fullName : t('account.title')}
          </h1>
          {driver?.email != null && <p className="text-sm text-muted-foreground">{driver.email}</p>}
        </div>
      </div>

      <Card className="overflow-hidden p-0">
        <Row
          icon={<User className="h-5 w-5" />}
          title={t('account.personalInfo')}
          to="/account/personal"
        />
        <Row
          icon={<ShieldCheck className="h-5 w-5" />}
          title={t('account.security')}
          to="/account/security"
          divider
        />
        <Row
          icon={<BellRing className="h-5 w-5" />}
          title={t('account.notificationPrefs')}
          to="/account/notifications"
          divider
        />
        <Row
          icon={<LayoutGrid className="h-5 w-5" />}
          title={t('account.homeScreen')}
          to="/account/home-cards"
          divider
        />
      </Card>

      <Card className="overflow-hidden p-0">
        <Row
          icon={<CreditCard className="h-5 w-5" />}
          title={t('account.paymentMethods')}
          to="/payment-methods"
        />
        <Row
          icon={<FileText className="h-5 w-5" />}
          title={t('account.invoices')}
          to="/account/invoices"
          divider
        />
        {fleetEnabled && (
          <Row
            icon={<Users className="h-5 w-5" />}
            title={t('fleetInvitations.title')}
            to="/fleet-invitations"
            divider
            count={invitations?.length ?? 0}
          />
        )}
        <Row
          icon={<Nfc className="h-5 w-5" />}
          title={t('account.rfidCards')}
          to="/rfid-cards"
          divider
        />
        <Row
          icon={<Car className="h-5 w-5" />}
          title={t('account.vehicles')}
          to="/vehicles"
          divider
        />
      </Card>

      <Card className="overflow-hidden p-0">
        <Row icon={<Star className="h-5 w-5" />} title={t('favorites.title')} to="/favorites" />
        <Row
          icon={<Scale className="h-5 w-5" />}
          title={t('legal.title')}
          to="/account/legal"
          divider
        />
        <Row
          icon={<Database className="h-5 w-5" />}
          title={t('accountData.title')}
          to="/account/data"
          divider
        />
        {supportEnabled !== false && (
          <Row
            icon={<LifeBuoy className="h-5 w-5" />}
            title={t('account.supportCases')}
            to="/support"
            divider
          />
        )}
      </Card>

      <Button variant="outline" size="lg" className="w-full" onClick={handleLogout}>
        <LogOut className="mr-2 h-4 w-4" />
        {t('profile.signOut')}
      </Button>
    </div>
  );
}
