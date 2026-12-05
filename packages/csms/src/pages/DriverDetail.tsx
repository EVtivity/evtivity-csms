// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useParams, useNavigate } from 'react-router';
import { useTab } from '@/hooks/use-tab';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { BackButton } from '@/components/back-button';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import { CreateButton } from '@/components/create-button';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { Pagination } from '@/components/ui/pagination';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import {
  SESSION_SORT_KEYS,
  SessionsTable,
  type Session,
  type SessionSortKey,
} from '@/components/SessionsTable';
import { useListSort } from '@/hooks/use-list-sort';
import { TokensTable } from '@/components/TokensTable';
import { VehiclesTable, type Vehicle } from '@/components/VehiclesTable';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { DriverDetailsTab } from '@/components/driver/DriverDetailsTab';
import type { PortalAccess } from '@/components/driver/DriverPortalAccessCard';
import type { DriverBilling } from '@/components/driver/DriverBillingCard';
import { DriverInvoicesTab } from '@/components/driver/DriverInvoicesTab';
import { DriverLegalTab } from '@/components/driver/DriverLegalTab';
import { DriverPaymentMethodsTab } from '@/components/driver/DriverPaymentMethodsTab';
import { DriverPricingTab } from '@/components/driver/DriverPricingTab';
import { DriverReservationsTab } from '@/components/driver/DriverReservationsTab';
import { AuthorizeLogView } from '@/components/AuthorizeLogView';
import { LoadingLogo } from '@/components/loading-logo';
import { AccountAvatar, type AvatarData } from '@/components/AccountAvatar';

interface Driver {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  language: string;
  isActive: boolean;
  erasedAt?: string | null;
  simulatorOnly?: boolean;
  createdAt: string;
  updatedAt: string;
  portalAccess?: PortalAccess;
  billing?: DriverBilling;
  avatar?: AvatarData | null;
  invoiceTemplateId?: string | null;
}

interface DriverToken {
  id: string;
  driverId: string;
  idToken: string;
  tokenType: string;
  isActive: boolean;
  createdAt: string;
}

export function DriverDetail(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const canReadAudit = useHasPermission('audit:read');
  // Invoices are company-wide: the API answers 404 to a site-restricted user.
  const canReadPayments = useHasPermission('payments:read');
  const hasAllSiteAccess = useHasAllSiteAccess();
  const canReadInvoices = canReadPayments && hasAllSiteAccess;
  const canReadLegal = useHasPermission('legalDocuments:read');
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [tab, setTab] = useTab('details');

  // Hide the Reservations tab when the global reservation feature is off.
  const {
    flags: { reservationEnabled },
  } = useFeatureFlags();

  const { data: driver, isLoading } = useQuery({
    queryKey: ['drivers', id],
    queryFn: () => api.get<Driver>(`/v1/drivers/${id ?? ''}`),
    enabled: id != null,
  });

  const {
    data: tokens,
    isLoading: tokensLoading,
    isError: tokensError,
    refetch: refetchTokens,
  } = useQuery({
    queryKey: ['drivers', id, 'tokens'],
    queryFn: () => api.get<DriverToken[]>(`/v1/drivers/${id ?? ''}/tokens`),
    enabled: id != null,
  });

  const sessionsSort = useListSort<SessionSortKey>(SESSION_SORT_KEYS);
  const {
    data: sessions,
    isLoading: sessionsLoading,
    isError: sessionsError,
    refetch: refetchSessions,
    page: sessionsPage,
    totalPages: sessionsTotalPages,
    setPage: setSessionsPage,
  } = usePaginatedQuery<Session>(
    `driver-sessions-${id ?? ''}`,
    `/v1/drivers/${id ?? ''}/sessions`,
    sessionsSort.params,
  );

  const {
    data: driverVehicles,
    isLoading: vehiclesLoading,
    isError: vehiclesError,
    refetch: refetchVehicles,
  } = useQuery({
    queryKey: ['drivers', id, 'vehicles'],
    queryFn: () => api.get<Vehicle[]>(`/v1/drivers/${id ?? ''}/vehicles`),
    enabled: id != null,
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (driver == null) {
    return <p className="text-destructive">{t('drivers.driverNotFound')}</p>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 *:w-full sm:flex-row sm:items-start sm:justify-between sm:*:w-auto">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <BackButton to="/drivers" />
          {driver.erasedAt == null && (
            <AccountAvatar
              avatar={driver.avatar}
              firstName={driver.firstName}
              lastName={driver.lastName}
              size="lg"
            />
          )}
          <div className="min-w-0">
            <h1 className="text-2xl md:text-3xl font-bold wrap-anywhere">
              {driver.erasedAt != null
                ? t('drivers.erasedName')
                : `${driver.firstName} ${driver.lastName}`}
            </h1>
            <CopyableId id={driver.id} />
          </div>
          <Badge variant={driver.isActive ? 'default' : 'outline'}>
            {driver.erasedAt != null
              ? t('drivers.erased')
              : driver.isActive
                ? t('common.active')
                : t('common.inactive')}
          </Badge>
          {driver.simulatorOnly === true && (
            <Badge variant="info" title={t('drivers.simulatorOnlyHint')}>
              {t('drivers.simulatorOnly')}
            </Badge>
          )}
        </div>
        {/* items-start: Prev and Next line up with the top of the title row. The avatar is read-only here: drivers:write edits it in the Details tab edit form. */}
        <div className="flex flex-wrap items-start gap-2" data-testid="driver-header-actions">
          <EntityNavButtons resource="drivers" basePath="/drivers" currentId={id} />
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="tokens">{t('tokens.title')}</TabsTrigger>
          <TabsTrigger value="payment-methods">{t('payments.paymentMethods')}</TabsTrigger>
          <TabsTrigger value="vehicles">{t('vehicles.title')}</TabsTrigger>
          <TabsTrigger value="sessions">{t('sessions.title')}</TabsTrigger>
          {canReadInvoices && <TabsTrigger value="invoices">{t('invoices.title')}</TabsTrigger>}
          {reservationEnabled && (
            <TabsTrigger value="reservations">{t('reservations.title')}</TabsTrigger>
          )}
          <TabsTrigger value="authorize-log">{t('tokens.authorizeLog')}</TabsTrigger>
          <TabsTrigger value="pricing">{t('drivers.pricing')}</TabsTrigger>
          {canReadLegal && <TabsTrigger value="legal">{t('drivers.legal.tab')}</TabsTrigger>}
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>

        <DriverDetailsTab driver={driver} timezone={timezone} />

        <TabsContent value="tokens">
          <TabPanel
            title={t('tokens.title')}
            actions={
              <CreateButton
                label={t('tokens.createToken')}
                onClick={() => {
                  void navigate(`/drivers/${id ?? ''}/tokens/new`);
                }}
              />
            }
          >
            <TokensTable
              tokens={tokens}
              page={1}
              totalPages={1}
              onPageChange={() => {}}
              timezone={timezone}
              showDriver={false}
              emptyMessage={t('tokens.noTokens')}
              isLoading={tokensLoading}
              isError={tokensError}
              onRetry={() => {
                void refetchTokens();
              }}
            />
          </TabPanel>
        </TabsContent>

        <DriverPaymentMethodsTab driverId={id ?? ''} timezone={timezone} />

        <TabsContent value="vehicles">
          <TabPanel
            title={t('vehicles.title')}
            actions={
              <CreateButton
                label={t('vehicles.createVehicle')}
                onClick={() => {
                  void navigate(`/drivers/${id ?? ''}/vehicles/new`);
                }}
              />
            }
          >
            <VehiclesTable
              vehicles={driverVehicles}
              page={1}
              totalPages={1}
              showAutocharge
              isLoading={vehiclesLoading}
              isError={vehiclesError}
              onRetry={() => {
                void refetchVehicles();
              }}
              onPageChange={() => {}}
              onRowClick={(vehicle) => {
                void navigate(`/drivers/${id ?? ''}/vehicles/${vehicle.id}`);
              }}
            />
          </TabPanel>
        </TabsContent>

        <TabsContent value="sessions">
          <TabPanel title={t('sessions.title')}>
            <SessionsTable
              sessions={sessions}
              page={sessionsPage}
              totalPages={sessionsTotalPages}
              onPageChange={setSessionsPage}
              timezone={timezone}
              hideDriverName
              isLoading={sessionsLoading}
              isError={sessionsError}
              onRetry={refetchSessions}
              sort={sessionsSort}
            />
            <Pagination
              page={sessionsPage}
              totalPages={sessionsTotalPages}
              onPageChange={setSessionsPage}
            />
          </TabPanel>
        </TabsContent>

        {canReadInvoices && (
          <TabsContent value="invoices">
            <DriverInvoicesTab driverId={id ?? ''} timezone={timezone} />
          </TabsContent>
        )}

        {reservationEnabled && (
          <TabsContent value="reservations">
            <DriverReservationsTab driverId={id ?? ''} timezone={timezone} />
          </TabsContent>
        )}

        <TabsContent value="authorize-log">
          <AuthorizeLogView
            title={t('tokens.authorizeLog')}
            fixedFilters={{ matchedDriverId: id ?? '' }}
            queryKey={`authorize-attempts-driver-${id ?? ''}`}
          />
        </TabsContent>

        <DriverPricingTab driverId={id ?? ''} />

        {canReadLegal && (
          <TabsContent value="legal">
            <DriverLegalTab driverId={id ?? ''} timezone={timezone} />
          </TabsContent>
        )}

        <TabsContent value="history">
          <EntityHistoryTab entityType="driver" entityId={id ?? ''} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
