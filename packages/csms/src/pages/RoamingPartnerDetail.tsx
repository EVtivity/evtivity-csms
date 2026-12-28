// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CopyButton } from '@/components/ui/copy-button';
import { useParams, useNavigate } from 'react-router';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CopyableId } from '@/components/copyable-id';
import { Badge } from '@/components/ui/badge';
import { DetailPage } from '@/components/ui/detail-page';
import { Button } from '@/components/ui/button';
import { DisableButton } from '@/components/disable-button';
import { EnableButton } from '@/components/enable-button';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { useHasPermission } from '@/lib/auth';
import { useToast } from '@/components/ui/toast';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { getErrorMessage } from '@/lib/error-message';
import { api } from '@/lib/api';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort } from '@/hooks/use-list-sort';
import { Pagination } from '@/components/ui/pagination';
import { useState } from 'react';
import { roamingPartnerStatusVariant } from '@/lib/status-variants';
import { LoadingLogo } from '@/components/loading-logo';
import { InfoNote } from '@/components/ui/info-note';
import { PartnerRolesCard } from '@/components/roaming/PartnerRolesCard';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { SaveError } from '@/components/ui/field-error';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';

interface PartnerEndpoint {
  id: number;
  module: string;
  interfaceRole: string;
  url: string;
}

interface PartnerDetail {
  id: string;
  name: string;
  countryCode: string;
  partyId: string;
  status: string;
  version: string | null;
  versionUrl: string | null;
  allowPrivateNetwork: boolean;
  allowRawToken: boolean;
  hasPartnerRegistrationToken?: boolean;
  roles: unknown[];
  ourRoles: unknown[];
  approvedRoles: string[];
  rolesApprovedAt: string | null;
  createdAt: string;
  updatedAt: string;
  endpoints: PartnerEndpoint[];
  refusedTokens?: {
    count: number;
    tokens?: Array<{ idToken: string; reason: string; refusedAt: string }>;
  };
}

interface SyncLogEntry {
  id: number;
  partnerId: string;
  module: string;
  direction: 'push' | 'pull';
  action: string;
  status: 'started' | 'completed' | 'failed';
  objectsCount: string;
  errorMessage: string | null;
  createdAt: string;
}

/** The sort keys of `GET /v1/ocpi/sync-log` (`ocpiSyncLogListSort` in the API). */
export const ROAMING_SYNC_LOG_SORT_KEYS = [
  'module',
  'direction',
  'action',
  'status',
  'objectsCount',
  'createdAt',
] as const;

const REGISTRATION_POLL_MS = 1_500;
/** The handshake is at most a few requests of 30 s; the page waits a minute. */
const REGISTRATION_POLLS = 40;

/** The result of the partner's last outbound registration, or null. */
async function latestRegistration(partnerId: string): Promise<SyncLogEntry | null> {
  const log = await api.get<{ data: SyncLogEntry[] }>(
    `/v1/ocpi/sync-log?partnerId=${partnerId}&limit=20`,
  );
  return log.data.find((e) => e.module === 'credentials' && e.action === 'register') ?? null;
}

/** A failed sync's reason: the OCPI server sends the ones an operator caused as a code. */
function syncFailureReason(t: TFunction, message: string): string {
  if (message === 'PARTNER_CHANGED_DURING_REGISTRATION') {
    return t('roaming.partners.registerStopped');
  }
  if (message === 'PARTNER_REGISTRATION_NOT_STORED') {
    return t('roaming.partners.registerNotStored');
  }
  if (message === 'PARTNER_REFUSED_BLOCKED_TOKENS') {
    return t('roaming.partners.refusedTokensReason');
  }
  if (message === 'PARTNER_REGISTRATION_RUNNING') return t('roaming.partners.registerRunning');
  if (message === 'PARTNER_WITHOUT_APPROVED_ROLE') return t('roaming.partners.noApprovedRole');
  return message === 'PARTNER_SUSPENDED' ? t('errors.PARTNER_SUSPENDED') : message;
}

export function RoamingPartnerDetail(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [newTokenOpen, setNewTokenOpen] = useState(false);
  const [partnerTokenOpen, setPartnerTokenOpen] = useState(false);
  const [partnerToken, setPartnerToken] = useState('');
  const [partnerTokenMissing, setPartnerTokenMissing] = useState(false);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const canWrite = useHasPermission('roaming:write');
  const syncSort = useListSort(ROAMING_SYNC_LOG_SORT_KEYS);

  const {
    data: partner,
    isLoading,
    error: partnerError,
    refetch: refetchPartner,
  } = useQuery({
    queryKey: ['ocpi-partners', id],
    queryFn: () => api.get<PartnerDetail>(`/v1/ocpi/partners/${id ?? ''}`),
    enabled: id != null,
  });

  const {
    data: syncLog,
    isLoading: syncLoading,
    isError: syncFailed,
    refetch: refetchSync,
    page: syncPage,
    totalPages: syncTotalPages,
    setPage: setSyncPage,
  } = usePaginatedQuery<SyncLogEntry>('ocpi-sync-log', '/v1/ocpi/sync-log', {
    partnerId: id ?? '',
    ...syncSort.params,
  });

  // The OCPI server runs the handshake and writes its result to the sync log:
  // the button waits for it, so a failed registration says why.
  const registerMutation = useMutation({
    mutationFn: async (partnerToken: string | null) => {
      const latest = await latestRegistration(id ?? '');
      if (partnerToken != null) {
        await api.patch(`/v1/ocpi/partners/${id ?? ''}`, {
          partnerRegistrationToken: partnerToken,
        });
      }
      await api.post(`/v1/ocpi/partners/${id ?? ''}/register`, {});
      for (let i = 0; i < REGISTRATION_POLLS; i++) {
        await new Promise((resolve) => setTimeout(resolve, REGISTRATION_POLL_MS));
        const result = await latestRegistration(id ?? '');
        if (result != null && result.id !== latest?.id) return result;
      }
      return null;
    },
    onSuccess: (result) => {
      setPartnerTokenOpen(false);
      setPartnerToken('');
      if (result?.status === 'completed') {
        toast({ variant: 'success', title: t('roaming.partners.registerDone') });
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['ocpi-partners'] });
      void queryClient.invalidateQueries({ queryKey: ['ocpi-sync-log'] });
    },
  });
  const registerFailed =
    registerMutation.data !== undefined && registerMutation.data?.status !== 'completed';

  const privateNetworkMutation = useMutation({
    mutationFn: (allowPrivateNetwork: boolean) =>
      api.patch(`/v1/ocpi/partners/${id ?? ''}`, { allowPrivateNetwork }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ocpi-partners'] });
      toast({ variant: 'success', title: t('roaming.partners.privateNetworkSaved') });
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const rawTokenMutation = useMutation({
    mutationFn: (allowRawToken: boolean) =>
      api.patch(`/v1/ocpi/partners/${id ?? ''}`, { allowRawToken }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ocpi-partners'] });
      toast({ variant: 'success', title: t('roaming.partners.rawTokenSaved') });
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const newTokenMutation = useMutation({
    mutationFn: () =>
      api.post<{ registrationToken: string }>(
        `/v1/ocpi/partners/${id ?? ''}/registration-token`,
        {},
      ),
    onSuccess: (result) => {
      setNewTokenOpen(false);
      setIssuedToken(result.registrationToken);
      void queryClient.invalidateQueries({ queryKey: ['ocpi-partners'] });
    },
    onError: (err) => {
      setNewTokenOpen(false);
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: () => api.delete(`/v1/ocpi/partners/${id ?? ''}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ocpi-partners'] });
      void navigate('/roaming/partners');
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const statusMutation = useMutation({
    mutationFn: (status: 'suspended' | 'connected') =>
      api.patch(`/v1/ocpi/partners/${id ?? ''}`, { status }),
    onSuccess: (_, status) => {
      toast({
        variant: 'success',
        title:
          status === 'suspended' ? t('roaming.partners.suspended') : t('roaming.partners.resumed'),
      });
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
    onSettled: () => {
      setStatusOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['ocpi-partners'] });
    },
  });

  if (isLoading) return <LoadingLogo />;
  if (partner == null) {
    return (
      <DetailPage backTo="/roaming/partners" title={t('nav.roaming')}>
        <ErrorState
          error={partnerError}
          onRetry={() => {
            void refetchPartner();
          }}
        />
      </DetailPage>
    );
  }

  // A suspended partner cannot register: it is resumed, or disconnected first.
  const suspended = partner.status === 'suspended';
  const canRegister = canWrite && partner.status !== 'connected' && !suspended;

  return (
    <DetailPage
      backTo="/roaming/partners"
      title={partner.name}
      subtitle={
        <>
          <CopyableId id={partner.id} />
          <p className="text-muted-foreground">
            {partner.countryCode}-{partner.partyId}
          </p>
        </>
      }
      nav={
        <EntityNavButtons resource="ocpi/partners" basePath="/roaming/partners" currentId={id} />
      }
      actions={
        <>
          {canRegister && (
            <Button
              variant="outline"
              onClick={() => {
                setNewTokenOpen(true);
              }}
            >
              {t('roaming.partners.newRegistrationToken')}
            </Button>
          )}
          {canRegister && partner.versionUrl != null && (
            <Button
              className="relative"
              onClick={() => {
                registerMutation.reset();
                // Without the partner's token there is nothing to register with.
                if (partner.hasPartnerRegistrationToken === true) registerMutation.mutate(null);
                else setPartnerTokenOpen(true);
              }}
              disabled={registerMutation.isPending}
            >
              <ButtonPendingLabel pending={registerMutation.isPending}>
                {t('roaming.partners.register')}
              </ButtonPendingLabel>
            </Button>
          )}
          {partner.status === 'connected' && (
            <DisableButton
              access="roaming:write"
              label={t('roaming.partners.suspend')}
              onClick={() => {
                setStatusOpen(true);
              }}
            />
          )}
          {suspended && (
            <EnableButton
              access="roaming:write"
              label={t('roaming.partners.resume')}
              onClick={() => {
                setStatusOpen(true);
              }}
            />
          )}
          {canWrite && partner.status !== 'disconnected' && (
            <Button
              variant="destructive"
              onClick={() => {
                setDisconnectOpen(true);
              }}
            >
              {t('roaming.partners.disconnect')}
            </Button>
          )}
        </>
      }
    >
      {issuedToken != null && (
        <Card>
          <CardContent className="space-y-3 pt-6">
            <p className="text-sm">{t('roaming.partners.tokenIssued')}</p>
            <div className="flex items-center gap-2 rounded-sm bg-muted p-3 text-xs">
              <span className="break-all select-all">{issuedToken}</span>
              <CopyButton value={issuedToken} />
            </div>
            <p className="text-xs text-muted-foreground">{t('roaming.partners.tokenWarning')}</p>
          </CardContent>
        </Card>
      )}

      {registerMutation.isError && !partnerTokenOpen && (
        <SaveError error={registerMutation.error} />
      )}
      {registerFailed && (
        <Alert variant="warning" role="status" className="items-start">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            <p>
              {registerMutation.data == null
                ? t('roaming.partners.registerNoResult')
                : t('roaming.partners.registerFailed', {
                    reason: syncFailureReason(t, registerMutation.data.errorMessage ?? ''),
                  })}
            </p>
            <Button
              variant="link"
              size="inline"
              onClick={() => {
                registerMutation.reset();
                setPartnerTokenOpen(true);
              }}
            >
              {t('roaming.partners.enterPartnerToken')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">{t('common.status')}</CardTitle>
          </CardHeader>
          <CardContent>
            <Badge variant={roamingPartnerStatusVariant(partner.status)}>
              {t(
                `roaming.partnerStatuses.${partner.status}` as 'roaming.partnerStatuses.connected',
                {
                  defaultValue: partner.status,
                },
              )}
            </Badge>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">{t('roaming.partners.version')}</CardTitle>
          </CardHeader>
          <CardContent>
            <span className="text-lg font-semibold">{partner.version ?? '-'}</span>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">
              {t('roaming.partners.versionsUrl')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <span className="text-sm break-all">{partner.versionUrl ?? '-'}</span>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="space-y-1 pt-6">
          <CheckboxField
            id="partner-allow-private-network"
            label={t('roaming.partners.allowPrivateNetwork')}
            checked={partner.allowPrivateNetwork}
            disabled={!canWrite || privateNetworkMutation.isPending}
            onChange={(e) => {
              privateNetworkMutation.mutate(e.target.checked);
            }}
          />
          <p className="text-xs text-muted-foreground">
            {t('roaming.partners.allowPrivateNetworkHint')}
          </p>
          <div className="flex items-center gap-2 pt-3">
            <Checkbox
              id="partner-allow-raw-token"
              checked={partner.allowRawToken}
              disabled={!canWrite || rawTokenMutation.isPending}
              onChange={(e) => {
                rawTokenMutation.mutate(e.target.checked);
              }}
            />
            <Label htmlFor="partner-allow-raw-token">{t('roaming.partners.allowRawToken')}</Label>
          </div>
          <p className="text-xs text-muted-foreground">{t('roaming.partners.allowRawTokenHint')}</p>
        </CardContent>
      </Card>

      {partner.status === 'connected' && partner.approvedRoles.length === 0 && (
        <InfoNote tone="warning" role="status">
          {t('roaming.partners.noApprovedRole')}
        </InfoNote>
      )}
      {partner.refusedTokens != null && partner.refusedTokens.count > 0 && (
        <Alert variant="warning" className="items-start" data-testid="refused-tokens">
          <AlertTriangle className="mt-0.5 h-4 w-4" />
          <AlertDescription className="space-y-2">
            <p className="font-medium">
              {t('roaming.partners.refusedTokensLine', { count: partner.refusedTokens.count })}
            </p>
            <p>{t('roaming.partners.refusedTokensHint')}</p>
            {partner.refusedTokens.tokens != null && (
              <ul className="space-y-1">
                {partner.refusedTokens.tokens.map((token) => (
                  <li key={`${token.idToken} ${token.refusedAt}`} className="break-all">
                    {token.idToken} ({formatDateTime(token.refusedAt, timezone)}): {token.reason}
                  </li>
                ))}
              </ul>
            )}
          </AlertDescription>
        </Alert>
      )}
      <PartnerRolesCard
        partnerId={partner.id}
        declaredRoles={partner.roles}
        approvedRoles={partner.approvedRoles}
        rolesApprovedAt={partner.rolesApprovedAt}
        canWrite={canWrite}
      />

      <Card>
        <CardHeader>
          <CardTitle>{t('roaming.partners.endpoints')}</CardTitle>
        </CardHeader>
        <CardContent>
          {partner.endpoints.length === 0 ? (
            <EmptyState>{t('roaming.partners.noEndpoints')}</EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('roaming.partners.module')}</TableHead>
                  <TableHead>{t('roaming.partners.role')}</TableHead>
                  <TableHead>{t('roaming.partners.url')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {partner.endpoints.map((ep) => (
                  <TableRow key={ep.id}>
                    <TableCell className="font-medium">{ep.module}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{ep.interfaceRole}</Badge>
                    </TableCell>
                    <TableCell className="text-sm break-all">{ep.url}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('roaming.partners.syncs')}</CardTitle>
        </CardHeader>
        <CardContent>
          {syncLoading ? (
            <LoadingState />
          ) : syncFailed ? (
            <ErrorState onRetry={refetchSync} />
          ) : syncLog == null || syncLog.length === 0 ? (
            <EmptyState>{t('roaming.partners.noSyncLog')}</EmptyState>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortableTableHead sortKey="module" sort={syncSort}>
                      {t('roaming.partners.module')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="direction" sort={syncSort}>
                      {t('roaming.partners.direction')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="action" sort={syncSort}>
                      {t('roaming.partners.action')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="status" sort={syncSort}>
                      {t('common.status')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="objectsCount" sort={syncSort}>
                      {t('roaming.partners.objects')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="createdAt" sort={syncSort}>
                      {t('common.created')}
                    </SortableTableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {syncLog.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell>{entry.module}</TableCell>
                      <TableCell>{entry.direction}</TableCell>
                      <TableCell>{entry.action}</TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            entry.status === 'completed'
                              ? 'success'
                              : entry.status === 'failed'
                                ? 'destructive'
                                : 'warning'
                          }
                        >
                          {t(`roaming.syncStatuses.${entry.status}`)}
                        </Badge>
                        {entry.errorMessage != null && (
                          <p className="mt-1 max-w-80 text-xs whitespace-normal text-muted-foreground">
                            {syncFailureReason(t, entry.errorMessage)}
                          </p>
                        )}
                      </TableCell>
                      <TableCell>{entry.objectsCount}</TableCell>
                      <TableCell>{formatDateTime(entry.createdAt, timezone)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {syncTotalPages > 1 && (
                <Pagination
                  page={syncPage}
                  totalPages={syncTotalPages}
                  onPageChange={setSyncPage}
                />
              )}
            </>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={partnerTokenOpen}
        onOpenChange={(open) => {
          setPartnerTokenOpen(open);
          setPartnerTokenMissing(false);
        }}
        variant="default"
        asForm
        title={t('roaming.partners.registerTitle')}
        description={t('roaming.partners.registerDescription')}
        confirmLabel={t('roaming.partners.register')}
        isPending={registerMutation.isPending}
        onConfirm={() => {
          setPartnerTokenMissing(partnerToken.trim() === '');
          if (partnerToken.trim() !== '') registerMutation.mutate(partnerToken.trim());
          return false;
        }}
      >
        <FormField
          id="partner-registration-token"
          label={t('roaming.partners.partnerTokenLabel')}
          help={t('roaming.partners.partnerTokenHelp')}
          error={partnerTokenMissing ? t('validation.required') : undefined}
        >
          <Input
            id="partner-registration-token"
            value={partnerToken}
            autoComplete="off"
            onChange={(e) => {
              setPartnerToken(e.target.value);
              setPartnerTokenMissing(false);
            }}
          />
        </FormField>
        {registerMutation.isError && <SaveError error={registerMutation.error} />}
      </ConfirmDialog>

      <ConfirmDialog
        open={statusOpen}
        onOpenChange={setStatusOpen}
        variant={suspended ? 'default' : 'destructive'}
        title={suspended ? t('roaming.partners.resumeTitle') : t('roaming.partners.suspendTitle')}
        description={t(
          suspended ? 'roaming.partners.resumeDescription' : 'roaming.partners.suspendDescription',
          { partner: partner.name },
        )}
        confirmLabel={suspended ? t('roaming.partners.resume') : t('roaming.partners.suspend')}
        isPending={statusMutation.isPending}
        onConfirm={() => {
          statusMutation.mutate(suspended ? 'connected' : 'suspended');
          return false;
        }}
      />

      <ConfirmDialog
        open={disconnectOpen}
        onOpenChange={setDisconnectOpen}
        title={t('roaming.partners.disconnectTitle')}
        description={t('roaming.partners.disconnectDescription')}
        confirmLabel={t('roaming.partners.disconnect')}
        variant="destructive"
        onConfirm={() => {
          disconnectMutation.mutate();
        }}
        isPending={disconnectMutation.isPending}
      />

      <ConfirmDialog
        open={newTokenOpen}
        onOpenChange={setNewTokenOpen}
        title={t('roaming.partners.newRegistrationTokenTitle')}
        description={t('roaming.partners.newRegistrationTokenDescription')}
        confirmLabel={t('roaming.partners.newRegistrationToken')}
        onConfirm={() => {
          newTokenMutation.mutate();
        }}
        isPending={newTokenMutation.isPending}
      />

      <EntityHistoryTab entityType="ocpi_partner" entityId={id ?? ''} />
    </DetailPage>
  );
}
