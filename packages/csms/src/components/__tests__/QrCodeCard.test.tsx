// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/hooks/use-qr-icon', () => ({ useQrIcon: () => ({ svgDataUri: null }) }));
vi.mock('@/hooks/use-portal-base-url', () => ({
  usePortalBaseUrl: () => 'https://portal.example.com',
}));

import { QrCodeCard } from '../QrCodeCard';
import { guestChargeUrl } from '@/lib/guest-charge-url';

afterEach(() => {
  cleanup();
});

describe('QrCodeCard', () => {
  it('shows the QR target URL with a copy button that copies it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<QrCodeCard stationOcppId="CS/1" evseId={2} guestChargingEnabled />);
    const url = guestChargeUrl('https://portal.example.com', 'CS/1', 2);
    expect(screen.getByRole('link', { name: url }).getAttribute('href')).toBe(url);
    fireEvent.click(screen.getByRole('button', { name: 'common.copy' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(url);
    });
  });

  it('shows neither the URL nor a copy button without guest charging', () => {
    render(<QrCodeCard stationOcppId="CS-1" evseId={1} guestChargingEnabled={false} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button', { name: 'common.copy' })).toBeNull();
  });
});
