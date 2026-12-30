// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useListSort } from '@/hooks/use-list-sort';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { RefreshButton } from '@/components/refresh-button';
import { UploadButton } from '@/components/upload-button';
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
import { useToast } from '@/components/ui/toast';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { SaveError } from '@/components/ui/field-error';
import { api } from '@/lib/api';
import { certificateOnlyError } from '@/lib/field-checks';
import { certificateSortTexts, certificateSourceText } from '@/lib/certificate-source';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { ListFilterBar } from '@/components/FilterBar';
import { certificateStatusVariant } from '@/lib/status-variants';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { Textarea } from '@/components/ui/textarea';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { FormField } from '@/components/ui/form-field';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

/** The sort keys of `GET /v1/pnc/ca-certificates` (the API list sort definition in `lib/sorts/`). */
const CA_CERTIFICATE_SORT_KEYS = [
  'certificateType',
  'subject',
  'issuer',
  'validTo',
  'status',
  'source',
] as const;

const CA_STATUSES = ['active', 'expired', 'revoked'];

interface CaCertificate {
  id: number;
  certificateType: string;
  serialNumber: string | null;
  issuer: string | null;
  subject: string | null;
  validFrom: string | null;
  validTo: string | null;
  status: string;
  source: string | null;
  createdAt: string;
}

function isExpiringSoon(validTo: string | null): boolean {
  if (validTo == null) return false;
  const diff = new Date(validTo).getTime() - Date.now();
  return diff > 0 && diff < 30 * 24 * 60 * 60 * 1000;
}

export function CaCertificatesTab(): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  // The trust store serves every station: its writes need access to every site.
  const canManageTrustStore = useHasCompanyWidePermission('certificates:write');

  const [caStatusFilter, setCaStatusFilter] = useState('');

  // Upload CA cert dialog
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadCertType, setUploadCertType] = useState('V2GRootCertificate');
  const [uploadPem, setUploadPem] = useState('');

  const [deleting, setDeleting] = useState<CaCertificate | null>(null);

  const caSort = useListSort(CA_CERTIFICATE_SORT_KEYS, certificateSortTexts(t, CA_STATUSES));
  const caParams = { ...(caStatusFilter ? { status: caStatusFilter } : {}), ...caSort.params };

  const {
    data: caCerts,
    isLoading,
    isError,
    refetch,
    page: caPage,
    totalPages: caTotalPages,
    setPage: setCaPage,
  } = usePaginatedQuery<CaCertificate>('pnc-ca-certificates', '/v1/pnc/ca-certificates', caParams);

  const uploadMutation = useMutation({
    mutationFn: (body: { certificate: string; certificateType: string }) =>
      api.post('/v1/pnc/ca-certificates', body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pnc-ca-certificates'] });
      setUploadOpen(false);
      setUploadPem('');
    },
  });

  const deleteCaMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (id: number) => api.delete(`/v1/pnc/ca-certificates/${String(id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pnc-ca-certificates'] });
    },
  });

  const refreshRootsMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () =>
      api.post<{ fetched: number; added: number }>('/v1/pnc/refresh-root-certificates', {}),
    onSuccess: ({ fetched, added }) => {
      toast({
        title:
          added > 0
            ? t('pnc.rootsAdded', { count: added })
            : t(fetched > 0 ? 'pnc.noNewRoots' : 'pnc.noRootsToFetch'),
        variant: added > 0 ? 'success' : 'info',
      });
      void queryClient.invalidateQueries({ queryKey: ['pnc-ca-certificates'] });
    },
  });

  return (
    <>
      <TabsContent value="ca">
        <Card>
          <CardHeader
            variant="actions"
            title={t('pnc.caCertificates')}
            data-testid="ca-certificates-header"
            actionsClassName="*:grow sm:*:grow-0"
            actions={
              canManageTrustStore ? (
                <>
                  <RefreshButton
                    label={t('pnc.refreshRootCerts')}
                    isPending={refreshRootsMutation.isPending}
                    onClick={() => {
                      refreshRootsMutation.mutate();
                    }}
                  />
                  <UploadButton
                    access={canManageTrustStore}
                    variant="default"
                    label={t('pnc.uploadCaCert')}
                    onClick={() => {
                      uploadMutation.reset();
                      setUploadCertType('V2GRootCertificate');
                      setUploadPem('');
                      setUploadOpen(true);
                    }}
                  />
                </>
              ) : undefined
            }
            filterBar={
              <ListFilterBar
                layout="inline"
                filters={
                  <Select
                    aria-label={t('common.status')}
                    value={caStatusFilter}
                    onChange={(e) => {
                      setCaStatusFilter(e.target.value);
                    }}
                    className="w-auto"
                  >
                    <option value="">{t('common.all')}</option>
                    <option value="active">{t('pnc.active')}</option>
                    <option value="expired">{t('pnc.expired')}</option>
                    <option value="revoked">{t('pnc.revoked')}</option>
                  </Select>
                }
                phoneFilters={
                  <FormField id="field-common-status" label={t('common.status')} as="custom">
                    <Select
                      aria-label={t('common.status')}
                      value={caStatusFilter}
                      onChange={(e) => {
                        setCaStatusFilter(e.target.value);
                      }}
                    >
                      <option value="">{t('common.all')}</option>
                      <option value="active">{t('pnc.active')}</option>
                      <option value="expired">{t('pnc.expired')}</option>
                      <option value="revoked">{t('pnc.revoked')}</option>
                    </Select>
                  </FormField>
                }
                activeCount={caStatusFilter ? 1 : 0}
                onClearAll={() => {
                  setCaStatusFilter('');
                }}
              />
            }
          />
          <CardContent className="space-y-4">
            {/* It explains the two buttons above. */}
            {canManageTrustStore && (
              <Alert variant="info">
                <Info className="h-4 w-4" />
                <AlertDescription>{t('pnc.caCertificatesHelp')}</AlertDescription>
              </Alert>
            )}
            {isLoading ? (
              <LoadingState />
            ) : isError ? (
              <ErrorState onRetry={refetch} />
            ) : caCerts == null || caCerts.length === 0 ? (
              <EmptyState>{t('pnc.noCaCertificates')}</EmptyState>
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <SortableTableHead sortKey="certificateType" sort={caSort}>
                        {t('pnc.certificateType')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="subject" sort={caSort}>
                        {t('pnc.subject')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="issuer" sort={caSort}>
                        {t('pnc.issuer')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="validTo" sort={caSort}>
                        {t('pnc.validTo')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="status" sort={caSort}>
                        {t('common.status')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="source" sort={caSort}>
                        {t('pnc.source')}
                      </SortableTableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {caCerts.map((cert) => (
                      <TableRow key={cert.id}>
                        <TableCell>
                          {t(
                            `pnc.certificateTypes.${cert.certificateType}` as 'pnc.certificateTypes.V2GRootCertificate',
                            { defaultValue: cert.certificateType },
                          )}
                        </TableCell>
                        <TableCell className="max-w-48 truncate">{cert.subject}</TableCell>
                        <TableCell className="max-w-48 truncate">{cert.issuer}</TableCell>
                        <TableCell>
                          {cert.validTo != null ? formatDateTime(cert.validTo, timezone) : '-'}
                          {isExpiringSoon(cert.validTo) && (
                            <Badge variant="secondary" className="ml-1">
                              {t('pnc.expiring')}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          {
                            <Badge variant={certificateStatusVariant(cert.status)}>
                              {t(`pnc.${cert.status}` as 'pnc.active', {
                                defaultValue: cert.status,
                              })}
                            </Badge>
                          }
                        </TableCell>
                        <TableCell>{certificateSourceText(t, cert.source)}</TableCell>
                        <TableCell>
                          {canManageTrustStore && (
                            <RemoveIconButton
                              access={canManageTrustStore}
                              title={t('common.delete')}
                              onClick={() => {
                                setDeleting(cert);
                              }}
                              disabled={deleteCaMutation.isPending}
                            />
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <Pagination page={caPage} totalPages={caTotalPages} onPageChange={setCaPage} />
              </>
            )}
          </CardContent>
        </Card>
      </TabsContent>

      <ConfirmDialog
        open={deleting != null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t('pnc.deleteCaTitle')}
        description={t('pnc.deleteCaConfirm', {
          subject: deleting?.subject ?? deleting?.certificateType ?? '',
        })}
        confirmLabel={t('common.delete')}
        onConfirm={() => {
          if (deleting != null) deleteCaMutation.mutate(deleting.id);
        }}
      />

      {/* Upload CA Certificate Dialog */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('pnc.uploadCaCert')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <FormField id="upload-cert-type" label={t('pnc.certificateType')}>
              <Select
                id="upload-cert-type"
                value={uploadCertType}
                onChange={(e) => {
                  setUploadCertType(e.target.value);
                  uploadMutation.reset();
                }}
              >
                <option value="V2GRootCertificate">
                  {t('pnc.certificateTypes.V2GRootCertificate')}
                </option>
                <option value="MORootCertificate">
                  {t('pnc.certificateTypes.MORootCertificate')}
                </option>
                <option value="CSMSRootCertificate">
                  {t('pnc.certificateTypes.CSMSRootCertificate')}
                </option>
                <option value="ManufacturerRootCertificate">
                  {t('pnc.certificateTypes.ManufacturerRootCertificate')}
                </option>
                <option value="OEMRootCertificate">
                  {t('pnc.certificateTypes.OEMRootCertificate')}
                </option>
              </Select>
            </FormField>
            <FormField id="upload-pem" label="PEM" error={certificateOnlyError(t, uploadPem)}>
              <Textarea
                id="upload-pem"
                className="h-48 font-mono"
                value={uploadPem}
                onChange={(e) => {
                  setUploadPem(e.target.value);
                  uploadMutation.reset();
                }}
                placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
                spellCheck={false}
              />
            </FormField>
          </div>
          {uploadMutation.isError && <SaveError error={uploadMutation.error} />}
          <DialogFooter>
            {canManageTrustStore && (
              <Button
                onClick={() => {
                  if (certificateOnlyError(t, uploadPem) != null) return;
                  uploadMutation.mutate({
                    certificate: uploadPem,
                    certificateType: uploadCertType,
                  });
                }}
                disabled={uploadMutation.isPending || uploadPem.trim() === ''}
              >
                {t('pnc.uploadCaCert')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
