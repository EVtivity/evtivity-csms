// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { CreateButton } from '@/components/create-button';
import { EntityLink } from '@/components/entity-link';
import { proofBody, useProofStep } from '@/components/depot-systems/use-proof-step';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, contentState } from '@/components/ui/content-state';
import { CopyButton } from '@/components/ui/copy-button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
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
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { certificateOnlyError } from '@/lib/field-checks';
import { formatNumberUpTo } from '@/lib/formatting';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import {
  SERVER_ROOTS_KEY,
  SERVER_ROOTS_URL,
  SERVER_CERTIFICATE_PROBLEMS,
  SERVER_ROOT_PROBLEMS,
  commonNameOf,
  problemIn,
  type RootCharger,
  type ServerCertificateProblem,
  type ServerRoot,
  type ServerRootList,
} from './authority';
import { NEW_BATCH_PATH, useCanChangeCertificates } from './batches';
import { PemField } from './PemField';

export function useServerRoots(enabled = true) {
  return useQuery({
    queryKey: SERVER_ROOTS_KEY,
    queryFn: () => api.get<ServerRootList>(SERVER_ROOTS_URL),
    enabled,
  });
}

/**
 * The roots to bring to the chargers before the server certificate changes, or for a gateway: which
 * charger lacks one, and the batch that installs it.
 */
export function ServerRoots(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const canWrite = useHasCompanyWidePermission('settings.system:write');
  const canInstall = useCanChangeCertificates();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ServerRoot | null>(null);
  const [looking, setLooking] = useState<ServerRoot | null>(null);
  const [certifying, setCertifying] = useState<ServerRoot | null>(null);
  const { data, isLoading, isLoadingError, refetch } = useServerRoots();
  const roots = data?.data ?? [];

  return (
    <TabPanel
      title={t('chargerCertificates.roots.title')}
      description={t('chargerCertificates.roots.description')}
      isLoading={isLoading}
      isError={isLoadingError}
      onRetry={() => {
        void refetch();
      }}
      actions={
        <CreateButton
          access={canWrite}
          label={t('chargerCertificates.roots.add')}
          onClick={() => {
            setAdding(true);
          }}
        />
      }
      bodyClassName="space-y-4"
    >
      {roots
        .filter((root) => root.rootFor === 'server' && !root.inUse)
        .map((root) => (
          <ChangeNotice
            key={root.id}
            root={root}
            canWrite={canWrite}
            onAddCertificate={() => {
              setCertifying(root);
            }}
          />
        ))}
      {roots.length === 0 ? (
        <EmptyState>{t('chargerCertificates.roots.none')}</EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('chargerCertificates.columns.name')}</TableHead>
              <TableHead>{t('chargerCertificates.roots.for')}</TableHead>
              <TableHead>{t('chargerCertificates.columns.validUntil')}</TableHead>
              <TableHead>{t('chargerCertificates.columns.chargers')}</TableHead>
              <TableHead>{t('chargerCertificates.columns.certificate')}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {roots.map((root) => (
              <TableRow key={root.id} data-testid={`server-root-${root.id}`}>
                <TableCell className="font-medium">{commonNameOf(root.subject)}</TableCell>
                <TableCell>
                  <span className="block">
                    {t(
                      root.rootFor === 'server'
                        ? 'chargerCertificates.roots.forServer'
                        : 'chargerCertificates.roots.forGateway',
                    )}
                  </span>
                  {root.rootFor === 'server' && (
                    <Badge className="mt-1" variant={root.inUse ? 'success' : 'outline'}>
                      {t(
                        root.inUse
                          ? 'chargerCertificates.roots.inUse'
                          : 'chargerCertificates.roots.notYet',
                      )}
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {formatDate(root.validTo, timezone)}
                </TableCell>
                <TableCell>
                  <span className="block">
                    {t('chargerCertificates.roots.haveIt', {
                      have: formatNumberUpTo(root.chargers.proven, 0),
                      needed: formatNumberUpTo(
                        root.chargers.proven + root.chargers.checked + openOf(root),
                        0,
                      ),
                    })}
                  </span>
                  {openOf(root) + root.chargers.checked > 0 && (
                    <Button
                      variant="link"
                      size="sm"
                      className="px-0"
                      onClick={() => {
                        setLooking(root);
                      }}
                    >
                      {t('chargerCertificates.roots.showOthers')}
                    </Button>
                  )}
                </TableCell>
                <TableCell>
                  <CopyButton value={root.certificate} text={t('common.copy')} />
                </TableCell>
                <TableCell>
                  <span className="flex flex-wrap justify-end gap-2">
                    {canInstall && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          void navigate(`${NEW_BATCH_PATH}?kind=server_root&root=${root.id}`);
                        }}
                      >
                        {t('chargerCertificates.roots.install')}
                      </Button>
                    )}
                    {canWrite && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setRemoving(root);
                        }}
                      >
                        {t('chargerCertificates.roots.remove')}
                      </Button>
                    )}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {adding && (
        <AddRootDialog
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
      {looking != null && (
        <RootChargersDialog
          root={looking}
          canWrite={canWrite}
          onClose={() => {
            setLooking(null);
          }}
        />
      )}
      {certifying != null && (
        <ServerCertificateDialog
          root={certifying}
          onClose={() => {
            setCertifying(null);
          }}
        />
      )}
      {removing != null && (
        <RemoveRootDialog
          root={removing}
          onClose={() => {
            setRemoving(null);
          }}
        />
      )}
    </TabPanel>
  );
}

/** The chargers that need a root and on which it is not proven. */
const openOf = ({ chargers }: ServerRoot): number => chargers.gone + chargers.notKnown;

/** Whether the server certificate may change to this root now, and what is missing. */
function ChangeNotice({
  root,
  canWrite,
  onAddCertificate,
}: {
  root: ServerRoot;
  canWrite: boolean;
  onAddCertificate: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const name = commonNameOf(root.subject);
  if (root.ready) {
    return (
      <Alert variant="success">
        <CheckCircle2 className="h-4 w-4" />
        <AlertDescription>
          <p>{t('chargerCertificates.roots.ready', { name })}</p>
          {root.chargers.checked > 0 && (
            <p className="mt-1">
              {t('chargerCertificates.roots.checkedByHand', { count: root.chargers.checked })}
            </p>
          )}
        </AlertDescription>
      </Alert>
    );
  }
  const { gone, notKnown } = root.chargers;
  const { serverCertificate } = root;
  const certificateMissing = serverCertificate?.problem !== null;
  return (
    <Alert variant="warning">
      <AlertTriangle className="h-4 w-4" />
      <div className="space-y-2">
        <AlertTitle>{t('chargerCertificates.roots.lackTitle')}</AlertTitle>
        <AlertDescription>
          <ul className="list-disc space-y-1 pl-4">
            {gone > 0 && <li>{t('chargerCertificates.roots.gone', { count: gone, name })}</li>}
            {notKnown > 0 && (
              <li>{t('chargerCertificates.roots.notKnown', { count: notKnown, name })}</li>
            )}
            {serverCertificate == null && (
              <li>{t('chargerCertificates.roots.certificateMissing')}</li>
            )}
            {serverCertificate?.problem != null && (
              <li>{t(`chargerCertificates.roots.serverProblem.${serverCertificate.problem}`)}</li>
            )}
          </ul>
        </AlertDescription>
        {certificateMissing && (
          <CreateButton
            access={canWrite}
            variant="outline"
            size="sm"
            label={t('chargerCertificates.roots.addServerCertificate')}
            onClick={onAddCertificate}
          />
        )}
      </div>
    </Alert>
  );
}

/** The chargers on which a root is not proven, the ones that lost it first. */
function RootChargersDialog({
  root,
  canWrite,
  onClose,
}: {
  root: ServerRoot;
  canWrite: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [checking, setChecking] = useState<RootCharger | null>(null);
  const { data, page, totalPages, setPage, isLoading, isError, refetch } =
    usePaginatedQuery<RootCharger>(
      [...SERVER_ROOTS_KEY, root.id, 'chargers'],
      `${SERVER_ROOTS_URL}/${root.id}/chargers`,
    );
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-[95vw] md:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t('chargerCertificates.roots.othersTitle', { name: commonNameOf(root.subject) })}
          </DialogTitle>
          <DialogDescription>{t('chargerCertificates.roots.othersDescription')}</DialogDescription>
        </DialogHeader>
        {contentState({
          isLoading,
          isError,
          onRetry: () => {
            refetch();
          },
        }) ?? (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('chargerCertificates.roots.charger')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data?.map((charger) => (
                  <TableRow key={charger.stationId}>
                    <TableCell>
                      <EntityLink
                        className="text-link hover:underline"
                        to={`/${charger.type === 'controller' ? 'local-controllers' : 'stations'}/${charger.stationId}`}
                      >
                        {charger.name}
                      </EntityLink>
                      {charger.type !== 'charger' && (
                        <p className="text-muted-foreground text-xs whitespace-normal">
                          {t(`chargerCertificates.roots.type.${charger.type}`)}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={STATE_BADGE[stateOf(charger)]}>
                        {t(`chargerCertificates.roots.state.${stateOf(charger)}`)}
                      </Badge>
                      {!charger.isOnline && (
                        <span className="text-muted-foreground ml-2">
                          {t('chargerCertificates.roots.offline')}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {canWrite && charger.checkable && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setChecking(charger);
                          }}
                        >
                          {t(
                            charger.checked
                              ? 'chargerCertificates.roots.takeCheckBack'
                              : 'chargerCertificates.roots.checkOnSite',
                          )}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          </>
        )}
        {checking != null && (
          <CheckOnSiteDialog
            root={root}
            charger={checking}
            onClose={() => {
              setChecking(null);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const stateOf = ({ state, checked }: RootCharger): 'gone' | 'checked' | 'notKnown' =>
  state === 'gone' ? 'gone' : checked ? 'checked' : 'notKnown';
const STATE_BADGE = { gone: 'destructive', checked: 'success', notKnown: 'outline' } as const;

/** An operator says that a charger that lists no roots holds this one, or takes that back. */
function CheckOnSiteDialog({
  root,
  charger,
  onClose,
}: {
  root: ServerRoot;
  charger: RootCharger;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const proof = useProofStep();
  const checked = !charger.checked;
  const names = { charger: charger.name, name: commonNameOf(root.subject) };
  const save = useMutation({
    mutationFn: () =>
      api.post<ServerRootList>(
        `${SERVER_ROOTS_URL}/${root.id}/chargers/${charger.stationId}/check`,
        { checked, ...proofBody(proof) },
      ),
    onSuccess: async (saved) => {
      queryClient.setQueryData(SERVER_ROOTS_KEY, saved);
      await queryClient.invalidateQueries({ queryKey: [...SERVER_ROOTS_KEY, root.id] });
      onClose();
    },
    onError: (err: unknown) => {
      proof.failed(err);
    },
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t(
        checked
          ? 'chargerCertificates.roots.checkOnSite'
          : 'chargerCertificates.roots.takeCheckBack',
      )}
      description={t(
        !checked
          ? 'chargerCertificates.roots.takeCheckBackDescription'
          : charger.type === 'behind_controller'
            ? 'chargerCertificates.roots.checkControllerDescription'
            : 'chargerCertificates.roots.checkDescription',
        names,
      )}
      confirmLabel={t(
        checked
          ? 'chargerCertificates.roots.checkOnSite'
          : 'chargerCertificates.roots.takeCheckBack',
      )}
      variant="default"
      asForm
      isPending={save.isPending}
      onConfirm={() => {
        if (proof.ready()) save.mutate();
        return false;
      }}
    >
      {proof.field('check-on-site-proof', t('chargerCertificates.roots.proof'))}
      {save.isError && <SaveError error={save.error} />}
    </ConfirmDialog>
  );
}

function serverCertificateError(error: unknown): ServerCertificateProblem | null {
  return problemIn(error, SERVER_CERTIFICATE_PROBLEMS, 'CHARGER_SERVER_CERTIFICATE_INVALID');
}

/** The certificate the server gets with a root, for the check whether chargers would accept it. */
function ServerCertificateDialog({
  root,
  onClose,
}: {
  root: ServerRoot;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const proof = useProofStep();
  const [certificate, setCertificate] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api.post<ServerRootList>(`${SERVER_ROOTS_URL}/${root.id}/server-certificate`, {
        serverCertificate: certificate,
        ...proofBody(proof),
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(SERVER_ROOTS_KEY, saved);
      toast({ title: t('chargerCertificates.roots.serverCertificateAdded'), variant: 'success' });
      onClose();
    },
    onError: (err: unknown) => {
      proof.failed(err);
    },
  });
  const problem = serverCertificateError(save.error);
  const notOnlyCertificates = certificateOnlyError(t, certificate);
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t('chargerCertificates.roots.addServerCertificate')}
      description={t('chargerCertificates.roots.serverCertificateDescription')}
      confirmLabel={t('chargerCertificates.roots.addServerCertificate')}
      variant="default"
      asForm
      isPending={save.isPending}
      onConfirm={() => {
        setSubmitted(true);
        const ready = proof.ready();
        if (certificate.trim() !== '' && notOnlyCertificates == null && ready) save.mutate();
        return false;
      }}
    >
      <PemField
        id="next-server-certificate"
        label={t('chargerCertificates.roots.serverCertificate')}
        help={t('chargerCertificates.roots.serverCertificateHelp')}
        value={certificate}
        error={
          problem != null
            ? t(`chargerCertificates.roots.serverProblem.${problem}`)
            : submitted && certificate.trim() === ''
              ? t('validation.required')
              : notOnlyCertificates
        }
        onChange={(text) => {
          setCertificate(text);
          save.reset();
        }}
      />
      {proof.field('next-server-certificate-proof', t('chargerCertificates.roots.proof'))}
      {save.isError && problem == null && <SaveError error={save.error} />}
    </ConfirmDialog>
  );
}

function AddRootDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const proof = useProofStep();
  const [rootFor, setRootFor] = useState<ServerRoot['rootFor']>('server');
  const [certificate, setCertificate] = useState('');
  const [serverCertificate, setServerCertificate] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const add = useMutation({
    mutationFn: () =>
      api.post<ServerRootList>(SERVER_ROOTS_URL, {
        rootFor,
        certificate,
        ...(rootFor === 'server' && serverCertificate.trim() !== '' ? { serverCertificate } : {}),
        ...proofBody(proof),
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(SERVER_ROOTS_KEY, saved);
      toast({ title: t('chargerCertificates.roots.added'), variant: 'success' });
      onClose();
    },
    onError: (err: unknown) => {
      proof.failed(err);
    },
  });
  const problem = problemIn(add.error, SERVER_ROOT_PROBLEMS, 'CHARGER_SERVER_ROOT_INVALID');
  const serverProblem = serverCertificateError(add.error);
  const notOnlyCertificates = certificateOnlyError(t, certificate);
  const serverNotOnlyCertificates =
    rootFor === 'server' ? certificateOnlyError(t, serverCertificate) : undefined;
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t('chargerCertificates.roots.add')}
      description={t('chargerCertificates.roots.addDescription')}
      confirmLabel={t('chargerCertificates.roots.add')}
      variant="default"
      asForm
      isPending={add.isPending}
      onConfirm={() => {
        setSubmitted(true);
        const ready = proof.ready();
        const clean = notOnlyCertificates == null && serverNotOnlyCertificates == null;
        if (certificate.trim() !== '' && clean && ready) add.mutate();
        return false;
      }}
    >
      <FormField
        id="server-root-for"
        label={t('chargerCertificates.roots.for')}
        help={t(
          rootFor === 'server'
            ? 'chargerCertificates.roots.forServerHelp'
            : 'chargerCertificates.roots.forGatewayHelp',
        )}
      >
        <Select
          id="server-root-for"
          value={rootFor}
          onChange={(e) => {
            setRootFor(e.target.value as ServerRoot['rootFor']);
          }}
        >
          <option value="server">{t('chargerCertificates.roots.forServer')}</option>
          <option value="gateway">{t('chargerCertificates.roots.forGateway')}</option>
        </Select>
      </FormField>
      <PemField
        id="server-root-certificate"
        label={t('chargerCertificates.roots.certificate')}
        help={t('chargerCertificates.roots.certificateHelp')}
        value={certificate}
        error={
          problem != null
            ? t(`chargerCertificates.roots.problem.${problem}`)
            : submitted && certificate.trim() === ''
              ? t('validation.required')
              : notOnlyCertificates
        }
        onChange={(text) => {
          setCertificate(text);
          add.reset();
        }}
      />
      {rootFor === 'server' && (
        <PemField
          id="server-root-server-certificate"
          label={t('chargerCertificates.roots.serverCertificate')}
          help={`${t('chargerCertificates.roots.serverCertificateHelp')} ${t('chargerCertificates.roots.serverCertificateLater')}`}
          required={false}
          value={serverCertificate}
          error={
            serverProblem != null
              ? t(`chargerCertificates.roots.serverProblem.${serverProblem}`)
              : serverNotOnlyCertificates
          }
          onChange={(text) => {
            setServerCertificate(text);
            add.reset();
          }}
        />
      )}
      {proof.field('server-root-proof', t('chargerCertificates.roots.proof'))}
      {add.isError && problem == null && serverProblem == null && <SaveError error={add.error} />}
    </ConfirmDialog>
  );
}

function RemoveRootDialog({
  root,
  onClose,
}: {
  root: ServerRoot;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const proof = useProofStep();
  const remove = useMutation({
    mutationFn: () =>
      api.post<ServerRootList>(`${SERVER_ROOTS_URL}/${root.id}/remove`, proofBody(proof)),
    onSuccess: (saved) => {
      queryClient.setQueryData(SERVER_ROOTS_KEY, saved);
      toast({ title: t('chargerCertificates.roots.removed'), variant: 'success' });
      onClose();
    },
    onError: (err: unknown) => {
      proof.failed(err);
    },
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t('chargerCertificates.roots.removeTitle', { name: commonNameOf(root.subject) })}
      description={t('chargerCertificates.roots.removeDescription')}
      confirmLabel={t('chargerCertificates.roots.remove')}
      asForm
      isPending={remove.isPending}
      onConfirm={() => {
        if (proof.ready()) remove.mutate();
        return false;
      }}
    >
      {proof.field('server-root-remove-proof', t('chargerCertificates.roots.proof'))}
      {remove.isError && <SaveError error={remove.error} />}
    </ConfirmDialog>
  );
}
