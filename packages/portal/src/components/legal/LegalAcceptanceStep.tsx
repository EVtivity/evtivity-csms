// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { DRIVER_LEGAL_KEY, type DriverLegal } from '@/lib/legal';
import { AccountDataActions } from '@/components/account/AccountDataActions';
import { safeLegalHtml } from '@/lib/legal-html';
import { Label } from '@/components/ui/label';
import { FieldError, SaveError } from '@/components/ui/field-error';

/**
 * The blocking step after sign-in while the driver owes a legal document:
 * each owed document's text and version with its accept or acknowledge
 * checkbox, Continue (records every answer) and Sign Out. Nothing else of
 * the portal shows until every document is answered.
 */
export function LegalAcceptanceStep({ legal }: { legal: DriverLegal }): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const logout = useAuth((s) => s.logout);
  // Ticks are held by version id, so a newer version loaded after a tick shows unchecked (LA-L4).
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const owedDocs = legal.documents.filter((d) => d.owed && d.current != null);
  const allChecked = owedDocs.every((d) => d.current != null && checked.has(d.current.id));

  async function submit(): Promise<void> {
    setHasSubmitted(true);
    if (!allChecked) return;
    setPending(true);
    setError(null);
    try {
      for (const doc of owedDocs) {
        if (doc.current == null) continue;
        await api.post('/v1/portal/legal/accept', {
          documentKey: doc.key,
          versionId: doc.current.id,
        });
      }
    } catch (err: unknown) {
      // A newer version (409) or a failed write: show why and load the documents again.
      setError(getErrorMessage(err, t, 'legal.acceptFailed'));
      setChecked(new Set());
      setHasSubmitted(false);
    } finally {
      setPending(false);
      await queryClient.invalidateQueries({ queryKey: DRIVER_LEGAL_KEY });
    }
  }

  function signOut(): void {
    void logout().then(() => navigate('/login'));
  }

  return (
    <div className="min-h-screen bg-background px-4 py-8" data-testid="legal-acceptance-step">
      <div className="mx-auto max-w-2xl space-y-4">
        <div>
          <h1 className="text-2xl font-semibold">{t('legal.stepTitle')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('legal.stepDescription')}</p>
        </div>
        {owedDocs.map((doc) => {
          if (doc.current == null) return null;
          const id = `legal-step-${doc.key}`;
          const versionId = doc.current.id;
          const missing = hasSubmitted && !checked.has(versionId);
          return (
            <Card key={doc.key} data-testid={`legal-step-${doc.key}`}>
              <CardHeader>
                <h2 className="text-lg font-semibold">{doc.name}</h2>
                <p className="text-sm text-muted-foreground">
                  {t('legal.version', { number: doc.current.number })}
                </p>
              </CardHeader>
              <CardContent className="space-y-3">
                {/* Sanitized with the legal HTML policy before rendering. */}
                <div
                  className="prose prose-sm dark:prose-invert max-h-80 max-w-none overflow-y-auto rounded-md border p-3"
                  dangerouslySetInnerHTML={{ __html: safeLegalHtml(doc.current.html) }}
                />
                <div className="flex items-start gap-2">
                  {/* Centers the box on the first label line; Checkbox takes no layout classes. */}
                  <span className="flex h-5 shrink-0 items-center">
                    <Checkbox
                      id={id}
                      checked={checked.has(versionId)}
                      error={missing}
                      aria-invalid={missing ? true : undefined}
                      onChange={(e) => {
                        const next = new Set(checked);
                        if (e.target.checked) next.add(versionId);
                        else next.delete(versionId);
                        setChecked(next);
                      }}
                    />
                  </span>
                  <Label htmlFor={id} className="font-normal leading-5">
                    {doc.requirement === 'accept'
                      ? t('legal.acceptDocument', { document: doc.name })
                      : t('legal.acknowledgeDocument', { document: doc.name })}
                  </Label>
                </div>
                {missing && (
                  <FieldError>
                    {doc.requirement === 'accept'
                      ? t('legal.acceptRequired')
                      : t('legal.acknowledgeRequired')}
                  </FieldError>
                )}
              </CardContent>
            </Card>
          );
        })}
        {error != null && <SaveError>{error}</SaveError>}
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={signOut}>
            <LogOut className="mr-2 h-4 w-4" />
            {t('profile.signOut')}
          </Button>
          <Button
            disabled={pending}
            onClick={() => {
              void submit();
            }}
          >
            {t('legal.continue')}
          </Button>
        </div>
        <Card data-testid="legal-step-leave">
          <CardHeader>
            <h2 className="text-lg font-semibold">{t('accountData.leaveTitle')}</h2>
            <p className="text-sm text-muted-foreground">{t('accountData.leaveDescription')}</p>
          </CardHeader>
          <CardContent>
            <AccountDataActions />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
