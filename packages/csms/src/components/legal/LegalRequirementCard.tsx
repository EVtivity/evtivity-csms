// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import {
  LEGAL_REQUIREMENTS,
  type LegalDocumentKey,
  type LegalRequirement,
} from '@evtivity/lib/legal-documents';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { LEGAL_DOCUMENTS_KEY } from '@/lib/legal-documents';
import { LegalImpactNotice } from './LegalImpactNotice';

/** How much each requirement asks of a driver: an acknowledgment never satisfies accept (OD-10). */
const REQUIREMENT_RANK: Record<LegalRequirement, number> = { none: 0, acknowledge: 1, accept: 2 };

/**
 * What drivers must do with the document. A change that raises the requirement
 * (none to acknowledge or accept, acknowledge to accept) asks drivers at once,
 * so it shows the impact first; lowering it asks nobody and saves directly.
 */
export function LegalRequirementCard({
  documentKey,
  requirement,
  canWrite,
}: {
  documentKey: LegalDocumentKey;
  requirement: LegalRequirement;
  canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [value, setValue] = useState<LegalRequirement>(requirement);
  const [confirming, setConfirming] = useState(false);
  const [loaded, setLoaded] = useState(requirement);
  if (loaded !== requirement) {
    setLoaded(requirement);
    setValue(requirement);
  }

  const mutation = useMutation({
    mutationFn: (next: LegalRequirement) =>
      api.patch(`/v1/legal-documents/${encodeURIComponent(documentKey)}`, { requirement: next }),
    onSuccess: () => {
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: LEGAL_DOCUMENTS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'setting'] });
    },
  });

  const changed = value !== requirement;
  const raises = REQUIREMENT_RANK[value] > REQUIREMENT_RANK[requirement];
  const helpId = `legal-requirement-${documentKey}-help`;
  const defaultHelpId = `legal-requirement-${documentKey}-default`;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('legalDocuments.requirement.title')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!changed) return;
            if (raises) setConfirming(true);
            else mutation.mutate(value);
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={`legal-requirement-${documentKey}`}>
              {t('legalDocuments.requirement.label')}
            </Label>
            <Select
              id={`legal-requirement-${documentKey}`}
              value={value}
              disabled={!canWrite}
              aria-describedby={`${helpId} ${defaultHelpId}`}
              onChange={(e) => {
                setValue(e.target.value as LegalRequirement);
                mutation.reset();
              }}
            >
              {LEGAL_REQUIREMENTS.map((r) => (
                <option key={r} value={r}>
                  {t(`legalDocuments.requirement.options.${r}`)}
                </option>
              ))}
            </Select>
            <p id={helpId} className="text-xs text-muted-foreground">
              {t(`legalDocuments.requirement.help.${value}`)}
            </p>
            <p id={defaultHelpId} className="text-xs text-muted-foreground">
              {t('legalDocuments.requirement.defaultHelp', {
                none: t('legalDocuments.requirement.options.none'),
                acknowledge: t('legalDocuments.requirement.options.acknowledge'),
                accept: t('legalDocuments.requirement.options.accept'),
              })}
            </p>
          </div>
          {canWrite && (
            <div className="flex flex-wrap items-center gap-3">
              <SaveButton isPending={mutation.isPending} disabled={!changed} />
              {mutation.isSuccess && !changed && <SavedMessage />}
              {changed && (
                <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>
              )}
            </div>
          )}
          {mutation.isError && !confirming && (
            <p className="text-sm text-destructive">{getErrorMessage(mutation.error, t)}</p>
          )}
        </form>
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t('legalDocuments.requirement.confirmTitle')}
          description={t('legalDocuments.requirement.confirmDescription', {
            requirement: t(`legalDocuments.requirement.options.${value}`),
          })}
          confirmLabel={t('legalDocuments.requirement.confirm')}
          confirmIcon={<Check className="h-4 w-4" />}
          variant="default"
          isPending={mutation.isPending}
          onConfirm={() => {
            mutation.mutate(value);
            return false;
          }}
        >
          {confirming && (
            <LegalImpactNotice
              documentKey={documentKey}
              change={{ kind: 'requirement', requirement: value }}
              asksDrivers
            />
          )}
          {mutation.isError && (
            <p className="text-sm text-destructive">{getErrorMessage(mutation.error, t)}</p>
          )}
        </ConfirmDialog>
      </CardContent>
    </Card>
  );
}
