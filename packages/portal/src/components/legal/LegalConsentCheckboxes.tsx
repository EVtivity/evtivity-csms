// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/components/ui/checkbox';
import { legalDocumentHref, type NamedOwedLegalDocument } from '@/lib/legal';
import { Label } from '@/components/ui/label';
import { FieldError } from '@/components/ui/field-error';

/**
 * One unchecked checkbox per owed document, in the API order, with a link that opens the
 * document: "I accept the Terms of Service" for a document to accept,
 * "I have read the Privacy Policy" for one to acknowledge. `checked` holds
 * version ids, so a newer version loaded after a tick shows unchecked (LA-L4).
 */
export function LegalConsentCheckboxes({
  owed,
  checked,
  onChange,
  showErrors,
}: {
  owed: readonly NamedOwedLegalDocument[];
  checked: ReadonlySet<string>;
  onChange: (versionId: string, value: boolean) => void;
  showErrors: boolean;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (owed.length === 0) return null;
  return (
    <fieldset className="space-y-3" data-testid="legal-consent">
      {owed.map((doc) => {
        const id = `legal-consent-${doc.key}`;
        const missing = showErrors && !checked.has(doc.versionId);
        const link = (
          <a
            href={legalDocumentHref(doc.key)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-link hover:underline"
          >
            {doc.name}
          </a>
        );
        return (
          <div key={doc.key} className="space-y-1">
            <div className="flex items-start gap-2">
              {/* Centers the box on the first label line; Checkbox takes no layout classes. */}
              <span className="flex h-5 shrink-0 items-center">
                <Checkbox
                  id={id}
                  checked={checked.has(doc.versionId)}
                  error={missing}
                  aria-invalid={missing ? true : undefined}
                  onChange={(e) => {
                    onChange(doc.versionId, e.target.checked);
                  }}
                />
              </span>
              <Label htmlFor={id} className="font-normal leading-5">
                {doc.requirement === 'accept'
                  ? t('legal.acceptPrefix')
                  : t('legal.acknowledgePrefix')}{' '}
                {link}
              </Label>
            </div>
            {missing && (
              <FieldError>
                {doc.requirement === 'accept'
                  ? t('legal.acceptRequired')
                  : t('legal.acknowledgeRequired')}
              </FieldError>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}
