// Copyright (c) 2024-2027 EVtivity. All rights reserved.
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

/** What the guest checkout needs for its one legal checkbox. */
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

/** The names of the documents as one phrase in the language: "A, B and C". */
function named(docs: readonly NamedOwedLegalDocument[], language: string): string {
  return new Intl.ListFormat(language, { type: 'conjunction' }).format(docs.map((d) => d.name));
}

/**
 * One required, unchecked checkbox for every owed document, each linked, before paying. Its
 * text names what the guest accepts and what the guest has read, each from its own list: a
 * document to read is never said to be accepted.
 */
export function GuestLegalConsent({ legal }: { legal: GuestLegalState }): React.JSX.Element | null {
  const { t, i18n } = useTranslation();
  if (legal.owed.length === 0) return null;
  const missing = legal.showError && !legal.accepted;
  const toAccept = legal.owed.filter((d) => d.requirement === 'accept');
  const toRead = legal.owed.filter((d) => d.requirement !== 'accept');
  const accept = named(toAccept, i18n.language);
  const read = named(toRead, i18n.language);
  const label =
    toRead.length === 0
      ? t('legal.guestConsentAccept', { accept })
      : toAccept.length === 0
        ? t('legal.guestConsentAcknowledge', { read })
        : t('legal.guestConsentBoth', { accept, read });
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
      <p className="pl-6 text-sm">
        <DocumentLinks docs={legal.owed} />
      </p>
      {missing && <FieldError className="pl-6">{t('legal.guestConsentRequired')}</FieldError>}
    </div>
  );
}
