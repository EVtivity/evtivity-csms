// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { AlertTriangle, Info } from 'lucide-react';
import { CERTIFICATE_HEALTH } from '@evtivity/lib/certificate-health';
import type { Ocpp201NetworkInterface } from '@evtivity/lib/ocpp-version';
import { CancelButton } from '@/components/cancel-button';
import { commonNameOf } from '@/components/charger-certificates/authority';
import { useServerRoots } from '@/components/charger-certificates/ServerRoots';
import { NetworkInterfaceField } from '@/components/charger-certificates/NetworkInterfaceField';
import {
  BATCHES_KEY,
  batchPath,
  type BatchKind,
  type BatchPreview,
  type BatchTarget,
  type CertificateBatch,
} from '@/components/charger-certificates/batches';
import { useCanPickSites } from '@/components/picker-lookups';
import { SiteCombobox } from '@/components/site-combobox';
import { StartButton } from '@/components/start-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { DetailPage } from '@/components/ui/detail-page';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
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
import { useHasCompanyWidePermission } from '@/lib/auth';
import { formatNumberUpTo } from '@/lib/formatting';

type Scope = 'selection' | 'filter' | 'site' | 'all';
const DEFAULT_GROUP_SIZE = 10;
const KINDS: BatchKind[] = ['install', 'renewal', 'server_root'];

/** The chargers selected on the Certificates page, carried in the history entry. */
function selectionOf(state: unknown): string[] {
  const ids = (state as { stationIds?: unknown } | null)?.stationIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

/** Install or renew certificates on many chargers: which ones, in what groups, and what will happen. */
export function CertificateBatchCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canPickSites = useCanPickSites();
  const [params] = useSearchParams();
  const selected = selectionOf(useLocation().state);
  const search = params.get('search') ?? '';
  const status = CERTIFICATE_HEALTH.find((state) => state === params.get('status'));
  const hasFilter = search !== '' || status != null;

  const [kind, setKind] = useState<BatchKind>(
    KINDS.find((one) => one === params.get('kind')) ?? 'install',
  );
  // Only users of all sites may see the roots, so only they can start such a batch.
  const canPickRoot = useHasCompanyWidePermission('settings.system:read');
  const roots = useServerRoots(canPickRoot).data?.data ?? [];
  const [chosenRoot, setRoot] = useState(params.get('root') ?? '');
  const root =
    kind === 'server_root' ? (roots.find(({ id }) => id === chosenRoot) ?? roots[0]) : undefined;
  const [scope, setScope] = useState<Scope>(
    selected.length > 0
      ? 'selection'
      : hasFilter
        ? 'filter'
        : params.get('siteId') != null
          ? 'site'
          : 'all',
  );
  const [siteId, setSiteId] = useState(params.get('siteId') ?? '');
  const [groupSize, setGroupSize] = useState(String(DEFAULT_GROUP_SIZE));
  const [ocppInterface, setOcppInterface] = useState<Ocpp201NetworkInterface>('Wired0');

  const target: BatchTarget =
    scope === 'selection'
      ? { stationIds: selected }
      : scope === 'all'
        ? {}
        : {
            ...(siteId === '' ? {} : { siteId }),
            ...(scope === 'filter' && search !== '' ? { search } : {}),
            ...(scope === 'filter' && status != null ? { status } : {}),
          };
  const complete = (scope !== 'site' || siteId !== '') && (kind !== 'server_root' || root != null);
  const work = { kind, ...(root == null ? {} : { serverRootId: root.id }) };
  const preview = useQuery({
    queryKey: [...BATCHES_KEY, 'preview', work, target],
    queryFn: () => api.post<BatchPreview>('/v1/certificate-batches/preview', { ...work, target }),
    enabled: complete,
    placeholderData: keepPreviousData,
  });
  const size = Number(groupSize);
  const sizeOk = Number.isInteger(size) && size >= 1 && size <= 100;
  const found = complete ? preview.data : undefined;
  const needsInterface = (found?.needsInterface ?? 0) > 0;

  const start = useCreateMutation({
    mutationFn: () =>
      api.post<CertificateBatch>('/v1/certificate-batches', {
        ...work,
        target,
        groupSize: size,
        startable: found?.startable ?? 0,
        ...(needsInterface ? { ocppInterface } : {}),
      }),
    onSuccess: (batch) => {
      void queryClient.invalidateQueries({ queryKey: BATCHES_KEY });
      toast({ title: t('chargerCertificates.batch.started'), variant: 'success' });
      void navigate(batchPath(batch.id), { replace: true });
    },
    // Another number than the page showed: it asks again, and the user starts with that one.
    onError: () => {
      void preview.refetch();
    },
  });

  const filterText = [
    status == null ? null : t(`chargerCertificates.health.${status}`),
    search === '' ? null : t('chargerCertificates.batch.filterSearch', { text: search }),
  ]
    .filter((part) => part != null)
    .join(', ');

  return (
    <DetailPage
      backTo="/certificates?tab=batches"
      title={t('chargerCertificates.batch.newTitle')}
      subtitle={
        <p className="text-sm text-muted-foreground">
          {t('chargerCertificates.batch.newSubtitle')}
        </p>
      }
    >
      <form
        noValidate
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (sizeOk && (found?.startable ?? 0) > 0) start.mutate();
        }}
      >
        <Card>
          <CardHeader>
            <CardTitle>{t('chargerCertificates.batch.chargers')}</CardTitle>
          </CardHeader>
          <CardContent className="grid items-start gap-4 md:grid-cols-2">
            <FormField id="batch-kind" label={t('chargerCertificates.batch.action')}>
              <Select
                id="batch-kind"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as BatchKind);
                }}
              >
                <option value="install">{t('chargerCertificates.batch.kind.install')}</option>
                <option value="renewal">{t('chargerCertificates.batch.kind.renewal')}</option>
                {canPickRoot && (
                  <option value="server_root">
                    {t('chargerCertificates.batch.kind.server_root')}
                  </option>
                )}
              </Select>
            </FormField>
            {root != null && (
              <FormField id="batch-root" label={t('chargerCertificates.batch.root')}>
                <Select
                  id="batch-root"
                  value={root.id}
                  onChange={(e) => {
                    setRoot(e.target.value);
                  }}
                >
                  {roots.map((one) => (
                    <option key={one.id} value={one.id}>
                      {`${commonNameOf(one.subject)} (${t(
                        one.rootFor === 'server'
                          ? 'chargerCertificates.roots.forServer'
                          : 'chargerCertificates.roots.forGateway',
                      )})`}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            <FormField
              id="batch-scope"
              label={t('chargerCertificates.batch.scopeLabel')}
              help={
                scope === 'filter'
                  ? t('chargerCertificates.batch.filterIs', { filter: filterText })
                  : undefined
              }
            >
              <Select
                id="batch-scope"
                value={scope}
                onChange={(e) => {
                  setScope(e.target.value as Scope);
                }}
              >
                {selected.length > 0 && (
                  <option value="selection">
                    {t('chargerCertificates.batch.scope.selection', { count: selected.length })}
                  </option>
                )}
                {hasFilter && (
                  <option value="filter">{t('chargerCertificates.batch.scope.filter')}</option>
                )}
                {canPickSites && (
                  <option value="site">{t('chargerCertificates.batch.scope.site')}</option>
                )}
                <option value="all">{t('chargerCertificates.batch.scope.all')}</option>
              </Select>
            </FormField>
            {canPickSites && (scope === 'site' || (scope === 'filter' && siteId !== '')) && (
              <FormField id="batch-site" label={t('chargerCertificates.columns.site')} as="custom">
                <SiteCombobox
                  aria-label={t('chargerCertificates.columns.site')}
                  value={siteId}
                  placeholder={t('chargerCertificates.allSites')}
                  onChange={setSiteId}
                />
              </FormField>
            )}
            <FormField
              id="batch-group-size"
              label={t('chargerCertificates.batch.groupSize')}
              help={t('chargerCertificates.batch.groupSizeHelp')}
              error={!sizeOk && t('chargerCertificates.batch.groupSizeError')}
            >
              <Input
                id="batch-group-size"
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                value={groupSize}
                invalid={!sizeOk}
                onChange={(e) => {
                  setGroupSize(e.target.value);
                }}
              />
            </FormField>
            {needsInterface && (
              <NetworkInterfaceField value={ocppInterface} onChange={setOcppInterface} />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('chargerCertificates.batch.preview.title')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            {root != null && (
              <Alert variant={root.rootFor === 'gateway' ? 'warning' : 'info'}>
                {root.rootFor === 'gateway' ? (
                  <AlertTriangle className="h-4 w-4" />
                ) : (
                  <Info className="h-4 w-4" />
                )}
                <AlertDescription>
                  {t(
                    root.rootFor === 'gateway'
                      ? 'chargerCertificates.batch.rootGatewayNote'
                      : 'chargerCertificates.batch.rootServerNote',
                  )}
                </AlertDescription>
              </Alert>
            )}
            {kind === 'server_root' && root == null ? (
              <EmptyState>{t('chargerCertificates.batch.noRoot')}</EmptyState>
            ) : !complete ? (
              <EmptyState>{t('chargerCertificates.batch.preview.chooseSite')}</EmptyState>
            ) : preview.isLoadingError ? (
              <ErrorState
                onRetry={() => {
                  void preview.refetch();
                }}
              />
            ) : found == null ? (
              <LoadingState />
            ) : (
              <Outcome
                preview={found}
                groupSize={sizeOk ? size : DEFAULT_GROUP_SIZE}
                firstAlone={kind === 'server_root'}
              />
            )}
          </CardContent>
        </Card>
        {start.isError && <SaveError error={start.error} />}
        <div className="flex flex-wrap justify-end gap-2 *:grow sm:*:grow-0">
          <CancelButton
            onClick={() => {
              void navigate('/certificates');
            }}
          />
          <StartButton
            access={['certificates:write', 'stations:write', 'settings.stationConfig:write']}
            type="submit"
            label={t('chargerCertificates.batch.start')}
            onClick={() => undefined}
            disabled={!complete || !sizeOk || preview.isFetching || (found?.startable ?? 0) === 0}
            pending={start.isPending}
          />
        </div>
      </form>
    </DetailPage>
  );
}

/** The chargers of the preview: how many start, how, and why the others do not. */
function Outcome({
  preview,
  groupSize,
  firstAlone,
}: {
  preview: BatchPreview;
  groupSize: number;
  firstAlone: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { startable, refused } = preview;
  const parts = [
    'charging',
    'offline',
    'supportUnknown',
    'hasCertificate',
    'noCertificate',
    'hasRoot',
    'running',
  ] as const;
  const refusedCount = refused.reduce((sum, { count }) => sum + count, 0);
  const number = (value: number): string => formatNumberUpTo(value, 0);
  return (
    <>
      <DescriptionList>
        <DescriptionItem
          label={t('chargerCertificates.batch.preview.start', {
            count: firstAlone
              ? Math.ceil((startable - 1) / groupSize) + 1
              : Math.ceil(startable / groupSize),
          })}
          valueClassName="font-medium"
        >
          {number(startable)}
        </DescriptionItem>
        {parts
          .filter((part) => preview[part] > 0)
          .map((part) => (
            <DescriptionItem key={part} label={t(`chargerCertificates.batch.preview.${part}`)}>
              {number(preview[part])}
            </DescriptionItem>
          ))}
        {refusedCount > 0 && (
          <DescriptionItem label={t('chargerCertificates.batch.preview.refused')}>
            {number(refusedCount)}
          </DescriptionItem>
        )}
      </DescriptionList>
      {preview.needsInterface > 0 && (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{t('chargerCertificates.batch.controller201')}</AlertDescription>
        </Alert>
      )}
      {refused.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('chargerCertificates.batch.preview.reasons')}</TableHead>
              <TableHead className="text-right">
                {t('chargerCertificates.batch.chargers')}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {refused.map(({ reason, count }) => (
              <TableRow key={reason}>
                <TableCell className="min-w-64 whitespace-normal">
                  {t(
                    `chargerCertificates.reason.${reason}` as 'chargerCertificates.reason.blocked',
                  )}
                </TableCell>
                <TableCell className="text-right align-top">{number(count)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
