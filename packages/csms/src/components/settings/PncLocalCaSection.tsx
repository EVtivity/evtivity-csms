// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { CreateButton } from '@/components/create-button';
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
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { CardSection } from '@/components/ui/card-section';
import { FormField } from '@/components/ui/form-field';

export interface LocalCaStatus {
  configured: boolean;
  createdAt: string | null;
  /** The CPO Sub-CAs that sign station V2G certificates exist. */
  cpoSubCa: boolean;
  certificates: Array<{
    schema: 2 | 20;
    role:
      | 'moRoot'
      | 'moSubCa1'
      | 'moSubCa2'
      | 'cpsRoot'
      | 'cpsSubCa1'
      | 'cpsSubCa2'
      | 'cpsLeaf'
      | 'cpoSubCa1'
      | 'cpoSubCa2';
    subject: string;
    serialNumber: string;
    validFrom: string;
    validTo: string;
  }>;
}

/** Whether the eMAID fields take these values, as the API does. Empty is not set yet. */
export const isEmaidCountry = (text: string): boolean => /^([A-Z]{2})?$/.test(text);
export const isEmaidProviderId = (text: string): boolean => /^([A-Z0-9]{3})?$/.test(text);

export interface PncLocalCaSectionProps {
  emaidCountry: string;
  emaidProviderId: string;
  /** Save was pressed: a value the fields do not take shows its message. */
  submitted: boolean;
  onEmaidCountryChange: (value: string) => void;
  onEmaidProviderIdChange: (value: string) => void;
}

/**
 * Settings > Plug & Charge for the local provider: the eMAID prefix of the
 * contracts it issues and the contract CA (created once, keys never shown).
 */
export function PncLocalCaSection({
  emaidCountry,
  emaidProviderId,
  submitted,
  onEmaidCountryChange,
  onEmaidProviderIdChange,
}: PncLocalCaSectionProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  const canWrite = useHasPermission('settings.integrations:write');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cpoConfirmOpen, setCpoConfirmOpen] = useState(false);

  const { data: ca } = useQuery({
    queryKey: ['pnc-local-ca'],
    queryFn: () => api.get<LocalCaStatus>('/v1/pnc/settings/local-ca'),
    staleTime: 60_000,
  });

  const createMutation = useMutation({
    mutationFn: () => api.post<LocalCaStatus>('/v1/pnc/settings/local-ca', {}),
    onSuccess: (status) => {
      queryClient.setQueryData(['pnc-local-ca'], status);
      toast({ title: t('settings.pncLocalCaCreated'), variant: 'success' });
      setConfirmOpen(false);
    },
    onError: (err) => {
      toast({
        title: t('settings.pncLocalCaCreateFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
      setConfirmOpen(false);
    },
  });

  const cpoMutation = useMutation({
    mutationFn: () => api.post<LocalCaStatus>('/v1/pnc/settings/local-ca/cpo-sub-ca', {}),
    onSuccess: (status) => {
      queryClient.setQueryData(['pnc-local-ca'], status);
      toast({ title: t('settings.pncLocalCpoCreated'), variant: 'success' });
      setCpoConfirmOpen(false);
    },
    onError: (err) => {
      toast({
        title: t('settings.pncLocalCpoCreateFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
      setCpoConfirmOpen(false);
    },
  });

  return (
    <CardSection className="space-y-4" data-testid="pnc-local-ca">
      <div className="space-y-1">
        <p className="text-sm font-medium">{t('settings.pncLocalCa')}</p>
        <p className="text-xs text-muted-foreground">{t('settings.pncLocalCaDescription')}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 items-start">
        <FormField
          id="pnc-emaid-country"
          label={t('settings.pncEmaidCountry')}
          error={submitted && !isEmaidCountry(emaidCountry) && t('settings.pncEmaidCountryInvalid')}
        >
          <Input
            id="pnc-emaid-country"
            value={emaidCountry}
            maxLength={2}
            onChange={(e) => {
              onEmaidCountryChange(e.target.value.toUpperCase());
            }}
            placeholder="US"
          />
        </FormField>
        <FormField
          id="pnc-emaid-provider"
          label={t('settings.pncEmaidProviderId')}
          error={
            submitted &&
            !isEmaidProviderId(emaidProviderId) &&
            t('settings.pncEmaidProviderIdInvalid')
          }
        >
          <Input
            id="pnc-emaid-provider"
            value={emaidProviderId}
            maxLength={3}
            onChange={(e) => {
              onEmaidProviderIdChange(e.target.value.toUpperCase());
            }}
            placeholder="EVT"
          />
        </FormField>
      </div>
      <p className="text-xs text-muted-foreground">{t('settings.pncEmaidHint')}</p>

      <div className="flex flex-wrap items-center gap-3">
        {ca != null && (
          <Badge variant={ca.configured ? 'success' : 'outline'}>
            {ca.configured
              ? t('settings.pncLocalCaConfigured')
              : t('settings.pncLocalCaNotConfigured')}
          </Badge>
        )}
        {ca?.createdAt != null && (
          <span className="text-xs text-muted-foreground">
            {t('settings.pncLocalCaCreatedAt', { date: formatDateTime(ca.createdAt, timezone) })}
          </span>
        )}
        {canWrite && ca != null && !ca.configured && (
          <CreateButton
            access={canWrite}
            label={t('settings.pncLocalCaCreate')}
            onClick={() => {
              setConfirmOpen(true);
            }}
          />
        )}
        {canWrite && ca?.configured === true && !ca.cpoSubCa && (
          <CreateButton
            access={canWrite}
            label={t('settings.pncLocalCpoCreate')}
            onClick={() => {
              setCpoConfirmOpen(true);
            }}
          />
        )}
      </div>
      {ca?.configured === true && (
        <p className="text-xs text-muted-foreground">
          {ca.cpoSubCa ? t('settings.pncLocalCpoActive') : t('settings.pncLocalCpoMissing')}
        </p>
      )}

      {ca?.configured === true && (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('settings.pncLocalCaEdition')}</TableHead>
                <TableHead>{t('settings.pncLocalCaRole')}</TableHead>
                <TableHead>{t('pnc.subject')}</TableHead>
                <TableHead>{t('pnc.validTo')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ca.certificates.map((cert) => (
                <TableRow key={`${String(cert.schema)}-${cert.role}`}>
                  <TableCell>ISO 15118-{String(cert.schema)}</TableCell>
                  <TableCell>{t(`settings.pncLocalCaRoles.${cert.role}`)}</TableCell>
                  <TableCell className="font-mono text-xs">{cert.subject}</TableCell>
                  <TableCell>{formatDateTime(cert.validTo, timezone)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t('settings.pncLocalCaCreate')}
        description={t('settings.pncLocalCaCreateConfirm')}
        confirmLabel={t('settings.pncLocalCaCreate')}
        variant="default"
        isPending={createMutation.isPending}
        onConfirm={() => {
          createMutation.mutate();
          return false;
        }}
      />
      <ConfirmDialog
        open={cpoConfirmOpen}
        onOpenChange={setCpoConfirmOpen}
        title={t('settings.pncLocalCpoCreate')}
        description={t('settings.pncLocalCpoCreateConfirm')}
        confirmLabel={t('settings.pncLocalCpoCreate')}
        variant="default"
        isPending={cpoMutation.isPending}
        onConfirm={() => {
          cpoMutation.mutate();
          return false;
        }}
      />
    </CardSection>
  );
}
