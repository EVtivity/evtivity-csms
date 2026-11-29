// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect } from 'react';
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
import { Button } from '@/components/ui/button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SaveButton } from '@/components/save-button';
import { useSavedToast } from '@/components/saved-message';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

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

  const [name, setName] = useState('');
  const [estimatedDrawKw, setEstimatedDrawKw] = useState('0');

  useEffect(() => {
    if (open) {
      setName(load?.name ?? '');
      setEstimatedDrawKw(load != null ? String(load.estimatedDrawKw) : '0');
    }
  }, [open, load]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (load != null) {
        return api.patch(`/v1/sites/${siteId}/unmanaged-loads/${load.id}`, {
          name,
          estimatedDrawKw: Number(estimatedDrawKw),
        });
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

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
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
            <div className="grid gap-2">
              <Label htmlFor="load-name">{t('loadManagement.loadName')}</Label>
              <Input
                id="load-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
                required
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="estimated-draw">{t('loadManagement.estimatedDraw')}</Label>
              <DecimalInput
                id="estimated-draw"
                value={estimatedDrawKw}
                onChange={setEstimatedDrawKw}
                required
              />
            </div>
          </DialogBody>

          {mutation.isError && (
            <p className="text-sm text-destructive">
              {getErrorMessage(mutation.error, t, 'loadManagement.saveFailed')}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <SaveButton isPending={mutation.isPending} />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
