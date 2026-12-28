// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect } from 'react';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogForm,
} from '@/components/ui/dialog';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { SaveButton } from '@/components/save-button';
import { useSavedToast } from '@/components/saved-message';
import { requiredError } from '@/lib/field-checks';
import { api } from '@/lib/api';
import { useFormErrors } from '@/hooks/use-form-errors';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface UnmanagedLoadFormProps {
  siteId: string;
  panelId?: string;
  circuitId?: string;
  /** The load to edit; without one the form creates a load. */
  load?: { id: string; name: string; estimatedDrawKw: number };
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export function UnmanagedLoadForm({
  siteId,
  panelId,
  circuitId,
  load,
  open,
  onClose,
  onSaved,
}: UnmanagedLoadFormProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();

  // The tab reads its records again every 5 seconds: an edited field stays.
  const [form, setForm, , base] = useLoadedValues(
    { name: load?.name ?? '', estimatedDrawKw: String(load?.estimatedDrawKw ?? 0) },
    undefined,
    { recordId: open ? (load?.id ?? 'new') : 'closed' },
  );
  const { name, estimatedDrawKw } = form;
  const setName = fieldSetter(setForm)('name');
  const setEstimatedDrawKw = fieldSetter(setForm)('estimatedDrawKw');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  useEffect(() => {
    if (!open) return;
    setHasSubmitted(false);
    mutation.reset();
  }, [open, load?.id]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (load != null) {
        return api.patch(
          `/v1/sites/${siteId}/unmanaged-loads/${load.id}`,
          changedFields(
            { name, estimatedDrawKw: Number(estimatedDrawKw) },
            { name: base.name, estimatedDrawKw: Number(base.estimatedDrawKw) },
          ),
        );
      }
      const body: Record<string, unknown> = {
        name,
        estimatedDrawKw: Number(estimatedDrawKw),
      };
      if (panelId != null) body['panelId'] = panelId;
      if (circuitId != null) body['circuitId'] = circuitId;
      return api.post(`/v1/sites/${siteId}/unmanaged-loads`, body);
    },
    onSuccess: () => {
      savedToast();
      onSaved();
      onClose();
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    const nameError = requiredError(t, name);
    if (nameError != null) errors.name = nameError;
    const drawError = requiredError(t, estimatedDrawKw);
    if (drawError != null) errors.estimatedDrawKw = drawError;
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(mutation, clientErrors, { name, estimatedDrawKw });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    mutation.mutate();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {load != null
              ? t('loadManagement.editUnmanagedLoad')
              : t('loadManagement.addUnmanagedLoad')}
          </DialogTitle>
        </DialogHeader>
        <DialogForm onSubmit={handleSubmit}>
          <DialogBody className="grid grid-cols-1 gap-6">
            <FormField
              id="load-name"
              label={t('loadManagement.loadName')}
              error={hasSubmitted && errors.name}
            >
              <Input
                id="load-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>

            <FormField
              id="estimated-draw"
              label={t('loadManagement.estimatedDraw')}
              error={hasSubmitted && errors.estimatedDrawKw}
            >
              <DecimalInput
                id="estimated-draw"
                value={estimatedDrawKw}
                onChange={setEstimatedDrawKw}
              />
            </FormField>
          </DialogBody>

          {mutation.isError && <SaveError error={saveError} />}

          <DialogFooter>
            <CancelButton onClick={onClose} />
            <SaveButton access="loadManagement:write" isPending={mutation.isPending} />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
