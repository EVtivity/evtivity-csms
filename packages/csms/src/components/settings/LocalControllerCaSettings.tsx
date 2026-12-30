// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CopyButton } from '@/components/ui/copy-button';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { SaveError } from '@/components/ui/field-error';
import { GenerateButton } from '@/components/generate-button';
import { UploadButton } from '@/components/upload-button';
import { useToast } from '@/components/ui/toast';
import { proofBody, useProofStep } from '@/components/depot-systems/use-proof-step';
import { api } from '@/lib/api';
import { certificateOnlyError } from '@/lib/field-checks';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

export const LOCAL_CONTROLLER_CA_KEY = ['local-controller-ca'] as const;

export interface LocalControllerCaStatus {
  configured: boolean;
  source: 'generated' | 'uploaded' | null;
  createdAt: string | null;
  dnsSuffix: string | null;
  subject: string | null;
  serialNumber: string | null;
  validFrom: string | null;
  validTo: string | null;
  certificate: string | null;
  weakCurve: boolean;
}

/**
 * The Local Controller CA of the Station tab: the operator CA the CSMS uses to
 * sign controller server certificates automatically. Generated or uploaded,
 * each with a fresh proof; the key is never shown.
 */
export function LocalControllerCaSettings(): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const canWrite = useHasCompanyWidePermission('settings.system:write');
  const proof = useProofStep();
  const [dialog, setDialog] = useState<'generate' | 'upload' | null>(null);
  const [certificate, setCertificate] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [dnsSuffix, setDnsSuffix] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const { data: ca } = useQuery({
    queryKey: LOCAL_CONTROLLER_CA_KEY,
    queryFn: () => api.get<LocalControllerCaStatus>('/v1/settings/local-controller-ca'),
  });

  const save = useMutation({
    mutationFn: (kind: 'generate' | 'upload') =>
      kind === 'generate'
        ? api.post<LocalControllerCaStatus>('/v1/settings/local-controller-ca/generate', {
            dnsSuffix: dnsSuffix.trim(),
            ...proofBody(proof),
          })
        : api.put<LocalControllerCaStatus>('/v1/settings/local-controller-ca', {
            certificate,
            privateKey,
            dnsSuffix: dnsSuffix.trim(),
            ...proofBody(proof),
          }),
    onSuccess: (status) => {
      queryClient.setQueryData(LOCAL_CONTROLLER_CA_KEY, status);
      setDialog(null);
      setCertificate('');
      setPrivateKey('');
      toast({ title: t('settings.localControllerCa.saved'), variant: 'success' });
    },
    onError: (err: unknown) => {
      proof.failed(err);
    },
  });

  const open = (kind: 'generate' | 'upload'): void => {
    save.reset();
    proof.reset();
    setSubmitted(false);
    setDnsSuffix(ca?.dnsSuffix ?? '');
    setDialog(kind);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.localControllerCa.title')}</CardTitle>
        <CardDescription>{t('settings.localControllerCa.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          {ca != null && (
            <Badge variant={ca.configured ? 'success' : 'outline'}>
              {ca.configured
                ? t('settings.localControllerCa.configured')
                : t('settings.localControllerCa.notConfigured')}
            </Badge>
          )}
          <GenerateButton
            access={canWrite}
            label={t('settings.localControllerCa.generate')}
            onClick={() => {
              open('generate');
            }}
          />
          <UploadButton
            access={canWrite}
            variant="outline"
            label={t('settings.localControllerCa.upload')}
            onClick={() => {
              open('upload');
            }}
          />
        </div>
        {ca?.configured === true && (
          <DescriptionList layout="grid" columns={2}>
            <DescriptionItem label={t('settings.localControllerCa.subject')}>
              <span className="break-all font-mono text-xs">{ca.subject}</span>
            </DescriptionItem>
            <DescriptionItem label={t('settings.localControllerCa.dnsSuffix')}>
              {ca.dnsSuffix ?? t('settings.localControllerCa.noDnsSuffix')}
            </DescriptionItem>
            <DescriptionItem label={t('settings.localControllerCa.source')}>
              {ca.source === 'generated'
                ? t('settings.localControllerCa.sourceGenerated')
                : t('settings.localControllerCa.sourceUploaded')}
            </DescriptionItem>
            <DescriptionItem label={t('settings.localControllerCa.validTo')}>
              {ca.validTo != null ? formatDateTime(ca.validTo, timezone) : t('common.na')}
            </DescriptionItem>
            <DescriptionItem label={t('settings.localControllerCa.certificate')}>
              {ca.certificate != null && (
                <CopyButton value={ca.certificate} text={t('common.copy')} />
              )}
            </DescriptionItem>
          </DescriptionList>
        )}
        {ca?.weakCurve === true && (
          <Alert variant="warning">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{t('settings.localControllerCa.weakCurve')}</AlertDescription>
          </Alert>
        )}
        <p className="text-xs text-muted-foreground">{t('settings.localControllerCa.trustHint')}</p>
      </CardContent>

      <ConfirmDialog
        open={dialog != null}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={
          dialog === 'upload'
            ? t('settings.localControllerCa.upload')
            : t('settings.localControllerCa.generate')
        }
        description={
          ca?.configured === true
            ? t('settings.localControllerCa.replaceWarning')
            : dialog === 'upload'
              ? t('settings.localControllerCa.uploadDescription')
              : t('settings.localControllerCa.generateDescription')
        }
        confirmLabel={
          dialog === 'upload'
            ? t('settings.localControllerCa.upload')
            : t('settings.localControllerCa.generate')
        }
        variant="default"
        asForm
        isPending={save.isPending}
        onConfirm={() => {
          setSubmitted(true);
          if (dialog == null || !proof.ready()) return false;
          if (dnsSuffix.trim() === '') return false;
          if (dialog === 'upload' && (certificate.trim() === '' || privateKey.trim() === '')) {
            return false;
          }
          if (dialog === 'upload' && certificateOnlyError(t, certificate) != null) return false;
          save.mutate(dialog);
          return false;
        }}
      >
        <FormField
          id="lc-ca-dns-suffix"
          label={t('settings.localControllerCa.dnsSuffix')}
          help={t('settings.localControllerCa.dnsSuffixHelp')}
          error={submitted && dnsSuffix.trim() === '' ? t('validation.required') : undefined}
          required
        >
          <Input
            id="lc-ca-dns-suffix"
            value={dnsSuffix}
            placeholder="lc.example.com"
            onChange={(e) => {
              setDnsSuffix(e.target.value);
              save.reset();
            }}
          />
        </FormField>
        {dialog === 'upload' && (
          <>
            <FormField
              id="lc-ca-certificate"
              label={t('settings.localControllerCa.certificatePem')}
              error={
                submitted && certificate.trim() === ''
                  ? t('validation.required')
                  : certificateOnlyError(t, certificate)
              }
              required
            >
              <Textarea
                id="lc-ca-certificate"
                rows={6}
                className="font-mono"
                value={certificate}
                onChange={(e) => {
                  setCertificate(e.target.value);
                  save.reset();
                }}
              />
            </FormField>
            <FormField
              id="lc-ca-private-key"
              label={t('settings.localControllerCa.privateKeyPem')}
              help={t('settings.localControllerCa.privateKeyHelp')}
              error={submitted && privateKey.trim() === '' ? t('validation.required') : undefined}
              required
            >
              <Textarea
                id="lc-ca-private-key"
                rows={6}
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
                value={privateKey}
                onChange={(e) => {
                  setPrivateKey(e.target.value);
                  save.reset();
                }}
              />
            </FormField>
          </>
        )}
        {proof.field('lc-ca-proof', t('settings.localControllerCa.proofHint'))}
        {save.isError && <SaveError error={save.error} />}
      </ConfirmDialog>
    </Card>
  );
}
