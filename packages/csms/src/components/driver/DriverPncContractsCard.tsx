// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { EntityLink } from '@/components/entity-link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime } from '@/lib/timezone';
import { FormField } from '@/components/ui/form-field';
import { driverTokensKey } from '@/lib/list-query-keys';

export interface PncContract {
  id: number;
  emaid: string;
  pcid: string;
  status: 'active' | 'revoked';
  createdAt: string;
  revokedAt: string | null;
}

export interface DriverPncContractsCardProps {
  driverId: string;
  timezone: string;
}

const PCID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/** Refusals that name one missing setting each; the page names all of them at once. */
const SETUP_CODES = new Set(['LOCAL_CA_NOT_CONFIGURED', 'EMAID_PREFIX_NOT_CONFIGURED']);

function needsSetup(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const code = (error.body as { code?: unknown } | null)?.code;
  return typeof code === 'string' && SETUP_CODES.has(code);
}

/**
 * ISO 15118 contracts of a driver for the local contract CA: each one is an
 * eMAID bound to the PCID of the vehicle that may install it. Shown when
 * Plug & Charge is enabled or the driver has contracts.
 */
export function DriverPncContractsCard({
  driverId,
  timezone,
}: DriverPncContractsCardProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('drivers:write');
  const [createOpen, setCreateOpen] = useState(false);
  const [pcid, setPcid] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<PncContract | null>(null);

  const {
    flags: { pncEnabled },
  } = useFeatureFlags();
  const {
    data: contracts,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['drivers', driverId, 'pnc-contracts'],
    queryFn: () => api.get<PncContract[]>(`/v1/drivers/${driverId}/pnc-contracts`),
    staleTime: 30_000,
  });

  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['drivers', driverId, 'pnc-contracts'] });
    void queryClient.invalidateQueries({ queryKey: driverTokensKey(driverId) });
  };

  const createMutation = useMutation({
    mutationFn: (value: string) =>
      api.post<PncContract>(`/v1/drivers/${driverId}/pnc-contracts`, { pcid: value }),
    onSuccess: (contract) => {
      toast({
        title: t('drivers.pncContractCreated', { emaid: contract.emaid }),
        variant: 'success',
      });
      invalidate();
      setCreateOpen(false);
    },
    onError: (err) => {
      if (needsSetup(err)) return;
      toast({
        title: t('drivers.pncContractCreateFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: number) =>
      api.post<PncContract>(`/v1/drivers/${driverId}/pnc-contracts/${String(id)}/revoke`, {}),
    onSuccess: () => {
      toast({ title: t('drivers.pncContractRevoked'), variant: 'success' });
      invalidate();
      setRevokeTarget(null);
    },
    onError: (err) => {
      toast({
        title: t('drivers.pncContractRevokeFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
      setRevokeTarget(null);
    },
  });

  const list = contracts ?? [];
  if (!pncEnabled && list.length === 0) return null;

  const pcidValid = PCID_PATTERN.test(pcid);
  function pcidError(): string | undefined {
    if (pcid === '') return submitted ? t('validation.required') : undefined;
    return pcidValid ? undefined : t('drivers.pncPcidInvalid');
  }

  return (
    <TabPanel
      data-testid="driver-pnc-contracts"
      title={t('drivers.pncContracts')}
      description={t('drivers.pncContractsHelp')}
      actions={
        canWrite ? (
          <CreateButton
            access={canWrite}
            label={t('drivers.pncContractCreate')}
            onClick={() => {
              setPcid('');
              setSubmitted(false);
              createMutation.reset();
              setCreateOpen(true);
            }}
          />
        ) : undefined
      }
      bodyClassName="space-y-2 text-sm"
    >
      {isLoading ? (
        <LoadingState />
      ) : isError ? (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      ) : list.length === 0 ? (
        <EmptyState>{t('drivers.pncContractsEmpty')}</EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('drivers.pncEmaid')}</TableHead>
                <TableHead>{t('drivers.pncPcid')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('common.created')}</TableHead>
                {canWrite && <TableHead />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((contract) => (
                <TableRow key={contract.id}>
                  <TableCell className="font-mono">{contract.emaid}</TableCell>
                  <TableCell className="font-mono">{contract.pcid}</TableCell>
                  <TableCell>
                    <Badge variant={contract.status === 'active' ? 'success' : 'destructive'}>
                      {t(`drivers.pncContractStatus.${contract.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell>{formatDateTime(contract.createdAt, timezone)}</TableCell>
                  {canWrite && (
                    <TableCell className="text-right">
                      {contract.status === 'active' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setRevokeTarget(contract);
                          }}
                        >
                          {t('drivers.pncContractRevoke')}
                        </Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <ConfirmDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title={t('drivers.pncContractCreate')}
        description={t('drivers.pncContractCreateConfirm')}
        confirmLabel={t('drivers.pncContractCreate')}
        variant="default"
        isPending={createMutation.isPending}
        onConfirm={() => {
          setSubmitted(true);
          if (pcidValid) createMutation.mutate(pcid);
          return false;
        }}
      >
        <FormField
          id="pnc-contract-pcid"
          label={t('drivers.pncPcid')}
          help={t('drivers.pncPcidHelp')}
          error={pcidError()}
        >
          <Input
            id="pnc-contract-pcid"
            value={pcid}
            maxLength={64}
            onChange={(e) => {
              setPcid(e.target.value);
            }}
            placeholder="WMIV1234567890ABC"
          />
        </FormField>
        {needsSetup(createMutation.error) && (
          <Alert variant="warning" role="alert" className="items-start">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              <p>{t('drivers.pncContractNeedsSetup')}</p>
              <EntityLink
                fallback={null}
                to="/settings?tab=integrations&sub=pnc"
                className="text-link hover:underline"
              >
                {t('drivers.pncOpenSettings')}
              </EntityLink>
            </AlertDescription>
          </Alert>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={revokeTarget != null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title={t('drivers.pncContractRevoke')}
        description={t('drivers.pncContractRevokeConfirm', { emaid: revokeTarget?.emaid ?? '' })}
        confirmLabel={t('drivers.pncContractRevoke')}
        isPending={revokeMutation.isPending}
        onConfirm={() => {
          if (revokeTarget != null) revokeMutation.mutate(revokeTarget.id);
          return false;
        }}
      />
    </TabPanel>
  );
}
