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
  fireEvent.click(screen.getByRole('button', { name: 'chargerCertificates.installRoot' }));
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

describe('Station certificate list', () => {
  it('names a certificate the CSMS never had by its serial number', async () => {
    const row = { certificateType: 'CSMSRootCertificate', validTo: null, status: 'active' };
    apiMock.get.mockResolvedValue({
      data: [
        { ...row, id: 1, subject: 'CN=QA Root', serialNumber: '12', source: 'manual_install' },
        { ...row, id: 2, subject: null, serialNumber: '04', source: 'station' },
      ],
      total: 2,
    });
    typeOptions('ocpp2.1');
    expect(await screen.findByText('CN=QA Root')).toBeTruthy();
    expect(screen.getByText('pnc.serialNumber: 04')).toBeTruthy();
  });
});

describe('Station certificate install dialog', () => {
  it('refuses a private key at the field and sends nothing', () => {
    typeOptions('ocpp2.1');
    const field = screen.getByLabelText('PEM');
    const install = (): void => {
      const [submit] = screen
        .getAllByRole('button', { name: 'chargerCertificates.installRoot' })
        .slice(-1);
      fireEvent.click(submit as HTMLElement);
    };
    fireEvent.change(field, { target: { value: '-----BEGIN PRIVATE KEY-----' } });
    install();
    expect(screen.getByText('errors.CERTIFICATE_ONLY')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '-----BEGIN CERTIFICATE-----' } });
    expect(screen.queryByText('errors.CERTIFICATE_ONLY')).toBeNull();
  });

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

describe('the list of installed certificates', () => {
  it.each([
    ['certificate_install', 'chargerCertificates.certificateSource.certificate_install'],
    ['manual_install', 'chargerCertificates.certificateSource.manual_install'],
    ['station', 'chargerCertificates.certificateSource.station'],
  ])('says in words where a certificate came from: %s', async (source, text) => {
    apiMock.get.mockResolvedValue({
      data: [{ id: 1, certificateType: 'CSMSRootCertificate', status: 'active', source }],
      total: 1,
    });
    typeOptions('ocpp2.1');
    expect(await screen.findByText(text)).toBeTruthy();
  });
});
