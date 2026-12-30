// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { useSavedToast } from '@/components/saved-message';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import type { SimDetailData } from './sim-detail';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useSimChangeError } from './use-sim-change-error';
import { isStaleSimError } from '@/components/sim/sim-connectivity';

const LABEL_MAX = 100;
const NOTES_MAX = 2000;

interface SimEditDialogProps {
  sim: SimDetailData;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The Edit dialog of a SIM: label, notes and IMSI (`PATCH /v1/sims/:id`); the
 * ICCID never changes. The fields load from the SIM each time it opens.
 */
export function SimEditDialog({ sim, open, onOpenChange }: SimEditDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('sims.detail.editTitle')}</DialogTitle>
        </DialogHeader>
        <SimEditFields
          sim={sim}
          onClose={() => {
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function SimEditFields({
  sim,
  onClose,
}: {
  sim: SimDetailData;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const savedToast = useSavedToast();
  const onChangeError = useSimChangeError();
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const loaded = { label: sim.label ?? '', notes: sim.notes ?? '', imsi: sim.imsi ?? '' };
  const [form, setForm, , base] = useLoadedValues(loaded, undefined, { recordId: sim.id });
  // The save trims every value, so a value that differs only by spaces is unchanged.
  const dirty =
    form.label.trim() !== loaded.label ||
    form.notes.trim() !== loaded.notes ||
    form.imsi.trim() !== loaded.imsi;

  const save = useMutation({
    mutationFn: (body: { label?: string | null; notes?: string | null; imsi?: string | null }) =>
      api.patch(`/v1/sims/${sim.id}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['sims'] });
      onClose();
    },
    onError: (err) => {
      // The SIM was deleted or left the sites of this person meanwhile.
      if (isStaleSimError(err)) onChangeError(err, onClose);
    },
  });

  const errors: Partial<Record<keyof typeof form, string>> = {};
  if (form.label.trim().length > LABEL_MAX) {
    errors.label = t('validation.maxLength', { max: LABEL_MAX });
  }
  if (form.notes.trim().length > NOTES_MAX) {
    errors.notes = t('validation.maxLength', { max: NOTES_MAX });
  }
  if (form.imsi.trim() !== '' && !/^\d{1,15}$/.test(form.imsi.trim())) {
    errors.imsi = t('sims.detail.imsiInvalid');
  }

  function update(patch: Partial<typeof form>): void {
    setForm((current) => ({ ...current, ...patch }));
    save.reset();
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    const orNull = (value: string): string | null => (value.trim() === '' ? null : value.trim());
    const toBody = (values: typeof form) => ({
      label: orNull(values.label),
      notes: orNull(values.notes),
      imsi: orNull(values.imsi),
    });
    save.mutate(changedFields(toBody(form), toBody(base)));
  }

  const fieldMessage = (field: keyof typeof form): string | undefined =>
    hasSubmitted ? errors[field] : undefined;

  return (
    <DialogForm onSubmit={handleSubmit} noValidate>
      <DialogBody className="space-y-4">
        <FormField
          id="sim-label"
          label={t('sims.detail.label')}
          error={fieldMessage('label')}
          help={
            fieldMessage('label') == null
              ? t('sims.detail.labelHint', { max: LABEL_MAX })
              : undefined
          }
        >
          <Input
            id="sim-label"
            value={form.label}
            onChange={(e) => {
              update({ label: e.target.value });
            }}
          />
        </FormField>
        <FormField
          id="sim-imsi"
          label={t('sims.detail.imsi')}
          error={fieldMessage('imsi')}
          help={fieldMessage('imsi') == null ? t('sims.detail.imsiHint') : undefined}
        >
          <Input
            id="sim-imsi"
            inputMode="numeric"
            value={form.imsi}
            onChange={(e) => {
              update({ imsi: e.target.value });
            }}
          />
        </FormField>
        <FormField
          id="sim-notes"
          label={t('sims.detail.notes')}
          error={fieldMessage('notes')}
          help={
            fieldMessage('notes') == null
              ? t('sims.detail.notesHint', { max: NOTES_MAX })
              : undefined
          }
        >
          <Textarea
            id="sim-notes"
            value={form.notes}
            onChange={(e) => {
              update({ notes: e.target.value });
            }}
          />
        </FormField>
        {save.isError && (
          <SaveError>{getErrorMessage(save.error, t, 'sims.detail.saveFailed')}</SaveError>
        )}
      </DialogBody>
      <DialogFooter>
        <CancelButton onClick={onClose} />
        <SaveButton
          access="sims:write"
          isPending={save.isPending}
          disabled={save.isPending || !dirty}
        />
      </DialogFooter>
    </DialogForm>
  );
}
