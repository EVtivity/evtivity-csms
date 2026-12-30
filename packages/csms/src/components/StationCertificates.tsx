// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldPlus } from 'lucide-react';
import { RefreshButton } from '@/components/refresh-button';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState } from '@/components/ui/content-state';
import { Ocpp201Option } from '@/components/ocpp201-option';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { certificateOnlyError } from '@/lib/field-checks';
import { certificateSourceText } from '@/lib/certificate-source';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { stationCertificateState, stationCertificateStatusVariant } from '@/lib/status-variants';
import { useCanSendOcppCommand } from '@/lib/ocpp-command-access';
import { Textarea } from '@/components/ui/textarea';
import { StatusMessage } from '@/components/saved-message';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';

interface StationCertificate {
  id: number;
  stationId: string;
  certificateType: string;
  serialNumber: string | null;
  issuer: string | null;
  subject: string | null;
  validFrom: string | null;
  validTo: string | null;
  status: string;
  refusedByStation?: boolean;
  revokedReason?: string | null;
  source: string | null;
  createdAt: string;
}

interface StationCertificatesProps {
  stationId: string;
  ocppProtocol: string | null;
}

export function StationCertificates({
  stationId,
  ocppProtocol,
}: StationCertificatesProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  // Station certificate commands need certificates:write.
  const canSend = useCanSendOcppCommand();
  const canManage = canSend('InstallCertificate');

  const [installOpen, setInstallOpen] = useState(false);
  // OCPP 1.6 knows the root of the CSMS and of the manufacturer only.
  const is16 = ocppProtocol === 'ocpp1.6';
  const [installCertType, setInstallCertType] = useState(
    is16 ? 'CSMSRootCertificate' : 'V2GRootCertificate',
  );
  const [installPem, setInstallPem] = useState('');

  const { page, setPage, pageSize, pageCount } = useListPage();
  const {
    data: certs,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['stations', stationId, 'certificates', page, pageSize],
    queryFn: () =>
      api.get<{ data: StationCertificate[]; total: number }>(
        `/v1/stations/${stationId}/certificates?page=${String(page)}&limit=${String(pageSize)}`,
      ),
  });

  const installMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (body: { certificateType: string; certificate: string }) =>
      api.post(`/v1/stations/${stationId}/certificates/install`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'certificates'] });
      setInstallOpen(false);
    },
  });

  const queryInstalledMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.post(`/v1/stations/${stationId}/certificates/query`, {}),
  });

  const certificates = certs?.data ?? [];

  return (
    <>
      <TabPanel
        title={t('chargerCertificates.installedCertificates')}
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
        actions={
          canManage ? (
            <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
              <RefreshButton
                label={t('stations.refreshConfigurations')}
                isPending={queryInstalledMutation.isPending}
                onClick={() => {
                  queryInstalledMutation.mutate();
                }}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setInstallCertType('V2GRootCertificate');
                  setInstallPem('');
                  setInstallOpen(true);
                }}
              >
                <ShieldPlus className="h-4 w-4" />
                {t('chargerCertificates.installRoot')}
              </Button>
            </div>
          ) : undefined
        }
      >
        {queryInstalledMutation.isSuccess && (
          <StatusMessage tone="success">{t('pnc.commandSent')}</StatusMessage>
        )}

        {certificates.length === 0 ? (
          <EmptyState>{t('pnc.noStationCertificates')}</EmptyState>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('pnc.certificateType')}</TableHead>
                <TableHead>{t('pnc.subject')}</TableHead>
                <TableHead>{t('pnc.validTo')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('pnc.source')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {certificates.map((cert) => (
                <TableRow key={cert.id}>
                  <TableCell>
                    {t(
                      `pnc.certificateTypes.${cert.certificateType}` as 'pnc.certificateTypes.CSMSRootCertificate',
                      { defaultValue: cert.certificateType },
                    )}
                  </TableCell>
                  <TableCell className="max-w-48 truncate">
                    {/* The station names a certificate the CSMS never had by its serial only. */}
                    {cert.subject ??
                      (cert.serialNumber != null
                        ? `${t('pnc.serialNumber')}: ${cert.serialNumber}`
                        : '-')}
                  </TableCell>
                  <TableCell>
                    {cert.validTo != null ? formatDateTime(cert.validTo, timezone) : '-'}
                  </TableCell>
                  <TableCell>
                    {
                      <Badge variant={stationCertificateStatusVariant(cert.status)}>
                        {t(`pnc.${stationCertificateState(cert)}` as 'pnc.active', {
                          defaultValue: cert.status,
                        })}
                      </Badge>
                    }
                  </TableCell>
                  <TableCell>{certificateSourceText(t, cert.source)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pagination page={page} totalPages={pageCount(certs?.total ?? 0)} onPageChange={setPage} />
      </TabPanel>

      {canManage && (
        <Dialog open={installOpen} onOpenChange={setInstallOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('chargerCertificates.installRoot')}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <FormField id="install-cert-type" label={t('pnc.certificateType')}>
                <Select
                  id="install-cert-type"
                  value={installCertType}
                  onChange={(e) => {
                    setInstallCertType(e.target.value);
                  }}
                >
                  {!is16 && (
                    <>
                      <option value="V2GRootCertificate">
                        {t('pnc.certificateTypes.V2GRootCertificate')}
                      </option>
                      <option value="MORootCertificate">
                        {t('pnc.certificateTypes.MORootCertificate')}
                      </option>
                    </>
                  )}
                  <option value="CSMSRootCertificate">
                    {t('pnc.certificateTypes.CSMSRootCertificate')}
                  </option>
                  <option value="ManufacturerRootCertificate">
                    {t('pnc.certificateTypes.ManufacturerRootCertificate')}
                  </option>
                  {!is16 && (
                    <Ocpp201Option
                      value="OEMRootCertificate"
                      label={t('pnc.certificateTypes.OEMRootCertificate')}
                      unavailable={ocppProtocol === 'ocpp2.0.1'}
                    />
                  )}
                </Select>
              </FormField>
              <FormField id="install-pem" label="PEM" error={certificateOnlyError(t, installPem)}>
                <Textarea
                  id="install-pem"
                  className="h-48 font-mono"
                  value={installPem}
                  onChange={(e) => {
                    setInstallPem(e.target.value);
                  }}
                  placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
                  spellCheck={false}
                />
              </FormField>
            </div>
            <DialogFooter>
              <Button
                onClick={() => {
                  if (certificateOnlyError(t, installPem) != null) return;
                  installMutation.mutate({
                    certificateType: installCertType,
                    certificate: installPem,
                  });
                }}
                disabled={installMutation.isPending || installPem.trim() === ''}
              >
                {t('chargerCertificates.installRoot')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
