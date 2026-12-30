// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { useToast } from '@/components/ui/toast';
import { CopyableId } from '@/components/copyable-id';
import { DisableButton } from '@/components/disable-button';
import { EditButton } from '@/components/edit-button';
import { EnableButton } from '@/components/enable-button';
import { RemoveButton } from '@/components/remove-button';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { providerName, simKey } from '@/components/sim/sim-connectivity';
import { api } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { formatDateTime } from '@/lib/timezone';
import { SimEditDialog } from './SimEditDialog';
import type { SimDetailData } from './sim-detail';
import { useSimChangeError } from './use-sim-change-error';

/**
 * The SIM's own record: ICCID, IMSI, label, notes, CSMS status, provider and
 * provider SIM ID, with the header actions Deactivate (or Reactivate), Edit
 * (the label, notes and IMSI dialog) and Delete. The provider data lives on
 * the Provider Data tab.
 */
export function SimDetailsTab({
  sim,
  timezone,
}: {
  sim: SimDetailData;
  timezone: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Edit needs sims:write; Deactivate, Reactivate and Delete reach SIMs of every
  // site, so they also need all-site access.
  const canWrite = useHasPermission('sims:write');
  const allSites = useHasAllSiteAccess();
  const canManage = canWrite && allSites;
  const [statusOpen, setStatusOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const active = sim.status === 'active';
  const na = t('common.na');
  const onChangeError = useSimChangeError();

  const setStatus = useMutation({
    mutationFn: () => api.post(`/v1/sims/${sim.id}/${active ? 'deactivate' : 'reactivate'}`, {}),
    onSuccess: () => {
      setStatusOpen(false);
      toast({
        variant: 'success',
        title: active ? t('sims.detail.deactivateSuccess') : t('sims.detail.reactivateSuccess'),
      });
      // The SIM, its attachments and the list (the status and the attachment change).
      void queryClient.invalidateQueries({ queryKey: ['sims'] });
      // The station Connectivity tab shows the SIM's attachment too.
      void queryClient.invalidateQueries({ queryKey: ['station-sim'] });
    },
    onError: (err) => {
      onChangeError(err, () => {
        setStatusOpen(false);
      });
    },
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`/v1/sims/${sim.id}`),
    onSuccess: () => {
      setDeleteOpen(false);
      toast({ variant: 'success', title: t('sims.detail.deleteSuccess') });
      queryClient.removeQueries({ queryKey: simKey(sim.id) });
      void queryClient.invalidateQueries({ queryKey: ['sims'] });
      // The station Connectivity tab shows the SIM's attachment too.
      void queryClient.invalidateQueries({ queryKey: ['station-sim'] });
      void navigate('/sims');
    },
    onError: (err) => {
      onChangeError(err, () => {
        setDeleteOpen(false);
      });
    },
  });

  const statusLabel = active ? t('sims.detail.deactivate') : t('sims.detail.reactivate');
  const statusAction = active
    ? t('sims.detail.actions.deactivate')
    : t('sims.detail.actions.reactivate');
  const openStatus = (): void => {
    setStatusOpen(true);
  };
  const deleteButton = (
    <RemoveButton
      access={canManage}
      label={t('common.delete')}
      disabled={sim.attachment != null}
      onClick={() => {
        setDeleteOpen(true);
      }}
    />
  );

  return (
    <TabPanel
      title={t('common.details')}
      actions={
        canWrite ? (
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {canManage &&
              (active ? (
                <DisableButton access={canManage} label={statusAction} onClick={openStatus} />
              ) : (
                <EnableButton access={canManage} label={statusAction} onClick={openStatus} />
              ))}
            <EditButton
              access="sims:write"
              label={t('common.edit')}
              onClick={() => {
                setEditOpen(true);
              }}
            />
            {canManage &&
              (sim.attachment != null ? (
                <DisabledWithReason
                  reason={t('sims.detail.deleteAttachedReason')}
                  testId="sim-delete-disabled"
                >
                  {deleteButton}
                </DisabledWithReason>
              ) : (
                deleteButton
              ))}
          </div>
        ) : undefined
      }
    >
      <DescriptionList>
        <DescriptionItem label={t('sims.detail.iccid')}>
          <CopyableId id={sim.iccid} />
        </DescriptionItem>
        <DescriptionItem label={t('sims.detail.imsi')}>
          {sim.imsi == null ? na : <CopyableId id={sim.imsi} />}
        </DescriptionItem>
        <DescriptionItem label={t('sims.detail.label')}>
          <span className="wrap-anywhere">{sim.label ?? na}</span>
        </DescriptionItem>
        <DescriptionItem label={t('sims.detail.notes')}>
          <span className="whitespace-pre-wrap wrap-anywhere">{sim.notes ?? na}</span>
        </DescriptionItem>
        <DescriptionItem label={t('sims.detail.csmsStatus')}>
          <span className="flex flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <Badge variant={active ? 'success' : 'secondary'}>
                {t(`sims.csmsStatus.${sim.status}`)}
              </Badge>
              {!active && sim.deactivatedAt != null && (
                <span className="text-xs text-muted-foreground">
                  {sim.deactivatedByUser?.name != null
                    ? t('sims.detail.deactivatedBy', {
                        time: formatDateTime(sim.deactivatedAt, timezone),
                        name: sim.deactivatedByUser.name,
                      })
                    : t('sims.detail.deactivatedAt', {
                        time: formatDateTime(sim.deactivatedAt, timezone),
                      })}
                </span>
              )}
            </span>
            <span className="text-xs text-muted-foreground">
              {canManage && `${t('sims.detail.csmsStatusSetHere')} `}
              {t('sims.detail.csmsStatusHint')}
            </span>
          </span>
        </DescriptionItem>
        <DescriptionItem label={t('sims.detail.provider')}>
          {sim.provider == null ? na : providerName(sim.provider)}
        </DescriptionItem>
        <DescriptionItem label={t('sims.detail.providerRef')}>
          {sim.providerRef == null ? na : <CopyableId id={sim.providerRef} />}
        </DescriptionItem>
        <DescriptionItem label={t('sims.detail.created')}>
          {formatDateTime(sim.createdAt, timezone)}
        </DescriptionItem>
      </DescriptionList>
      <ConfirmDialog
        open={statusOpen}
        onOpenChange={setStatusOpen}
        variant={active ? 'destructive' : 'default'}
        title={statusLabel}
        description={
          active ? t('sims.detail.deactivateDescription') : t('sims.detail.reactivateDescription')
        }
        confirmLabel={statusLabel}
        isPending={setStatus.isPending}
        onConfirm={() => {
          setStatus.mutate();
          return false;
        }}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('sims.detail.delete')}
        description={t('sims.detail.deleteDescription', { iccid: sim.iccid })}
        confirmLabel={t('sims.detail.delete')}
        isPending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
          return false;
        }}
      />
      {canWrite && <SimEditDialog sim={sim} open={editOpen} onOpenChange={setEditOpen} />}
    </TabPanel>
  );
}
