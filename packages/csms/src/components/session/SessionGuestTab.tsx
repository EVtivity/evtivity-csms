// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { CopyableId } from '@/components/copyable-id';
import { usePortalBaseUrl } from '@/hooks/use-portal-base-url';
import { formatDateTime } from '@/lib/timezone';
import { providerLabel } from '@/payments/provider-label';

interface GuestSessionInfo {
  sessionToken: string;
  guestEmail: string;
  status: string;
  preAuthAmountCents: number | null;
  provider: string | null;
  providerPaymentId: string | null;
  expiresAt: string;
  createdAt: string;
}

interface SessionGuestTabProps {
  guest: GuestSessionInfo;
  /** False without the right to see payments: the rows about the payment are left out. */
  showPayment?: boolean;
  currency: string;
  timezone: string;
  formatCents: (cents: number | null | undefined, currency: string) => string;
}

function Row({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex items-start gap-2 text-sm">
      <span className="text-muted-foreground shrink-0 w-40">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function SessionGuestTab({
  guest,
  showPayment = true,
  currency,
  timezone,
  formatCents,
}: SessionGuestTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const portalUrl = `${usePortalBaseUrl()}/guest-session/${guest.sessionToken}`;

  return (
    <TabPanel title={t('sessions.guestSessionTab')} bodyClassName="space-y-3">
      <Row label={t('sessions.guestPortalLink')}>
        <a
          href={portalUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-link hover:underline break-all"
        >
          {portalUrl}
          <ExternalLink className="h-3 w-3 shrink-0" />
        </a>
      </Row>
      <Row label={t('sessions.guestSessionToken')}>
        <CopyableId id={guest.sessionToken} />
      </Row>
      <Row label={t('sessions.guestEmail')}>{guest.guestEmail !== '' ? guest.guestEmail : '-'}</Row>
      <Row label={t('common.status')}>
        <Badge variant="secondary">{stateText(t, guest.status)}</Badge>
      </Row>
      {showPayment && (
        <>
          <Row label={t('sessions.guestPreAuthAmount')}>
            {guest.preAuthAmountCents != null
              ? formatCents(guest.preAuthAmountCents, currency)
              : '-'}
          </Row>
          <Row label={t('sessions.guestPaymentProvider')}>
            {guest.provider != null && guest.provider !== '' ? (
              <Badge variant="secondary">{providerLabel(guest.provider, t)}</Badge>
            ) : (
              '-'
            )}
          </Row>
          <Row label={t('sessions.guestProviderPayment')}>
            {guest.providerPaymentId != null && guest.providerPaymentId !== '' ? (
              <CopyableId id={guest.providerPaymentId} />
            ) : (
              '-'
            )}
          </Row>
        </>
      )}
      <Row label={t('sessions.guestCreatedAt')}>{formatDateTime(guest.createdAt, timezone)}</Row>
      <Row label={t('sessions.guestExpiresAt')}>{formatDateTime(guest.expiresAt, timezone)}</Row>
    </TabPanel>
  );
}
