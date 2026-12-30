// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import type { LegalRequirement } from '@evtivity/lib/legal-documents';
import { Badge } from '@/components/ui/badge';

/** What a version asks of drivers. A document that is Show Only asks nobody, whatever was chosen. */
export function LegalRenewalBadge({
  requiresRenewal,
  requirement,
}: {
  requiresRenewal: boolean;
  /** Undefined while the document loads. */
  requirement: LegalRequirement | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  if (!requiresRenewal) {
    return <Badge variant="secondary">{t('legalDocuments.versions.renewalMinor')}</Badge>;
  }
  return requirement === 'none' ? (
    <Badge variant="secondary">{t('legalDocuments.versions.notAsked')}</Badge>
  ) : (
    <Badge variant="warning">{t('legalDocuments.versions.renewalRequired')}</Badge>
  );
}
