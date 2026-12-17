// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { guestChargeUrl } from '../guest-charge-url';
import { QrCodeCard } from '@/components/QrCodeCard';

vi.mock('@/hooks/use-portal-base-url', () => ({
  usePortalBaseUrl: () => 'https://portal.example.com',
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/hooks/use-qr-icon', () => ({ useQrIcon: () => ({ svgDataUri: null }) }));
vi.mock('@/components/download-button', () => ({ DownloadButton: () => null }));
vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value }: { value: string }) => <svg data-testid="qr" data-value={value} />,
}));

describe('guestChargeUrl', () => {
  it('encodes the station ID as one path segment', () => {
    expect(guestChargeUrl('https://portal.example.com', 'A/B?c#d', 1)).toBe(
      'https://portal.example.com/charge/A%2FB%3Fc%23d/1',
    );
  });

  it('leaves a plain station ID as it is', () => {
    expect(guestChargeUrl('https://portal.example.com', 'CS-001', 2)).toBe(
      'https://portal.example.com/charge/CS-001/2',
    );
  });
});

describe('QrCodeCard', () => {
  it('links the encoded guest charge URL', () => {
    render(<QrCodeCard stationOcppId="A/B?c#d" evseId={1} guestChargingEnabled />);
    const url = 'https://portal.example.com/charge/A%2FB%3Fc%23d/1';
    expect(screen.getByTestId('qr').getAttribute('data-value')).toBe(url);
    expect(screen.getByRole('link').getAttribute('href')).toBe(url);
  });
});
