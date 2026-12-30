// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, putMock, deleteMock, toastMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  putMock: vi.fn(),
  deleteMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', () => ({ api: { get: getMock, put: putMock, delete: deleteMock } }));
const permission = vi.hoisted(() => ({ canWrite: true }));
vi.mock('@/lib/auth', () => ({ useHasPermission: () => permission.canWrite }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/error-message', () => ({ getErrorMessage: () => 'error' }));
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));

import { mergeSupport, StationWebPaymentsCard } from '../station/StationWebPaymentsCard';

const DISABLED = {
  enabled: false,
  validitySeconds: null,
  totpLength: null,
  totpVersion: null,
  urlTemplate: null,
  currentUrlTemplate: 'https://portal.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
  portalUrlLoopback: false,
  qrCodeQuality: null as string | null,
  defaults: { validitySeconds: 60, totpLength: 8, qrCodeQuality: null as string | null },
};
const ENABLED = {
  enabled: true,
  validitySeconds: 30,
  totpLength: 8,
  totpVersion: 'v1',
  urlTemplate: 'https://portal.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
  currentUrlTemplate: 'https://portal.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
  portalUrlLoopback: false,
  qrCodeQuality: null as string | null,
  defaults: { validitySeconds: 60, totpLength: 8, qrCodeQuality: null as string | null },
};

const NOT_CHECKED = {
  status: 'unknown',
  reason: 'not_checked',
  source: 'none',
  stationEnabled: null,
  checkedAt: null,
  urlParameters: null,
  qrCodeQualityAvailable: null,
};
const SUPPORTED_LIVE = {
  status: 'supported',
  reason: 'reported',
  source: 'station',
  stationEnabled: false,
  checkedAt: '2026-10-09T12:00:00.000Z',
  urlParameters: ['maxtime', 'maxcost'],
  qrCodeQualityAvailable: true,
};
const NOT_SUPPORTED_LIVE = {
  status: 'not_supported',
  reason: 'unknown_component',
  source: 'station',
  stationEnabled: null,
  checkedAt: '2026-10-09T12:00:00.000Z',
};

function mockGet(
  config: (typeof DISABLED | typeof ENABLED) & { unconfirmed?: boolean },
  stored: Record<string, unknown> = NOT_CHECKED,
  live: Record<string, unknown> = SUPPORTED_LIVE,
): void {
  getMock.mockImplementation((url: string) => {
    if (url.endsWith('/web-payments')) return Promise.resolve(config);
    if (url.endsWith('/support?live=false')) return Promise.resolve(stored);
    if (url.endsWith('/support?live=true')) return Promise.resolve(live);
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

let queryClient: QueryClient;

function renderCard(ocppProtocol: string | null = 'ocpp2.1', isOnline = true): void {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <StationWebPaymentsCard stationId="sta_1" ocppProtocol={ocppProtocol} isOnline={isOnline} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  permission.canWrite = true;
});

describe('StationWebPaymentsCard', () => {
  it('shows no portal note while the station holds the current template', async () => {
    mockGet(ENABLED);
    renderCard();
    expect(await screen.findByTitle(ENABLED.urlTemplate)).toBeTruthy();
    expect(screen.queryByTestId('dynamic-qr-template-outdated')).toBeNull();
    expect(screen.queryByTestId('dynamic-qr-loopback')).toBeNull();
  });

  it('shows the template the station holds and asks to send the new portal address', async () => {
    mockGet({
      ...ENABLED,
      currentUrlTemplate: 'https://new.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
    });
    renderCard();
    expect(await screen.findByTestId('dynamic-qr-template-outdated')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrTemplateOutdated')).toBeTruthy();
    expect(screen.getByTitle(ENABLED.urlTemplate)).toBeTruthy();
  });

  it('names no button to a person who may only read', async () => {
    permission.canWrite = false;
    mockGet({ ...ENABLED, unconfirmed: true, currentUrlTemplate: 'https://new.example.com/qr/x' });
    renderCard();
    expect(await screen.findByText('stations.dynamicQrUnconfirmedReadOnly')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrTemplateOutdatedReadOnly')).toBeTruthy();
  });

  it('shows no template note while dynamic QR codes are off', async () => {
    mockGet({ ...DISABLED, currentUrlTemplate: 'https://new.example.com/qr/x' });
    renderCard();
    expect(await screen.findByText('stations.dynamicQrEnable')).toBeTruthy();
    expect(screen.queryByTestId('dynamic-qr-template-outdated')).toBeNull();
  });

  it('warns that phones cannot open a localhost portal address', async () => {
    mockGet({ ...DISABLED, portalUrlLoopback: true });
    renderCard();
    expect(await screen.findByTestId('dynamic-qr-loopback')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrPortalLoopback')).toBeTruthy();
  });

  it.each(['ocpp1.6', 'ocpp2.0.1'])(
    'explains that %s stations are not supported (OCPP 2.1 only)',
    async (protocol) => {
      mockGet(DISABLED);
      renderCard(protocol);
      expect(await screen.findByText('stations.dynamicQrOcpp21Only')).toBeTruthy();
      expect(screen.queryByText('stations.dynamicQrEnable')).toBeNull();
    },
  );

  it('enables dynamic QR codes with the entered validity and length', async () => {
    mockGet(DISABLED);
    putMock.mockResolvedValue(ENABLED);
    renderCard();

    fireEvent.change(await screen.findByLabelText('stations.dynamicQrValidity'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByText('stations.dynamicQrEnable'));

    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/stations/sta_1/web-payments', {
        validitySeconds: 30,
        totpLength: 8,
        qrCodeQuality: null,
      });
    });
    expect(await screen.findByTitle(ENABLED.urlTemplate)).toBeTruthy();
  });

  it('starts from the company defaults and sends their QR code quality', async () => {
    mockGet({
      ...DISABLED,
      defaults: { validitySeconds: 45, totpLength: 10, qrCodeQuality: 'High' },
    });
    putMock.mockResolvedValue({
      ...ENABLED,
      qrCodeQuality: 'High',
      qrCodeQualityStatus: 'accepted',
    });
    renderCard();

    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('stations.dynamicQrValidity').value).toBe(
        '45',
      );
    });
    expect(screen.getByLabelText<HTMLInputElement>('stations.dynamicQrLength').value).toBe('10');
    expect(screen.getByLabelText<HTMLSelectElement>('stations.dynamicQrQuality').value).toBe(
      'High',
    );
    fireEvent.click(screen.getByText('stations.dynamicQrEnable'));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/stations/sta_1/web-payments', {
        validitySeconds: 45,
        totpLength: 10,
        qrCodeQuality: 'High',
      });
    });
    expect(screen.queryByTestId('dynamic-qr-quality-not-taken')).toBeNull();
  });

  it('sends no QR code quality to a station that reported it does not have one', async () => {
    mockGet(
      { ...DISABLED, defaults: { validitySeconds: 60, totpLength: 8, qrCodeQuality: 'High' } },
      { ...SUPPORTED_LIVE, source: 'device_model', qrCodeQualityAvailable: false },
    );
    putMock.mockResolvedValue(ENABLED);
    renderCard();

    expect(await screen.findByText('stations.dynamicQrQualityUnavailable')).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>('stations.dynamicQrQuality').disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByText('stations.dynamicQrEnable'));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/stations/sta_1/web-payments', {
        validitySeconds: 60,
        totpLength: 8,
        qrCodeQuality: null,
      });
    });
  });

  it('says when the station did not take the QR code quality', async () => {
    mockGet(DISABLED);
    putMock.mockResolvedValue({ ...ENABLED, qrCodeQualityStatus: 'not_supported' });
    renderCard();
    fireEvent.change(await screen.findByLabelText('stations.dynamicQrQuality'), {
      target: { value: 'Low' },
    });
    fireEvent.click(screen.getByText('stations.dynamicQrEnable'));
    expect(await screen.findByTestId('dynamic-qr-quality-not-taken')).toBeTruthy();
    expect(putMock).toHaveBeenCalledWith(
      '/v1/stations/sta_1/web-payments',
      expect.objectContaining({ qrCodeQuality: 'Low' }),
    );
  });

  it('shows the URL parameters and QR code quality support the station reported', async () => {
    mockGet(ENABLED);
    renderCard();
    fireEvent.click(await screen.findByText('stations.dynamicQrCheckSupport'));
    expect(await screen.findByText('maxtime, maxcost')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrQualityAvailable')).toBeTruthy();
  });

  it('copies the dynamic QR code URL template', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    mockGet(ENABLED);
    renderCard();
    expect(await screen.findByTitle(ENABLED.urlTemplate)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.copy' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(ENABLED.urlTemplate);
    });
  });

  it('refuses a validity outside 6 to 3600 seconds', async () => {
    mockGet(DISABLED);
    renderCard();

    fireEvent.change(await screen.findByLabelText('stations.dynamicQrValidity'), {
      target: { value: '5' },
    });
    fireEvent.click(screen.getByText('stations.dynamicQrEnable'));

    expect(screen.getByText('stations.dynamicQrValidityRange')).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('disables after confirmation', async () => {
    mockGet(ENABLED);
    deleteMock.mockResolvedValue(DISABLED);
    renderCard();

    fireEvent.click(await screen.findByText('stations.dynamicQrDisable'));
    const buttons = await screen.findAllByText('stations.dynamicQrDisable');
    const confirm = buttons[buttons.length - 1];
    if (confirm == null) throw new Error('confirm button not found');
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/v1/stations/sta_1/web-payments');
    });
  });

  it('disables the enable button while the station is offline', async () => {
    mockGet(DISABLED);
    renderCard('ocpp2.1', false);
    const button = (await screen.findByText('stations.dynamicQrEnable')).closest('button');
    expect(button?.disabled).toBe(true);
    expect(screen.getByText('stations.dynamicQrOfflineHint')).toBeTruthy();
  });

  it('states the hardware requirement and shows a not checked result', async () => {
    mockGet(DISABLED);
    renderCard();
    expect(await screen.findByText('stations.dynamicQrReasonNotChecked')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrRequirement')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrSupportUnknown')).toBeTruthy();
    expect(getMock).toHaveBeenCalledWith('/v1/stations/sta_1/web-payments/support?live=false');
  });

  it('does not ask an OCPP 1.6 station for support', async () => {
    mockGet(DISABLED);
    renderCard('ocpp1.6');
    await screen.findByText('stations.dynamicQrOcpp21Only');
    expect(screen.queryByText('stations.dynamicQrCheckSupport')).toBeNull();
    expect(getMock).not.toHaveBeenCalledWith('/v1/stations/sta_1/web-payments/support?live=false');
  });

  it('checks support live and shows a supported station', async () => {
    mockGet(DISABLED);
    renderCard();
    fireEvent.click(await screen.findByText('stations.dynamicQrCheckSupport'));
    expect(await screen.findByText('stations.dynamicQrSupported')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrReasonReported')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrCheckedLive')).toBeTruthy();
    expect(getMock).toHaveBeenCalledWith('/v1/stations/sta_1/web-payments/support?live=true');
    const enable = screen.getByText('stations.dynamicQrEnable').closest('button');
    expect(enable?.disabled).toBe(false);
  });

  it('disables Enable when the station does not support dynamic QR codes', async () => {
    mockGet(DISABLED, NOT_CHECKED, NOT_SUPPORTED_LIVE);
    renderCard();
    fireEvent.click(await screen.findByText('stations.dynamicQrCheckSupport'));
    expect(await screen.findByText('stations.dynamicQrNotSupported')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrReasonUnknownComponent')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrNotSupportedHint')).toBeTruthy();
    const enable = screen.getByText('stations.dynamicQrEnable').closest('button');
    expect(enable?.disabled).toBe(true);
  });

  it('keeps what the station answered when the page reads its data again', async () => {
    mockGet(
      { ...DISABLED, defaults: { validitySeconds: 60, totpLength: 8, qrCodeQuality: 'High' } },
      NOT_CHECKED,
      { ...SUPPORTED_LIVE, qrCodeQualityAvailable: false },
    );
    renderCard();
    fireEvent.click(await screen.findByText('stations.dynamicQrCheckSupport'));
    await screen.findByText('stations.dynamicQrQualityUnavailable');
    await act(() => queryClient.invalidateQueries({ queryKey: ['stations', 'sta_1'] }));
    const quality = screen.getByLabelText<HTMLSelectElement>('stations.dynamicQrQuality');
    expect(quality.disabled).toBe(true);
    expect(quality.value).toBe('');
    expect(screen.queryByText('stations.dynamicQrReasonNotChecked')).toBeNull();
  });

  it('keeps the check when its own answer comes back as a stored report', async () => {
    const stored = {
      ...SUPPORTED_LIVE,
      source: 'device_model',
      checkedAt: '2026-10-09T12:00:00.400Z',
      qrCodeQualityAvailable: null,
    };
    mockGet(DISABLED, stored, { ...SUPPORTED_LIVE, qrCodeQualityAvailable: false });
    renderCard();
    fireEvent.click(await screen.findByText('stations.dynamicQrCheckSupport'));
    await screen.findByText('stations.dynamicQrQualityUnavailable');
    // The second read once lost what the first one had carried over.
    for (let read = 0; read < 2; read++) {
      await act(() => queryClient.invalidateQueries({ queryKey: ['stations', 'sta_1'] }));
      expect(screen.getByText('stations.dynamicQrQualityUnavailable')).toBeTruthy();
      expect(screen.getByText('stations.dynamicQrCheckedLive')).toBeTruthy();
    }
  });

  it('shows a newer report that says something else than the check, and forgets nothing', () => {
    const check = { ...NOT_CHECKED, reason: 'timeout', source: 'station', checkedAt: '2026-10-09' };
    const report = { ...SUPPORTED_LIVE, source: 'device_model', checkedAt: '2026-10-10' };
    const merged = mergeSupport(check as never, report as never);
    expect(merged).toMatchObject({ status: 'supported', source: 'device_model' });
    const later = { ...report, checkedAt: '2026-10-11', qrCodeQualityAvailable: null };
    expect(mergeSupport(merged, later as never)).toMatchObject({
      checkedAt: '2026-10-11',
      qrCodeQualityAvailable: true,
    });
  });

  it('keeps saying that the station did not answer the check', async () => {
    mockGet(DISABLED, NOT_CHECKED, {
      ...NOT_CHECKED,
      reason: 'timeout',
      source: 'station',
      checkedAt: '2026-10-09T12:00:00.000Z',
    });
    renderCard();
    fireEvent.click(await screen.findByText('stations.dynamicQrCheckSupport'));
    await screen.findByText('stations.dynamicQrReasonTimeout');
    await act(() => queryClient.invalidateQueries({ queryKey: ['stations', 'sta_1'] }));
    expect(screen.getByText('stations.dynamicQrReasonTimeout')).toBeTruthy();
  });

  it('turns every setting off for a station that does not support dynamic QR codes', async () => {
    mockGet(DISABLED, NOT_CHECKED, NOT_SUPPORTED_LIVE);
    renderCard();
    fireEvent.click(await screen.findByText('stations.dynamicQrCheckSupport'));
    await screen.findByText('stations.dynamicQrNotSupportedHint');
    for (const field of ['Validity', 'Length', 'Quality']) {
      expect(screen.getByLabelText<HTMLInputElement>(`stations.dynamicQr${field}`).disabled).toBe(
        true,
      );
    }
  });

  it('shows a stored device model result on load', async () => {
    mockGet(ENABLED, { ...SUPPORTED_LIVE, source: 'device_model' });
    renderCard();
    expect(await screen.findByText('stations.dynamicQrCheckedReport')).toBeTruthy();
    expect(screen.getByText('stations.dynamicQrSupported')).toBeTruthy();
  });

  it('hides Check support without stations:write, since it sends a command', async () => {
    permission.canWrite = false;
    try {
      mockGet(DISABLED);
      renderCard();
      expect(await screen.findByText('stations.dynamicQrReasonNotChecked')).toBeTruthy();
      expect(screen.queryByText('stations.dynamicQrCheckSupport')).toBeNull();
    } finally {
      permission.canWrite = true;
    }
  });

  it('disables Check support while the station is offline', async () => {
    mockGet(DISABLED, { ...NOT_CHECKED, reason: 'offline' });
    renderCard('ocpp2.1', false);
    expect(await screen.findByText('stations.dynamicQrReasonOffline')).toBeTruthy();
    const check = screen.getByText('stations.dynamicQrCheckSupport').closest('button');
    expect(check?.disabled).toBe(true);
  });
});
