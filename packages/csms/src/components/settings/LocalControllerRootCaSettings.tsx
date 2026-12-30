// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { EditButton } from '@/components/edit-button';
import { useToast } from '@/components/ui/toast';
import { proofBody, useProofStep } from '@/components/depot-systems/use-proof-step';
import { api } from '@/lib/api';
import { certificateOnlyError } from '@/lib/field-checks';
import { useHasCompanyWidePermission } from '@/lib/auth';

const URL_ = '/v1/settings/local-controller-ca/csms-root';
export const LOCAL_CONTROLLER_ROOT_CA_KEY = ['local-controller-root-ca'] as const;

/**
 * The CA certificates a Local Controller checks this CSMS against. The
 * installer gets them with the setup code, so setup codes need them. Changed
 * with a fresh proof, like the Local Controller CA.
 */
export function LocalControllerRootCaSettings(): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasCompanyWidePermission('settings.system:write');
  const proof = useProofStep();
  const [open, setOpen] = useState(false);
  const [certificates, setCertificates] = useState('');

  const { data } = useQuery({
    queryKey: LOCAL_CONTROLLER_ROOT_CA_KEY,
    queryFn: () => api.get<{ certificates: string }>(URL_),
  });
  const save = useMutation({
    mutationFn: () =>
      api.put<{ certificates: string }>(URL_, { certificates, ...proofBody(proof) }),
    onSuccess: (saved) => {
      queryClient.setQueryData(LOCAL_CONTROLLER_ROOT_CA_KEY, saved);
      setOpen(false);
      toast({ title: t('settings.localControllerRootCa.saved'), variant: 'success' });
    },
    onError: (err: unknown) => {
      proof.failed(err);
    },
  });
  const configured = data != null && data.certificates !== '';

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.localControllerRootCa.title')}</CardTitle>
        <CardDescription>{t('settings.localControllerRootCa.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          {data != null && (
            <Badge variant={configured ? 'success' : 'outline'}>
              {configured
                ? t('settings.localControllerCa.configured')
                : t('settings.localControllerCa.notConfigured')}
            </Badge>
          )}
          <EditButton
            access={canWrite}
            label={t('common.edit')}
            onClick={() => {
              save.reset();
              proof.reset();
              setCertificates(data?.certificates ?? '');
              setOpen(true);
            }}
          />
        </div>
      </CardContent>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t('settings.localControllerRootCa.title')}
        description={t('settings.localControllerRootCa.description')}
        confirmLabel={t('common.save')}
        variant="default"
        asForm
        isPending={save.isPending}
        onConfirm={() => {
          if (certificateOnlyError(t, certificates) != null) return false;
          if (proof.ready()) save.mutate();
          return false;
        }}
      >
        <FormField
          id="lc-csms-root-ca"
          label={t('settings.localControllerRootCa.certificates')}
          help={t('settings.localControllerRootCa.help')}
          error={certificateOnlyError(t, certificates)}
        >
          <Textarea
            id="lc-csms-root-ca"
            rows={8}
            className="font-mono"
            spellCheck={false}
            value={certificates}
            onChange={(e) => {
              setCertificates(e.target.value);
              save.reset();
            }}
          />
        </FormField>
        {proof.field('lc-csms-root-ca-proof', t('settings.localControllerCa.proofHint'))}
        {save.isError && <SaveError error={save.error} />}
      </ConfirmDialog>
    </Card>
  );
}
