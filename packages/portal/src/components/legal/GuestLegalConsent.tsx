// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/components/ui/checkbox';
import {
  legalDocumentHref,
  useCurrentLegalVersions,
  type NamedOwedLegalDocument,
  type OwedLegalDocument,
} from '@/lib/legal';
import { Label } from '@/components/ui/label';
import { FieldError } from '@/components/ui/field-error';

/** What the guest checkout needs for its one legal checkbox (owner decision OD-3). */
export interface GuestLegalState {
  owed: readonly NamedOwedLegalDocument[];
  accepted: boolean;
  showError: boolean;
  setAccepted: (value: boolean) => void;
  setShowError: (value: boolean) => void;
}

/** The owed version ids as one key: a tick holds for exactly the versions it was given to. */
function owedKey(owed: readonly OwedLegalDocument[]): string {
  return owed.map((o) => o.versionId).join(',');
}

/**
 * The guest legal checkbox state with what a guest owes now. The tick is held
 * against the owed version ids, so a newer version loaded after the tick shows
 * the box unchecked again (LA-L4).
 */
export function useGuestLegalState(): {
  legal: GuestLegalState;
  query: ReturnType<typeof useCurrentLegalVersions>['query'];
} {
  const { query, owed } = useCurrentLegalVersions();
  const key = owedKey(owed);
  const [acceptedKey, setAcceptedKey] = useState<string | null>(null);
  const [showError, setShowError] = useState(false);
  return {
    query,
    legal: {
      owed,
      accepted: acceptedKey === key,
      showError,
      setAccepted: (value) => {
        setAcceptedKey(value ? key : null);
      },
      setShowError,
    },
  };
}

/** True when the guest may pay: nothing is owed or the box is checked. Shows the error otherwise. */
export function guestLegalReady(legal: GuestLegalState): boolean {
  if (legal.owed.length === 0 || legal.accepted) return true;
  legal.setShowError(true);
  return false;
}

/** Links to the documents, in the API order, each opening its public page. */
function DocumentLinks({ docs }: { docs: readonly NamedOwedLegalDocument[] }): React.JSX.Element {
  return (
    <>
      {docs.map((doc, i) => (
        <span key={doc.key}>
          {i > 0 && ' · '}
          <a
            href={legalDocumentHref(doc.key)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-link hover:underline"
          >
            {doc.name}
          </a>
        </span>
      ))}
    </>
  );
}

/**
 * One required, unchecked checkbox for every owed document, each linked,
 * before paying. When some documents are to accept and others to read, the
 * links are listed in two lines so the guest sees which is which.
 */
export function GuestLegalConsent({ legal }: { legal: GuestLegalState }): React.JSX.Element | null {
  const { t } = useTranslation();
  if (legal.owed.length === 0) return null;
  const missing = legal.showError && !legal.accepted;
  const toAccept = legal.owed.filter((d) => d.requirement === 'accept');
  const toRead = legal.owed.filter((d) => d.requirement !== 'accept');
  const mixed = toAccept.length > 0 && toRead.length > 0;
  const label = mixed
    ? t('legal.guestConsentBoth')
    : toAccept.length > 0
      ? t('legal.guestConsentAccept')
      : t('legal.guestConsentAcknowledge');
  return (
    <div className="space-y-1" data-testid="guest-legal-consent">
      <div className="flex items-start gap-2">
        {/* Centers the box on the first label line; Checkbox takes no layout classes. */}
        <span className="flex h-5 shrink-0 items-center">
          <Checkbox
            id="guest-legal-consent"
            checked={legal.accepted}
            error={missing}
            aria-invalid={missing ? true : undefined}
            onChange={(e) => {
              legal.setAccepted(e.target.checked);
              if (e.target.checked) legal.setShowError(false);
            }}
          />
        </span>
        <Label htmlFor="guest-legal-consent" className="font-normal leading-5">
          {label}
        </Label>
      </div>
      {mixed ? (
        <>
          <p className="pl-6 text-sm" data-testid="guest-legal-to-accept">
            {t('legal.guestToAccept')} <DocumentLinks docs={toAccept} />
          </p>
          <p className="pl-6 text-sm" data-testid="guest-legal-to-read">
            {t('legal.guestToRead')} <DocumentLinks docs={toRead} />
          </p>
        </>
      ) : (
        <p className="pl-6 text-sm">
          <DocumentLinks docs={legal.owed} />
        </p>
      )}
      {missing && <FieldError className="pl-6">{t('legal.guestConsentRequired')}</FieldError>}
    </div>
  );
}
