// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ColumnVisibilityToggle } from '@/components/ColumnVisibilityToggle';
import { useColumnVisibility } from '@/hooks/use-column-visibility';
import { useListSort } from '@/hooks/use-list-sort';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { TabsContent } from '@/components/ui/tabs';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { certificateSortTexts } from '@/lib/certificate-source';
import { certificateOnlyError } from '@/lib/field-checks';
import { useHasPermission } from '@/lib/auth';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { ListFilterBar } from '@/components/FilterBar';
import type { ColumnMeta } from '@/lib/column-visibility';
import { certificateStatusVariant } from '@/lib/status-variants';
import { Textarea } from '@/components/ui/textarea';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/toast';
import { HAND_SIGN_PROBLEMS, problemIn } from '@/components/charger-certificates/authority';
import { useCanChangeCertificates } from '@/components/charger-certificates/batches';
import { PemField } from '@/components/charger-certificates/PemField';
import { EntityLink } from '@/components/entity-link';
import { CopyButton } from '@/components/ui/copy-button';
import { DownloadButton } from '@/components/download-button';
import { ViewIconButton } from '@/components/view-icon-button';
import { saveTextFile } from '@/lib/recovery-codes-file';

/** The sort keys of `GET /v1/pnc/csr-requests` (the API list sort definition in `lib/sorts/`). */
const CSR_SORT_KEYS = ['certificateType', 'status', 'createdAt', 'source'] as const;

export const CSR_COLUMNS: ColumnMeta[] = [
  {
    key: 'station',
    label: 'pnc.station',
    defaultVisible: true,
    defaultVisibleMobile: true,
    alwaysVisible: true,
  },
  { key: 'status', label: 'common.status', defaultVisible: true, defaultVisibleMobile: true },
  { key: 'subject', label: 'pnc.subject', defaultVisible: true, defaultVisibleMobile: false },
  {
    key: 'certificateType',
    label: 'pnc.certificateType',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
  { key: 'createdAt', label: 'common.created', defaultVisible: true, defaultVisibleMobile: false },
  { key: 'source', label: 'pnc.source', defaultVisible: false, defaultVisibleMobile: false },
];

/** Every state `CsrStatus` shows. */
const CSR_STATES = ['pending', 'submitted', 'signed', 'rejected', 'sent', 'installed', 'refused'];

interface CsrRequest {
  id: number;
  stationId: string | null;
  stationOcppId: string | null;
  subject: string | null;
  csr: string;
  certificateType: string;
  status: string;
  stationStatus: 'sent' | 'installed' | 'refused' | null;
  stationStatusReason: string | null;
  providerReference: string | null;
  errorMessage: string | null;
  /** An open installation waits for it. */
  endsInstallation: boolean;
  submittedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

/** Whether the operator can (again) sign the request: until the station installed its certificate. */
function canSign(csr: CsrRequest): boolean {
  return csr.status === 'pending' || (csr.status === 'signed' && csr.stationStatus !== 'installed');
}

/** The certificate a charger signs in with (security profile 3). */
const CHARGER_CERTIFICATE = 'ChargingStationCertificate';

/** The requests of every type, in the tabs of Plug and Charge. */
export function CsrRequestsTab(): React.JSX.Element {
  return (
    <TabsContent value="csr">
      <CsrRequests />
    </TabsContent>
  );
}

/** The requests stations sent; `chargersOnly` leaves out those of Plug and Charge. */
export function CsrRequests({
  chargersOnly = false,
}: {
  chargersOnly?: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const canWriteCertificates = useHasPermission('certificates:write');
  // Signing lets a charger in and rejecting ends an installation: the permissions of one.
  const canChangeChargers = useCanChangeCertificates();
  const hasSignPermission = (csr: CsrRequest): boolean =>
    csr.certificateType === CHARGER_CERTIFICATE ? canChangeChargers : canWriteCertificates;
  const mayReject = (csr: CsrRequest): boolean =>
    csr.endsInstallation ? canChangeChargers : canWriteCertificates;

  const [csrStatusFilter, setCsrStatusFilter] = useState(chargersOnly ? 'pending' : '');
  const { visibility, setVisibility } = useColumnVisibility('csr-requests', CSR_COLUMNS);

  // Sign CSR dialog
  const [signing, setSigning] = useState<CsrRequest | null>(null);
  const [signedChain, setSignedChain] = useState('');
  const [viewed, setViewed] = useState<CsrRequest | null>(null);
  const [rejecting, setRejecting] = useState<CsrRequest | null>(null);

  const csrSort = useListSort(CSR_SORT_KEYS, {
    certificateType: certificateSortTexts(t, []).certificateType,
    status: certificateSortTexts(t, CSR_STATES).status,
    source: null,
  });
  const csrParams = {
    ...(csrStatusFilter ? { status: csrStatusFilter } : {}),
    ...(chargersOnly ? { certificateType: CHARGER_CERTIFICATE, signable: 'true' } : {}),
    ...csrSort.params,
  };

  const {
    data: csrRequests,
    isLoading,
    isError,
    refetch,
    page: csrPage,
    totalPages: csrTotalPages,
    setPage: setCsrPage,
  } = usePaginatedQuery<CsrRequest>('pnc-csr-requests', '/v1/pnc/csr-requests', csrParams);

  const signCsrMutation = useMutation({
    mutationFn: ({ id }: CsrRequest) =>
      api.post(`/v1/pnc/csr-requests/${String(id)}/sign`, {
        signedCertificateChain: signedChain,
      }),
    onSuccess: (_answer, { certificateType }) => {
      void queryClient.invalidateQueries({ queryKey: ['pnc-csr-requests'] });
      if (certificateType === CHARGER_CERTIFICATE) {
        toast({ title: t('chargerCertificates.handSign.stored'), variant: 'success' });
      }
      closeSign();
    },
  });
  const closeSign = (): void => {
    setSigning(null);
    setSignedChain('');
    signCsrMutation.reset();
  };
  const problem = problemIn(signCsrMutation.error, HAND_SIGN_PROBLEMS);

  const rejectCsrMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (id: number) => api.post(`/v1/pnc/csr-requests/${String(id)}/reject`, {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pnc-csr-requests'] });
    },
  });

  return (
    <>
      <Card>
        <CardHeader
          variant="actions"
          title={t(chargersOnly ? 'chargerCertificates.requests.title' : 'pnc.csrRequests')}
          description={chargersOnly ? t('chargerCertificates.requests.description') : undefined}
          filterBar={
            <ListFilterBar
              layout="inline"
              filters={
                <Select
                  aria-label={t('common.filterByStatus')}
                  value={csrStatusFilter}
                  onChange={(e) => {
                    setCsrStatusFilter(e.target.value);
                  }}
                  className="w-32"
                >
                  <option value="">{t('common.all')}</option>
                  <option value="pending">{t('pnc.pending')}</option>
                  <option value="submitted">{t('pnc.submitted')}</option>
                  <option value="signed">{t('pnc.signed')}</option>
                  <option value="rejected">{t('pnc.rejected')}</option>
                  <option value="expired">{t('pnc.expired')}</option>
                </Select>
              }
              activeCount={csrStatusFilter ? 1 : 0}
              columns={
                <ColumnVisibilityToggle
                  tableKey="csr-requests"
                  columns={CSR_COLUMNS}
                  visibility={visibility}
                  onChange={setVisibility}
                />
              }
            />
          }
        />
        <CardContent>
          {isLoading ? (
            <LoadingState />
          ) : isError ? (
            <ErrorState onRetry={refetch} />
          ) : csrRequests == null || csrRequests.length === 0 ? (
            <EmptyState>{t('pnc.noCsrRequests')}</EmptyState>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('pnc.station')}</TableHead>
                    {visibility['status'] === true && (
                      <SortableTableHead sortKey="status" sort={csrSort}>
                        {t('common.status')}
                      </SortableTableHead>
                    )}
                    {visibility['subject'] === true && <TableHead>{t('pnc.subject')}</TableHead>}
                    {visibility['certificateType'] === true && (
                      <SortableTableHead sortKey="certificateType" sort={csrSort}>
                        {t('pnc.certificateType')}
                      </SortableTableHead>
                    )}
                    {visibility['createdAt'] === true && (
                      <SortableTableHead sortKey="createdAt" sort={csrSort}>
                        {t('common.created')}
                      </SortableTableHead>
                    )}
                    {visibility['source'] === true && (
                      <SortableTableHead sortKey="source" sort={csrSort}>
                        {t('pnc.source')}
                      </SortableTableHead>
                    )}
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {csrRequests.map((csr) => (
                    <TableRow key={csr.id}>
                      <TableCell>
                        {csr.stationId != null ? (
                          <EntityLink
                            to={`/stations/${csr.stationId}`}
                            className="text-link hover:underline"
                          >
                            {csr.stationOcppId ?? t('common.unnamedStation')}
                          </EntityLink>
                        ) : (
                          '-'
                        )}
                      </TableCell>
                      {visibility['status'] === true && (
                        <TableCell>
                          <CsrStatus csr={csr} />
                        </TableCell>
                      )}
                      {visibility['subject'] === true && (
                        <TableCell className="max-w-48 truncate" title={csr.subject ?? undefined}>
                          {csr.subject ?? '-'}
                        </TableCell>
                      )}
                      {visibility['certificateType'] === true && (
                        <TableCell>
                          {t(
                            `pnc.certificateTypes.${csr.certificateType}` as 'pnc.certificateTypes.V2GRootCertificate',
                            { defaultValue: csr.certificateType },
                          )}
                        </TableCell>
                      )}
                      {visibility['createdAt'] === true && (
                        <TableCell>{formatDateTime(csr.createdAt, timezone)}</TableCell>
                      )}
                      {visibility['source'] === true && (
                        <TableCell>{csr.providerReference ?? '-'}</TableCell>
                      )}
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1 md:flex-nowrap">
                          <ViewIconButton
                            title={t('pnc.viewRequest')}
                            onClick={() => {
                              setViewed(csr);
                            }}
                          />
                          {hasSignPermission(csr) && canSign(csr) && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setSigning(csr);
                              }}
                            >
                              {csr.status === 'pending' ? t('pnc.sign') : t('pnc.signAgain')}
                            </Button>
                          )}
                          {mayReject(csr) && csr.status === 'pending' && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setRejecting(csr);
                              }}
                              disabled={rejectCsrMutation.isPending}
                            >
                              {t('pnc.reject')}
                            </Button>
                          )}
                        </div>
                        {csr.errorMessage != null && (
                          <span className="block max-w-64 text-xs whitespace-normal text-destructive">
                            {csr.errorMessage}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Pagination page={csrPage} totalPages={csrTotalPages} onPageChange={setCsrPage} />
            </>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={viewed != null}
        onOpenChange={(open) => {
          if (!open) setViewed(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('pnc.certificateRequest')}</DialogTitle>
          </DialogHeader>
          {viewed != null && (
            <>
              <p className="text-sm">
                {[viewed.stationOcppId, viewed.subject].filter((v) => v != null).join(', ')}
              </p>
              <FormField id="csr-text" label={t('pnc.requestText')}>
                <Textarea id="csr-text" className="h-48 font-mono" value={viewed.csr} readOnly />
              </FormField>
              <DialogFooter>
                <CopyButton value={viewed.csr} text={t('common.copy')} size="default" />
                <DownloadButton
                  label={t('pnc.downloadRequest')}
                  onClick={() => {
                    saveTextFile(`${viewed.stationOcppId ?? 'station'}.csr`, viewed.csr);
                  }}
                />
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {rejecting != null && (
        <ConfirmDialog
          open
          onOpenChange={() => {
            setRejecting(null);
          }}
          title={t('pnc.rejectTitle')}
          description={t(
            rejecting.certificateType === CHARGER_CERTIFICATE
              ? 'pnc.rejectCharger'
              : 'pnc.rejectDescription',
            { name: rejecting.stationOcppId ?? t('common.unnamedStation') },
          )}
          confirmLabel={t('pnc.reject')}
          onConfirm={() => {
            rejectCsrMutation.mutate(rejecting.id);
          }}
        >
          {rejecting.endsInstallation && (
            <Alert variant="warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{t('pnc.rejectEndsInstallation')}</AlertDescription>
            </Alert>
          )}
        </ConfirmDialog>
      )}

      {/* Sign CSR Dialog */}
      <Dialog
        open={signing != null}
        onOpenChange={(open) => {
          if (!open) closeSign();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('pnc.signCsr')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('pnc.signCsrDescription')}</p>
            <PemField
              id="signed-chain"
              label={t('pnc.signedCertificateChain')}
              value={signedChain}
              rows={8}
              error={
                problem == null
                  ? certificateOnlyError(t, signedChain)
                  : t(`chargerCertificates.handSign.${problem}`)
              }
              onChange={(text) => {
                setSignedChain(text);
                signCsrMutation.reset();
              }}
            />
            {signCsrMutation.isError && problem == null && (
              <SaveError error={signCsrMutation.error} />
            )}
          </div>
          <DialogFooter>
            {signing != null && hasSignPermission(signing) && (
              <Button
                onClick={() => {
                  if (certificateOnlyError(t, signedChain) != null) return;
                  signCsrMutation.mutate(signing);
                }}
                disabled={signCsrMutation.isPending || signedChain.trim() === ''}
              >
                {t('pnc.sign')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The state of a request; once signed, what the station said to the certificate. */
function CsrStatus({ csr }: { csr: CsrRequest }): React.JSX.Element {
  const { t } = useTranslation();
  const state = csr.status === 'signed' && csr.stationStatus != null ? csr.stationStatus : null;
  return (
    <>
      <Badge variant={certificateStatusVariant(state ?? csr.status)}>
        {t(`pnc.${state ?? csr.status}` as 'pnc.active', { defaultValue: csr.status })}
      </Badge>
      {state === 'sent' && (
        <p className="mt-1 max-w-64 text-xs whitespace-normal text-muted-foreground">
          {t('pnc.sentHint')}
        </p>
      )}
      {state === 'refused' && (
        <p className="mt-1 max-w-64 text-xs whitespace-normal text-muted-foreground">
          {csr.stationStatusReason != null
            ? t('pnc.refusedByStation', { reason: csr.stationStatusReason })
            : t('pnc.refusedNoReason')}
        </p>
      )}
    </>
  );
}
