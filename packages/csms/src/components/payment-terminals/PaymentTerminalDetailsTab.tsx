// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { AttachButton } from '@/components/attach-button';
import { DetachButton } from '@/components/detach-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { CopyableId } from '@/components/copyable-id';
import { Input } from '@/components/ui/input';
import { SiteCombobox } from '@/components/site-combobox';
import { TabPanel } from '@/components/ui/tab-panel';
import { useToast } from '@/components/ui/toast';
import { DisableButton } from '@/components/disable-button';
import { EnableButton } from '@/components/enable-button';
import { RemoveButton } from '@/components/remove-button';
import { CancelButton } from '@/components/cancel-button';
import { EditButton } from '@/components/edit-button';
import { SaveButton } from '@/components/save-button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { api, getApiErrorCode } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { getErrorMessage, isStateConflict } from '@/lib/error-message';
import { formatDateTime } from '@/lib/timezone';
import { PairingFields, type PairingValue } from './PairingFields';
import { TerminalOnlineStatus } from './PaymentTerminalsTable';
import { TerminalTestPaymentPanel } from './TerminalTestPaymentPanel';
import { useSavedToast } from '@/components/saved-message';
import {
  PAYMENT_TERMINALS_KEY,
  terminalName,
  terminalPairingLabel,
  terminalProviderName,
  type PaymentTerminal,
} from './payment-terminal-types';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface DetailsTabProps {
  terminal: PaymentTerminal;
  timezone: string;
}

/** The Details tab: the terminal's fields with their Edit dialog, its pairing and a test payment. */
export function PaymentTerminalDetailsTab({
  terminal,
  timezone,
}: DetailsTabProps): React.JSX.Element {
  const canWrite = useHasPermission('paymentTerminals:write');
  const hasStationsWrite = useHasPermission('stations:write');
  const hasPaymentsWrite = useHasPermission('payments:write');
  // Pairing also needs stations:write, a test payment payments:write (as their routes do).
  const canPair = canWrite && hasStationsWrite;
  const canPay = canWrite && hasPaymentsWrite;
  return (
    <>
      <TerminalInfoPanel terminal={terminal} timezone={timezone} />
      <TerminalPairingPanel terminal={terminal} canPair={canPair} />
      {canPay && <TerminalTestPaymentPanel terminal={terminal} />}
    </>
  );
}

function TerminalInfoPanel({ terminal, timezone }: DetailsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('paymentTerminals:write');
  // What the window asks for: it stays the same when somebody else changes the terminal meanwhile.
  const [statusOpen, setStatusOpen] = useState(false);
  const [deactivating, setDeactivating] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const active = terminal.status === 'active';
  const na = t('common.na');

  const setStatus = useMutation({
    mutationFn: () =>
      api.post(`/v1/payment-terminals/${terminal.id}/status`, {
        status: deactivating ? 'inactive' : 'active',
      }),
    onSuccess: () => {
      setStatusOpen(false);
      toast({
        variant: 'success',
        title: deactivating
          ? t('paymentTerminals.detail.deactivateSuccess')
          : t('paymentTerminals.detail.reactivateSuccess'),
      });
      void queryClient.invalidateQueries({ queryKey: PAYMENT_TERMINALS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'payment_terminal'] });
    },
    onError: (err) => {
      if (isStateConflict(err)) setStatusOpen(false);
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`/v1/payment-terminals/${terminal.id}`),
    onSuccess: () => {
      setDeleteOpen(false);
      toast({ variant: 'success', title: t('paymentTerminals.detail.deleteSuccess') });
      void queryClient.invalidateQueries({ queryKey: PAYMENT_TERMINALS_KEY });
      void navigate('/payment-terminals');
    },
  });

  const statusLabel = (deactivate: boolean): string =>
    deactivate ? t('paymentTerminals.detail.deactivate') : t('paymentTerminals.detail.reactivate');

  function askStatus(): void {
    setDeactivating(active);
    setStatusOpen(true);
  }

  return (
    <TabPanel
      title={t('common.details')}
      actions={
        canWrite ? (
          <div className="flex flex-wrap gap-2">
            <EditButton
              access="paymentTerminals:write"
              label={t('common.edit')}
              onClick={() => {
                setEditOpen(true);
              }}
            />
            {active ? (
              <DisableButton access={canWrite} label={statusLabel(active)} onClick={askStatus} />
            ) : (
              <EnableButton access={canWrite} label={statusLabel(active)} onClick={askStatus} />
            )}
            <RemoveButton
              access={canWrite}
              label={t('paymentTerminals.detail.delete')}
              onClick={() => {
                remove.reset();
                setDeleteOpen(true);
              }}
            />
          </div>
        ) : undefined
      }
      bodyClassName="space-y-4"
    >
      {!terminal.hasDisplay && (
        <Alert variant="info" data-testid="terminal-no-display">
          <Info className="h-4 w-4" />
          <AlertDescription>{t('paymentTerminals.detail.noDisplayNote')}</AlertDescription>
        </Alert>
      )}
      <DescriptionList>
        <DescriptionItem label={t('paymentTerminals.fields.label')}>
          <span className="wrap-anywhere">{terminal.label ?? na}</span>
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.status')}>
          <Badge variant={active ? 'success' : 'secondary'}>
            {t(`paymentTerminals.status.${terminal.status}`)}
          </Badge>
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.online')}>
          <TerminalOnlineStatus terminal={terminal} timezone={timezone} />
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.provider')}>
          {terminalProviderName(t, terminal.provider)}
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.providerDeviceId')}>
          {terminal.providerDeviceId == null ? na : <CopyableId id={terminal.providerDeviceId} />}
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.vendor')}>
          {terminal.vendor ?? na}
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.model')}>
          {terminal.model ?? na}
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.serialNumber')}>
          {terminal.serialNumber ?? na}
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.firmwareVersion')}>
          {terminal.firmwareVersion ?? na}
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.site')}>
          {terminal.siteId != null ? (
            <EntityLink to={`/sites/${terminal.siteId}`} className="text-link hover:underline">
              {terminal.siteName ?? t('common.unnamedSite')}
            </EntityLink>
          ) : (
            na
          )}
        </DescriptionItem>
        <DescriptionItem label={t('paymentTerminals.fields.created')}>
          {formatDateTime(terminal.createdAt, timezone)}
        </DescriptionItem>
      </DescriptionList>
      <ConfirmDialog
        open={statusOpen}
        onOpenChange={setStatusOpen}
        variant={deactivating ? 'destructive' : 'default'}
        title={statusLabel(deactivating)}
        description={
          deactivating
            ? t('paymentTerminals.detail.deactivateDescription')
            : t('paymentTerminals.detail.reactivateDescription')
        }
        confirmLabel={statusLabel(deactivating)}
        isPending={setStatus.isPending}
        onConfirm={() => {
          setStatus.mutate();
          return false;
        }}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('paymentTerminals.detail.delete')}
        description={t('paymentTerminals.detail.deleteDescription', {
          name: terminalName(terminal, t),
        })}
        confirmLabel={t('paymentTerminals.detail.delete')}
        isPending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
          return false;
        }}
      >
        {remove.isError && <SaveError error={remove.error} data-testid="terminal-delete-error" />}
      </ConfirmDialog>
      <TerminalEditDialog terminal={terminal} open={editOpen} onOpenChange={setEditOpen} />
    </TabPanel>
  );
}

function TerminalPairingPanel({
  terminal,
  canPair,
}: {
  terminal: PaymentTerminal;
  canPair: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [pairOpen, setPairOpen] = useState(false);
  const [unpairOpen, setUnpairOpen] = useState(false);
  // What the window names when somebody else unpairs the terminal while it is open.
  const [unpairLabel, setUnpairLabel] = useState('');
  const [pairing, setPairing] = useState<PairingValue>({ stationId: '', evseId: '' });
  const [pairSubmitted, setPairSubmitted] = useState(false);
  const pairingLabel = terminalPairingLabel(t, terminal);

  function onPairingChanged(): void {
    void queryClient.invalidateQueries({ queryKey: PAYMENT_TERMINALS_KEY });
    void queryClient.invalidateQueries({ queryKey: ['audit', 'payment_terminal'] });
  }

  const pair = useMutation({
    mutationFn: (value: PairingValue) =>
      api.post(`/v1/payment-terminals/${terminal.id}/pair`, {
        stationId: value.stationId,
        evseId: value.evseId === '' ? null : value.evseId,
      }),
    onSuccess: () => {
      setPairOpen(false);
      toast({ variant: 'success', title: t('paymentTerminals.pairing.pairSuccess') });
      onPairingChanged();
    },
  });

  const unpair = useMutation({
    mutationFn: () => api.post(`/v1/payment-terminals/${terminal.id}/unpair`, {}),
    onSuccess: () => {
      setUnpairOpen(false);
      toast({ variant: 'success', title: t('paymentTerminals.pairing.unpairSuccess') });
      onPairingChanged();
    },
    onError: (err) => {
      if (isStateConflict(err)) setUnpairOpen(false);
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const stationError =
    pairSubmitted && pairing.stationId === '' ? t('validation.selectRequired') : undefined;

  return (
    <TabPanel
      title={t('paymentTerminals.pairing.title')}
      description={t('paymentTerminals.pairing.description')}
      actions={
        canPair ? (
          <div className="flex flex-wrap gap-2">
            <AttachButton
              access={canPair}
              variant={pairingLabel == null ? 'default' : 'outline'}
              label={
                pairingLabel == null
                  ? t('paymentTerminals.pairing.pair')
                  : t('paymentTerminals.pairing.change')
              }
              onClick={() => {
                setPairing({
                  stationId: terminal.stationId ?? '',
                  evseId: terminal.evseId ?? '',
                });
                setPairSubmitted(false);
                pair.reset();
                setPairOpen(true);
              }}
            />
            {pairingLabel != null && (
              <DetachButton
                access={canPair}
                label={t('paymentTerminals.pairing.unpair')}
                onClick={() => {
                  setUnpairLabel(pairingLabel);
                  setUnpairOpen(true);
                }}
              />
            )}
          </div>
        ) : undefined
      }
    >
      {terminal.stationId != null ? (
        <DescriptionList>
          <DescriptionItem label={t('paymentTerminals.pairing.station')}>
            <EntityLink
              to={`/stations/${terminal.stationId}`}
              className="text-link hover:underline"
            >
              {terminal.stationOcppId ?? t('common.unnamedStation')}
            </EntityLink>
          </DescriptionItem>
          <DescriptionItem label={t('paymentTerminals.pairing.connector')}>
            {terminal.evseNumber != null
              ? t('paymentTerminals.connector', { number: terminal.evseNumber })
              : t('paymentTerminals.wholeStation')}
          </DescriptionItem>
        </DescriptionList>
      ) : (
        <p className="text-sm text-muted-foreground">{t('paymentTerminals.pairing.notPaired')}</p>
      )}
      <ConfirmDialog
        open={pairOpen}
        onOpenChange={setPairOpen}
        variant="default"
        asForm
        title={t('paymentTerminals.pairing.dialogTitle')}
        description={t('paymentTerminals.pairing.dialogDescription')}
        confirmLabel={t('paymentTerminals.pairing.pair')}
        isPending={pair.isPending}
        onConfirm={() => {
          setPairSubmitted(true);
          if (pairing.stationId === '') return false;
          pair.mutate(pairing);
          return false;
        }}
      >
        <PairingFields
          idPrefix="terminal-pair"
          value={pairing}
          onChange={(next) => {
            setPairing(next);
            pair.reset();
          }}
          stationError={stationError}
        />
        {pair.isError && <SaveError error={pair.error} />}
      </ConfirmDialog>
      <ConfirmDialog
        open={unpairOpen}
        onOpenChange={setUnpairOpen}
        title={t('paymentTerminals.pairing.unpair')}
        description={t('paymentTerminals.pairing.unpairDescription', {
          station: pairingLabel ?? unpairLabel,
        })}
        confirmLabel={t('paymentTerminals.pairing.unpair')}
        isPending={unpair.isPending}
        onConfirm={() => {
          unpair.mutate();
          return false;
        }}
      />
    </TabPanel>
  );
}

/** Label, vendor, model and serial number; the site of an unpaired terminal for all-site users. */
function TerminalEditDialog({
  terminal,
  open,
  onOpenChange,
}: {
  terminal: PaymentTerminal;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('paymentTerminals.detail.editTitle')}</DialogTitle>
        </DialogHeader>
        <TerminalEditFields
          terminal={terminal}
          onClose={() => {
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function TerminalEditFields({
  terminal,
  onClose,
}: {
  terminal: PaymentTerminal;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const savedToast = useSavedToast();
  const allSites = useHasAllSiteAccess();
  const canMoveSite = allSites && terminal.stationId == null;
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const loaded = {
    label: terminal.label ?? '',
    vendor: terminal.vendor ?? '',
    model: terminal.model ?? '',
    serialNumber: terminal.serialNumber ?? '',
    siteId: terminal.siteId ?? '',
  };
  const [form, setForm, , base] = useLoadedValues(loaded, undefined, { recordId: terminal.id });
  const dirty = (Object.keys(loaded) as (keyof typeof loaded)[]).some(
    (key) => form[key].trim() !== loaded[key],
  );

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.patch<PaymentTerminal>(`/v1/payment-terminals/${terminal.id}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: PAYMENT_TERMINALS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'payment_terminal'] });
      onClose();
    },
    onError: (err) => {
      // The chosen site is gone: the picker reads it again and holds back the next Save.
      if (getApiErrorCode(err) !== 'SITE_NOT_FOUND') return;
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
      void queryClient.invalidateQueries({ queryKey: ['sites-lookup'] });
    },
  });

  const errors: Partial<Record<keyof typeof loaded, string>> = {};
  if (form.label.trim().length > 100) errors.label = t('validation.maxLength', { max: 100 });
  for (const key of ['vendor', 'model', 'serialNumber'] as const) {
    if (form[key].trim().length > 255) errors[key] = t('validation.maxLength', { max: 255 });
  }
  const shown = hasSubmitted ? errors : {};

  function update(patch: Partial<typeof form>): void {
    setForm((current) => ({ ...current, ...patch }));
    save.reset();
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0 || !dirty) return;
    const value = (text: string): string | null => (text.trim() === '' ? null : text.trim());
    const toBody = (values: typeof form) => ({
      label: value(values.label),
      vendor: value(values.vendor),
      model: value(values.model),
      serialNumber: value(values.serialNumber),
      ...(canMoveSite ? { siteId: value(values.siteId) } : {}),
    });
    save.mutate(changedFields(toBody(form), toBody(base)));
  }

  const textField = (
    key: 'label' | 'vendor' | 'model' | 'serialNumber',
    labelKey:
      | 'paymentTerminals.fields.label'
      | 'paymentTerminals.fields.vendor'
      | 'paymentTerminals.fields.model'
      | 'paymentTerminals.fields.serialNumber',
  ): React.JSX.Element => (
    <FormField
      id={`terminal-edit-${key}`}
      label={t(labelKey)}
      error={shown[key] != null ? shown[key] : undefined}
    >
      <Input
        id={`terminal-edit-${key}`}
        value={form[key]}
        onChange={(e) => {
          update({ [key]: e.target.value });
        }}
      />
    </FormField>
  );

  return (
    <DialogForm onSubmit={handleSubmit}>
      <DialogBody className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 items-start">
          {textField('label', 'paymentTerminals.fields.label')}
          {textField('vendor', 'paymentTerminals.fields.vendor')}
          {textField('model', 'paymentTerminals.fields.model')}
          {textField('serialNumber', 'paymentTerminals.fields.serialNumber')}
          {canMoveSite && (
            <FormField
              id="terminal-edit-site"
              label={t('paymentTerminals.fields.site')}
              help={t('paymentTerminals.new.siteHint')}
            >
              <SiteCombobox
                id="terminal-edit-site"
                value={form.siteId}
                valueLabel={
                  form.siteId !== '' && form.siteId === terminal.siteId
                    ? terminal.siteName
                    : undefined
                }
                placeholder={t('paymentTerminals.new.noSite')}
                onChange={(id) => {
                  update({ siteId: id });
                }}
              />
            </FormField>
          )}
        </div>
        {save.isError && <SaveError error={save.error} />}
      </DialogBody>
      <DialogFooter>
        <CancelButton onClick={onClose} />
        <SaveButton
          access="paymentTerminals:write"
          isPending={save.isPending}
          disabled={save.isPending || !dirty}
        />
      </DialogFooter>
    </DialogForm>
  );
}
