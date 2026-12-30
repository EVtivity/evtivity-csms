// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { MAX_TRUSTED_AUTHORITIES } from '@evtivity/lib/charger-authority-limit';
import { proofBody, useProofStep } from '@/components/depot-systems/use-proof-step';
import { LocalControllerRootCaSettings } from '@/components/settings/LocalControllerRootCaSettings';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardSection } from '@/components/ui/card-section';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { CopyButton } from '@/components/ui/copy-button';
import { SaveError } from '@/components/ui/field-error';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TabPanel } from '@/components/ui/tab-panel';
import { useToast } from '@/components/ui/toast';
import { ApiError, api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { formatNumberUpTo } from '@/lib/formatting';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import { AuthorityForm } from './AuthorityForm';
import { ServerRoots } from './ServerRoots';
import { ReadinessPanel, useChargerCertificateReadiness } from './ReadinessChecks';
import {
  AUTHORITIES_KEY,
  AUTHORITY_URL,
  RENEW_AUTOMATICALLY,
  commonNameOf,
  type ChargerAuthority,
} from './authority';

/**
 * Settings > Security > Charger Certificates: the checks, and the authority that signs the
 * certificates chargers sign in with, created or imported, replaced and no longer trusted.
 */
export function ChargerCertificateSettings({
  settings,
}: {
  settings: Record<string, unknown> | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  const canWrite = useHasCompanyWidePermission('settings.system:write');
  const [form, setForm] = useState<'all' | 'rsa' | null>(null);
  const checks = useChargerCertificateReadiness();
  const readiness = checks.data;
  const { data, isLoading, isLoadingError, refetch } = useQuery({
    queryKey: AUTHORITIES_KEY,
    queryFn: () => api.get<{ data: ChargerAuthority[] }>(AUTHORITY_URL),
  });

  if (isLoading) return <LoadingState />;
  if (isLoadingError || data == null) {
    return (
      <ErrorState
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }
  const trusted = data.data.filter((ca) => ca.status !== 'removed');
  const signing = trusted.find((ca) => ca.status === 'signing' && !ca.rsaOnly);
  const exists = signing != null;
  const companyName = settings?.['company.name'];
  const organization = typeof companyName === 'string' ? companyName : '';
  const notDirect = readiness?.checks.some((c) => c.reason === 'encryption_ends_before') === true;
  const rootUnknown = readiness?.checks.some((c) => c.reason === 'root_unknown') === true;
  const allGood = readiness?.checks.every((c) => c.state === 'ok') === true;

  return (
    <div className="space-y-6">
      {notDirect && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <div>
            <AlertTitle>{t('chargerCertificates.setup.notDirectTitle')}</AlertTitle>
            <AlertDescription>{t('chargerCertificates.setup.notDirect')}</AlertDescription>
          </div>
        </Alert>
      )}
      {/* Beside an authority only what is wrong or not known, so nothing flashes while it loads. */}
      {(!exists || (!allGood && !checks.isLoading)) && (
        <Card>
          <CardHeader>
            <CardTitle>{t('chargerCertificates.setup.title')}</CardTitle>
            <CardDescription>{t('chargerCertificates.setup.description')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <ReadinessPanel query={checks} />
            {!exists && canWrite && <AuthorityForm defaultOrganization={organization} />}
          </CardContent>
        </Card>
      )}
      {rootUnknown && <LocalControllerRootCaSettings />}
      {exists && (
        <AuthorityCard
          authorities={trusted}
          canWrite={canWrite}
          formOpen={form != null}
          onOpenForm={setForm}
          renewAutomatically={settings?.[RENEW_AUTOMATICALLY] !== false}
        >
          {form != null && (
            <CardSection>
              <AuthorityForm
                key={form}
                rsaOnly={form === 'rsa'}
                defaultOrganization={signing.organizationName}
                onDone={() => {
                  setForm(null);
                }}
                onCancel={() => {
                  setForm(null);
                }}
              />
            </CardSection>
          )}
        </AuthorityCard>
      )}
      {exists && <ServerRoots />}
    </div>
  );
}

function AuthorityCard({
  authorities,
  canWrite,
  formOpen,
  onOpenForm,
  renewAutomatically,
  children,
}: {
  authorities: ChargerAuthority[];
  canWrite: boolean;
  formOpen: boolean;
  onOpenForm: (form: 'all' | 'rsa') => void;
  renewAutomatically: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const [endingId, setEndingId] = useState<string | null>(null);
  // From the list, so new numbers reach the open dialog.
  const ending = authorities.find(({ id }) => id === endingId);
  const toggle = useMutation({
    meta: { errorToast: true },
    mutationFn: (value: boolean) => api.put(`/v1/settings/${RENEW_AUTOMATICALLY}`, { value }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['settings'] }),
  });
  const rsa = authorities.find((ca) => ca.status === 'signing' && ca.rsaOnly);
  // Next to an RSA authority for all chargers a second one would do nothing more.
  const offersRsa =
    rsa != null || authorities.some((ca) => ca.status === 'signing' && ca.keyType !== 'rsa');
  // What the limit counts: an ended one is in no list of a Local Controller.
  const trusted = authorities.filter((ca) => new Date(ca.validTo) > new Date()).length;
  const replaced = authorities.filter((ca) => ca.status === 'trusted' && ca.stations > 0);

  return (
    <TabPanel
      title={t('chargerCertificates.authority')}
      description={t('chargerCertificates.authorityDescription')}
      actions={
        canWrite && !formOpen ? (
          <>
            {offersRsa && (
              <Button
                variant="outline"
                onClick={() => {
                  onOpenForm('rsa');
                }}
              >
                {t(rsa == null ? 'chargerCertificates.addRsa' : 'chargerCertificates.replaceRsa')}
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                onOpenForm('all');
              }}
            >
              {t('chargerCertificates.replace')}
            </Button>
          </>
        ) : undefined
      }
      bodyClassName="space-y-4"
    >
      {trusted >= MAX_TRUSTED_AUTHORITIES && (
        <Alert variant={trusted > MAX_TRUSTED_AUTHORITIES ? 'warning' : 'info'}>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            {t(
              trusted > MAX_TRUSTED_AUTHORITIES
                ? 'chargerCertificates.limitPassed'
                : 'chargerCertificates.limitReached',
              { trusted, limit: MAX_TRUSTED_AUTHORITIES },
            )}
          </AlertDescription>
        </Alert>
      )}
      {children}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('chargerCertificates.columns.name')}</TableHead>
            <TableHead>{t('common.status')}</TableHead>
            <TableHead>{t('chargerCertificates.columns.validUntil')}</TableHead>
            <TableHead>{t('chargerCertificates.columns.chargers')}</TableHead>
            <TableHead>{t('chargerCertificates.columns.certificate')}</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {authorities.map((ca) => (
            <TableRow key={ca.id} data-testid={`authority-${ca.id}`}>
              <TableCell>
                <span className="block font-medium">{commonNameOf(ca.subject)}</span>
                <span className="text-xs text-muted-foreground">
                  {ca.organizationName}
                  {', '}
                  {t(`chargerCertificates.source.${ca.source}`)}
                </span>
              </TableCell>
              <TableCell>
                <span className="flex flex-wrap gap-1">
                  <Badge variant={ca.status === 'signing' ? 'success' : 'info'}>
                    {t(
                      ca.status !== 'signing'
                        ? 'chargerCertificates.trusted'
                        : ca.signsByHand
                          ? 'chargerCertificates.signsByHand'
                          : 'chargerCertificates.signing',
                    )}
                  </Badge>
                  {ca.rsaOnly && (
                    <Badge variant="outline">{t('chargerCertificates.rsaOnly')}</Badge>
                  )}
                </span>
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {formatDate(ca.validTo, timezone)}
              </TableCell>
              <TableCell>{formatNumberUpTo(ca.stations, 0)}</TableCell>
              <TableCell>
                <CopyButton value={ca.certificate} text={t('common.copy')} />
              </TableCell>
              <TableCell className="text-right">
                {canWrite && (ca.status === 'trusted' || ca.rsaOnly) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEndingId(ca.id);
                    }}
                  >
                    {t('chargerCertificates.stopTrusting')}
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {replaced.map((ca) => (
        <p key={ca.id} className="text-sm text-muted-foreground">
          {t('chargerCertificates.stillUsed', {
            count: ca.stations,
            name: commonNameOf(ca.subject),
            date:
              ca.lastCertificateEnds == null ? '' : formatDate(ca.lastCertificateEnds, timezone),
          })}
        </p>
      ))}
      <SettingToggleRow
        label={t('chargerCertificates.renewAutomatically')}
        description={t('chargerCertificates.renewAutomaticallyHelp')}
        offDescription={t('chargerCertificates.renewAutomaticallyOff')}
        checked={renewAutomatically}
        disabled={!canWrite || toggle.isPending}
        onCheckedChange={
          canWrite
            ? (value) => {
                toggle.mutate(value);
              }
            : undefined
        }
      />
      <p className="text-xs text-muted-foreground">{t('chargerCertificates.backup')}</p>
      {ending != null && (
        <StopTrustingDialog
          authority={ending}
          onClose={() => {
            setEndingId(null);
          }}
        />
      )}
    </TabPanel>
  );
}

/** Says which chargers cannot sign in any more, before the trust ends for good. */
function StopTrustingDialog({
  authority,
  onClose,
}: {
  authority: ChargerAuthority;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const proof = useProofStep();
  const { onlyWayIn, mayStillSwitch } = authority;
  const stop = useMutation({
    // With the numbers of this dialog: with others the CSMS changes nothing.
    mutationFn: () =>
      api.post<{ data: ChargerAuthority[] }>(`${AUTHORITY_URL}/${authority.id}/stop-trusting`, {
        ...proofBody(proof),
        onlyWayIn,
        mayStillSwitch,
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(AUTHORITIES_KEY, saved);
      toast({ title: t('chargerCertificates.stopped'), variant: 'success' });
      onClose();
    },
    onError: (err: unknown) => {
      proof.failed(err);
      if (err instanceof ApiError && err.status === 409) {
        void queryClient.invalidateQueries({ queryKey: AUTHORITIES_KEY });
      }
    },
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t('chargerCertificates.stopTitle', { name: commonNameOf(authority.subject) })}
      description={t('chargerCertificates.stopDescription')}
      confirmLabel={t('chargerCertificates.stopTrusting')}
      asForm
      isPending={stop.isPending}
      onConfirm={() => {
        if (proof.ready()) stop.mutate();
        return false;
      }}
    >
      {onlyWayIn > 0 && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t('chargerCertificates.stopLocksOut', { count: onlyWayIn })}
          </AlertDescription>
        </Alert>
      )}
      {mayStillSwitch > 0 && (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            {t('chargerCertificates.stopMayStillSwitch', { count: mayStillSwitch })}
          </AlertDescription>
        </Alert>
      )}
      {proof.field('charger-ca-stop-proof', t('chargerCertificates.form.proof'))}
      {stop.isError && <SaveError error={stop.error} />}
    </ConfirmDialog>
  );
}
