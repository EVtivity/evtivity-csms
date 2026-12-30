// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CancelButton } from '@/components/cancel-button';
import { StationCombobox, type StationSelection } from '@/components/station-combobox';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { isStaleSimError, simErrorMessage } from '@/components/sim/sim-connectivity';
import { api, getApiErrorCode } from '@/lib/api';
import type { SimAttachmentItem } from './sim-detail';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useSimChangeError } from './use-sim-change-error';

/** A refusal that is about the chosen station, not about the SIM of the page. */
function isStationRefusal(err: unknown): boolean {
  const code = getApiErrorCode(err);
  return code === 'STATION_HAS_SIM' || code === 'STATION_NOT_FOUND';
}

interface AttachSimDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  simId: string;
}

/**
 * Attach to Station: pick a station and attach the SIM, confirmed at once
 * (`POST /v1/sims/:id/attachments`). A station that has a SIM and a SIM
 * attached elsewhere are refused; the dialog shows why.
 */
export function AttachSimDialog(props: AttachSimDialogProps): React.JSX.Element {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open && <AttachSimForm {...props} />}
    </Dialog>
  );
}

function AttachSimForm({ onOpenChange, simId }: AttachSimDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [station, setStation] = useState<StationSelection | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const onChangeError = useSimChangeError();

  const attach = useMutation({
    mutationFn: (stationId: string) =>
      api.post<SimAttachmentItem>(`/v1/sims/${simId}/attachments`, { stationId }),
    onSuccess: (attachment) => {
      toast({
        variant: 'success',
        title: t('sims.detail.attachments.attachSuccess', {
          station: attachment.stationOcppId ?? station?.stationId ?? '',
        }),
      });
      void queryClient.invalidateQueries({ queryKey: ['sims'] });
      // The station Connectivity tab shows the SIM's attachment too.
      void queryClient.invalidateQueries({ queryKey: ['station-sim'] });
      onOpenChange(false);
    },
    onError: (err) => {
      // The station was taken or deleted meanwhile: the window stays for another station.
      if (isStationRefusal(err)) {
        void queryClient.invalidateQueries({ queryKey: ['stations'] });
        return;
      }
      if (isStaleSimError(err)) {
        onChangeError(err, () => {
          onOpenChange(false);
        });
      }
    },
  });

  const stationError = station == null ? t('validation.selectRequired') : null;

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (station == null) return;
    attach.mutate(station.id);
  }

  return (
    <DialogContent className="max-w-[95vw] md:max-w-lg">
      <form onSubmit={handleSubmit} noValidate className="min-w-0 space-y-4">
        <DialogHeader>
          <DialogTitle>{t('sims.detail.attachments.attachTitle')}</DialogTitle>
          <DialogDescription>{t('sims.detail.attachments.attachDescription')}</DialogDescription>
        </DialogHeader>
        <FormField
          id="sim-attach-station"
          label={t('sims.detail.attachments.station')}
          error={hasSubmitted && stationError != null ? stationError : undefined}
        >
          <StationCombobox
            id="sim-attach-station"
            invalid={hasSubmitted && stationError != null}
            value={station}
            onSelect={(next) => {
              setStation(next);
              attach.reset();
            }}
          />
        </FormField>
        {attach.isError && <SaveError>{simErrorMessage(attach.error, t)}</SaveError>}
        <DialogFooter>
          <CancelButton
            onClick={() => {
              onOpenChange(false);
            }}
          />
          <Button type="submit" className="relative" disabled={attach.isPending}>
            <ButtonPendingLabel pending={attach.isPending}>
              {t('sims.detail.attachments.attach')}
            </ButtonPendingLabel>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
