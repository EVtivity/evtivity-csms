// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useParams, useNavigate } from 'react-router';
import { useTab } from '@/hooks/use-tab';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import { CreateButton } from '@/components/create-button';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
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
import { ErrorState } from '@/components/ui/content-state';
import { api, ApiError } from '@/lib/api';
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
import { FieldError } from '@/components/ui/field-error';
import { driverSessionsKey, driverTokensKey } from '@/lib/list-query-keys';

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
  mfaEnabled?: boolean;
  mfaMethod?: string | null;
  passkeyCount?: number;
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
  const hasAllSiteAccess = useHasAllSiteAccess();
  const canReadInvoices = useHasPermission('invoices:read') && hasAllSiteAccess;
  // The RFID cards and the Authorize log of the driver need tokens:read; a new card linked to
  // the driver needs tokens:write and drivers:write.
  const canReadTokens = useHasPermission('tokens:read');
  const canWriteTokens = useHasPermission('tokens:write');
  const canWriteDrivers = useHasPermission('drivers:write');
  const canCreateDriverCard = canWriteTokens && canWriteDrivers;
  const canReadLegal = useHasPermission('legalDocuments:read');
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [tab, setTab] = useTab('details');

  // Hide the Reservations tab when the global reservation feature is off.
  const {
    flags: { reservationEnabled },
  } = useFeatureFlags();

  const {
    data: driver,
    isLoading,
    error: driverError,
    isLoadingError: driverFailed,
    refetch: refetchDriver,
  } = useQuery({
    queryKey: ['drivers', id],
    queryFn: () => api.get<Driver>(`/v1/drivers/${id ?? ''}`),
    enabled: id != null,
  });

  const {
    data: tokens,
    isLoading: tokensLoading,
    isLoadingError: tokensError,
    refetch: refetchTokens,
  } = useQuery({
    queryKey: driverTokensKey(id ?? ''),
    queryFn: () => api.get<DriverToken[]>(`/v1/drivers/${id ?? ''}/tokens`),
    enabled: id != null && canReadTokens,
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
    driverSessionsKey(id ?? ''),
    `/v1/drivers/${id ?? ''}/sessions`,
    sessionsSort.params,
  );

  const {
    data: driverVehicles,
    isLoading: vehiclesLoading,
    isLoadingError: vehiclesError,
    refetch: refetchVehicles,
  } = useQuery({
    queryKey: ['drivers', id, 'vehicles'],
    queryFn: () => api.get<Vehicle[]>(`/v1/drivers/${id ?? ''}/vehicles`),
    enabled: id != null,
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (driverFailed && !(driverError instanceof ApiError && driverError.status === 404)) {
    return (
      <ErrorState
        onRetry={() => {
          void refetchDriver();
        }}
      />
    );
  }

  if (driver == null) {
    return <FieldError>{t('drivers.driverNotFound')}</FieldError>;
  }

  return (
    <DetailPage
      backTo="/drivers"
      leading={
        driver.erasedAt == null && (
          <AccountAvatar
            avatar={driver.avatar}
            firstName={driver.firstName}
            lastName={driver.lastName}
            size="lg"
          />
        )
      }
      title={
        <>
          {driver.erasedAt != null
            ? t('drivers.erasedName')
            : `${driver.firstName} ${driver.lastName}`}
        </>
      }
      subtitle={<CopyableId id={driver.id} />}
      badges={
        <>
          <Badge variant={driver.isActive ? 'default' : 'outline'}>
            {driver.erasedAt != null
              ? t('drivers.erased')
              : driver.isActive
                ? t('common.active')
                : t('common.inactive')}
          </Badge>
          {driver.simulatorOnly === true && (
            <Tooltip content={t('drivers.simulatorOnlyHint')}>
              <Badge variant="info">{t('drivers.simulatorOnly')}</Badge>
            </Tooltip>
          )}
        </>
      }
      nav={<EntityNavButtons resource="drivers" basePath="/drivers" currentId={id} />}
    >
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          {canReadTokens && <TabsTrigger value="tokens">{t('tokens.title')}</TabsTrigger>}
          <TabsTrigger value="payment-methods">{t('payments.paymentMethods')}</TabsTrigger>
          <TabsTrigger value="vehicles">{t('vehicles.title')}</TabsTrigger>
          <TabsTrigger value="sessions">{t('sessions.title')}</TabsTrigger>
          {canReadInvoices && <TabsTrigger value="invoices">{t('invoices.title')}</TabsTrigger>}
          {reservationEnabled && (
            <TabsTrigger value="reservations">{t('reservations.title')}</TabsTrigger>
          )}
          {canReadTokens && (
            <TabsTrigger value="authorize-log">{t('tokens.authorizeLog')}</TabsTrigger>
          )}
          <TabsTrigger value="pricing">{t('drivers.pricing')}</TabsTrigger>
          {canReadLegal && <TabsTrigger value="legal">{t('drivers.legal.tab')}</TabsTrigger>}
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>

        <DriverDetailsTab driver={driver} timezone={timezone} />

        {canReadTokens && (
          <TabsContent value="tokens">
            <TabPanel
              title={t('tokens.title')}
              actions={
                canCreateDriverCard ? (
                  <CreateButton
                    label={t('tokens.createToken')}
                    access={['tokens:write', 'drivers:write']}
                    onClick={() => {
                      void navigate(`/drivers/${id ?? ''}/tokens/new`);
                    }}
                  />
                ) : undefined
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
        )}

        <DriverPaymentMethodsTab driverId={id ?? ''} timezone={timezone} />

        <TabsContent value="vehicles">
          <TabPanel
            title={t('vehicles.title')}
            actions={
              <CreateButton
                label={t('vehicles.createVehicle')}
                access="drivers:write"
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

        {canReadTokens && (
          <TabsContent value="authorize-log">
            <AuthorizeLogView
              title={t('tokens.authorizeLog')}
              fixedFilters={{ matchedDriverId: id ?? '' }}
            />
          </TabsContent>
        )}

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
    </DetailPage>
  );
}
