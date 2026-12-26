// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => ({ apiMock: { get: vi.fn(), post: vi.fn() } }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/timezone', () => ({
  formatDateTime: (value: string) => value,
  useUserTimezone: () => 'UTC',
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
}));
vi.mock('@/lib/ocpp-command-access', () => ({ useCanSendOcppCommand: () => () => true }));

import { StationCertificates } from '../StationCertificates';

function typeOptions(ocppProtocol: string): HTMLOptionElement[] {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <StationCertificates stationId="sta_1" ocppProtocol={ocppProtocol} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'pnc.installCertificate' }));
  const select = screen.getByLabelText<HTMLSelectElement>('pnc.certificateType');
  return [...select.options];
}

beforeEach(() => {
  apiMock.get.mockResolvedValue({ data: [], total: 0 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Station certificate install dialog', () => {
  it('offers the OEM root to an OCPP 2.1 station', () => {
    const oem = typeOptions('ocpp2.1').find((o) => o.value === 'OEMRootCertificate');
    expect(oem?.disabled).toBe(false);
    expect(oem?.textContent).toBe('pnc.certificateTypes.OEMRootCertificate');
  });

  it('shows the OEM root disabled with the reason to an OCPP 2.0.1 station', () => {
    const options = typeOptions('ocpp2.0.1');
    expect(options.filter((o) => o.disabled).map((o) => o.value)).toEqual(['OEMRootCertificate']);
    expect(options.find((o) => o.disabled)?.textContent).toBe(
      'pnc.certificateTypes.OEMRootCertificate (stations.notAvailableOcpp201)',
    );
  });
});
