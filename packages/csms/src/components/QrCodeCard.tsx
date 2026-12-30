// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { useQrIcon } from '@/hooks/use-qr-icon';
import { DownloadButton } from '@/components/download-button';
import { guestChargeUrl } from '@/lib/guest-charge-url';
import { usePortalBaseUrl } from '@/hooks/use-portal-base-url';
import { CardSection } from '@/components/ui/card-section';
import { CopyButton } from '@/components/ui/copy-button';
import { UrlText } from '@/components/ui/url-text';

export interface QrCodeCardProps {
  stationOcppId: string;
  evseId: number;
  svgIdPrefix?: string;
  showStationId?: boolean;
  guestChargingEnabled: boolean;
}

export function QrCodeCard({
  stationOcppId,
  evseId,
  svgIdPrefix = 'qr',
  showStationId = false,
  guestChargingEnabled,
}: QrCodeCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { svgDataUri: qrIconSrc } = useQrIcon();

  const portalUrl = guestChargeUrl(usePortalBaseUrl(), stationOcppId, evseId);
  const svgId = `${svgIdPrefix}-${stationOcppId}-${String(evseId)}`;

  return (
    <CardSection className="flex flex-col items-center gap-2">
      <QRCodeSVG
        id={svgId}
        value={portalUrl}
        size={160}
        level={qrIconSrc != null ? 'H' : 'M'}
        marginSize={4}
        {...(qrIconSrc != null
          ? { imageSettings: { src: qrIconSrc, height: 32, width: 32, excavate: true } }
          : {})}
      />
      <p className="text-sm font-medium">
        {showStationId ? `${stationOcppId} - ` : ''}
        {t('stations.port', { id: evseId })}
      </p>
      {guestChargingEnabled && (
        <div className="flex max-w-full items-center justify-center gap-1">
          <a
            href={portalUrl}
            aria-label={portalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="min-w-0 text-xs text-link hover:underline text-center"
          >
            <UrlText url={portalUrl} />
          </a>
          <CopyButton value={portalUrl} />
        </div>
      )}
      <DownloadButton
        label={t('common.download')}
        size="sm"
        onClick={() => {
          const svg = document.getElementById(svgId);
          if (svg == null) return;
          const svgData = new XMLSerializer().serializeToString(svg);
          const blob = new Blob([svgData], { type: 'image/svg+xml' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `qr-${stationOcppId}-evse-${String(evseId)}.svg`;
          a.click();
          URL.revokeObjectURL(url);
        }}
      />
    </CardSection>
  );
}
