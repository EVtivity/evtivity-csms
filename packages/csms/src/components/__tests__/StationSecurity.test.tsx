// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, patchMock, postMock, deleteMock, toastMock } = vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return {
    getMock: vi.fn<(url: string) => Promise<unknown>>(),
    patchMock: vi.fn(),
    postMock: vi.fn(),
    deleteMock: vi.fn(),
    toastMock: vi.fn(),
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && 'profile' in opts ? `${key}:${String(opts['profile'])}` : key,
  }),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: {
    get: getMock,
    patch: patchMock,
    post: postMock,
    delete: deleteMock,
  },
}));

vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import zh from '@/i18n/locales/zh.json';
import { useAuth } from '@/lib/auth';
import { ApiError } from '@/lib/api';
import { StationSecurity } from '../StationSecurity';

// The profile change needs settings.stationConfig:write.
beforeEach(() => {
  useAuth.setState({
    permissions: ['stations:write', 'settings.stationConfig:write', 'securityEvents:read'],
  });
});

function renderSecurity(overrides: Partial<Parameters<typeof StationSecurity>[0]> = {}): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <StationSecurity
        stationId="CS-1"
        stationDbId="sta_1"
        securityProfile={1}
        pendingSecurityProfile={null}
        hasPassword
        certificateSignIn="no"
        offeredPassword={null}
        isOnline
        timezone="UTC"
        ocppProtocol="ocpp2.1"
        {...overrides}
      />
    </QueryClientProvider>,
  );
}

// L3: the operator sees that the old password still counts.
it.each([
  [false, 'stations.twoPasswords'],
  [true, 'stations.twoPasswordsRestart'],
])('says that two passwords are accepted (restart needed: %s)', (restartNeeded, text) => {
  renderSecurity({ offeredPassword: { since: '2026-12-29T10:00:00.000Z', restartNeeded } });
  expect(screen.queryByText(new RegExp(`^${text}\\b`))).not.toBeNull();
});

// The way out for a station that never confirms: it says what can happen, and asks.
it('ends the new passwords after a question', async () => {
  deleteMock.mockResolvedValueOnce({ success: true });
  const offeredPassword = { since: '2026-12-29T10:00:00.000Z', restartNeeded: false };
  renderSecurity({ offeredPassword, ocppProtocol: 'ocpp1.6' });
  fireEvent.click(screen.getByText('stations.oldPasswordOnly'));
  expect(screen.getByText('stations.oldPasswordOnlyConfirm')).toBeTruthy();
  expect(deleteMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByText('stations.oldPasswordOnly').at(-1) as HTMLElement);
  await waitFor(() => {
    expect(deleteMock).toHaveBeenCalledWith('/v1/stations/sta_1/unconfirmed-passwords');
  });
});

it('offers that only to a person who may change the password', () => {
  useAuth.setState({ permissions: ['stations:read'] });
  renderSecurity({ offeredPassword: { since: '2026-12-29T10:00:00.000Z', restartNeeded: false } });
  expect(screen.queryByText('stations.oldPasswordOnly')).toBeNull();
});

const optionValues = (): { value: string; disabled: boolean }[] =>
  Array.from(screen.getByLabelText<HTMLSelectElement>(/stations.changeProfile/).options).map(
    (o) => ({ value: o.value, disabled: o.disabled }),
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  patchMock.mockReset();
  getMock.mockResolvedValue({ data: [], total: 0 });
});

describe('StationSecurity', () => {
  it('offers an OCPP 1.6 station every profile', () => {
    renderSecurity({ ocppProtocol: 'ocpp1.6' });
    expect(optionValues().map((o) => o.value)).toEqual(['0', '1', '2', '3']);
  });

  describe('security profile 3 and the certificate', () => {
    const CERTIFICATE = {
      device: { id: 'sta_1', name: 'CS-1', online: true, mayStillSwitchUntil: null },
      securityProfile: 2,
      ocppProtocol: 'ocpp2.1',
      support: 'supported',
      problem: null as string | null,
      needsInterface: false,
      trustsServer: true,
      charging: false,
      activeCertificates: 0,
      run: null,
    };
    const withCertificate = (change: Partial<typeof CERTIFICATE> = {}): void => {
      useAuth.setState({
        permissions: [
          'stations:write',
          'settings.stationConfig:write',
          'certificates:read',
          'certificates:write',
        ],
      });
      getMock.mockImplementation((url) =>
        Promise.resolve(
          url.endsWith('/certificate-install')
            ? { ...CERTIFICATE, ...change }
            : { data: [], total: 0 },
        ),
      );
    };
    const choose = (): void => {
      fireEvent.change(screen.getByLabelText(/stations.changeProfile/), {
        target: { value: '3' },
      });
    };

    it('starts the installation for a connected charger without a certificate', async () => {
      withCertificate();
      renderSecurity({ securityProfile: 2 });
      await screen.findByText(/profile3.needsCertificate/);
      choose();
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain('chargerCertificates.install.title');
      expect(patchMock).not.toHaveBeenCalled();
    });

    it('changes directly with a certificate, but not while the last one may still be used', async () => {
      withCertificate({ activeCertificates: 1 });
      renderSecurity({ securityProfile: 2, certificateSignIn: 'yes' });
      await waitFor(() => {
        expect(getMock).toHaveBeenCalledWith('/v1/stations/sta_1/certificate-install');
      });
      expect(screen.queryByText(/profile3.needsCertificate/)).toBeNull();
      choose();
      expect(screen.queryByText('chargerCertificates.install.title')).toBeNull();
      cleanup();
      withCertificate({
        activeCertificates: 1,
        device: { ...CERTIFICATE.device, mayStillSwitchUntil: '2027-01-01' as never },
      });
      renderSecurity({ securityProfile: 2, certificateSignIn: 'yes' });
      await screen.findByText(/profile3.needsCertificate/);
    });

    it('cannot be chosen without an authority or certificate functions, and says why', async () => {
      withCertificate({ problem: 'no_credentials' });
      renderSecurity({ securityProfile: 2 });
      await screen.findByText(/profile3.unavailable/);
      expect(optionValues().find((o) => o.value === '3')?.disabled).toBe(true);
    });

    it.each([
      ['is offline', { isOnline: false }, true],
      ['belongs to a person who cannot install one', {}, false],
    ])('cannot be chosen without a certificate when the charger %s', async (_why, props, may) => {
      withCertificate();
      if (!may) {
        useAuth.setState({ permissions: ['stations:write', 'settings.stationConfig:write'] });
      }
      renderSecurity({ securityProfile: 2, ...props });
      const note = await screen.findByText(/profile3\.noCertificate(?!Tab)/);
      // Only a person who has the Certificates tab is sent to it.
      expect(note.textContent.includes('profile3.noCertificateTab')).toBe(may);
      expect(optionValues().find((o) => o.value === '3')?.disabled).toBe(true);
    });

    it.each([true, false])(
      'can be set by hand for an offline charger with a certificate, with a warning (has the tab: %s)',
      async (hasTab) => {
        withCertificate({ problem: 'no_authority' });
        if (!hasTab) {
          useAuth.setState({ permissions: ['stations:write', 'settings.stationConfig:write'] });
        }
        renderSecurity({ securityProfile: 2, isOnline: false, certificateSignIn: 'yes' });
        choose();
        const note = await screen.findByText(/profile3\.byHand(?!Tab)/);
        expect(note.textContent.includes('profile3.byHandTab')).toBe(hasTab);
      },
    );

    // H1: a member of a Local Controller, whose own certificate the CSMS does not know.
    describe('a charger behind a Local Controller without a known certificate', () => {
      it('gets one installed while it is online', async () => {
        withCertificate();
        renderSecurity({ securityProfile: 2, certificateSignIn: 'unknown' });
        await screen.findByText(/profile3.needsCertificate/);
        choose();
        expect((await screen.findByRole('dialog')).textContent).toContain(
          'chargerCertificates.install.title',
        );
      });

      it.each([
        ['is offline', { isOnline: false }, null],
        ['cannot get one installed', {}, 'no_authority'],
      ])(
        'changes by hand after a question that names the risk when it %s',
        async (_w, props, p) => {
          withCertificate({ problem: p });
          patchMock.mockRejectedValueOnce(
            new ApiError(409, { code: 'STATION_CERTIFICATE_UNKNOWN' }),
          );
          patchMock.mockResolvedValueOnce({ pendingSecurityProfile: 3 });
          renderSecurity({ securityProfile: 2, certificateSignIn: 'unknown', ...props });
          await waitFor(() => {
            expect(getMock).toHaveBeenCalledWith('/v1/stations/sta_1/certificate-install');
          });
          await waitFor(() => {
            expect(optionValues().find((o) => o.value === '3')?.disabled).toBe(false);
          });
          choose();
          await screen.findByText(/profile3\.byHand(?!Tab)/);
          fireEvent.click(screen.getByText('common.save'));
          if (!('isOnline' in props)) {
            fireEvent.click(screen.getAllByText('stations.changeProfile').at(-1) as HTMLElement);
          }
          await screen.findByText('chargerCertificates.profile3.unknown');
          fireEvent.click(screen.getByText('chargerCertificates.profile3.confirmButton'));
          await waitFor(() => {
            expect(patchMock).toHaveBeenLastCalledWith('/v1/stations/sta_1', {
              securityProfile: 3,
              confirmCertificateUnknown: true,
            });
          });
        },
      );
    });

    it('asks before it takes back a profile the charger may still use, then sends it again', async () => {
      const { ApiError } = await import('@/lib/api');
      patchMock.mockRejectedValueOnce(new ApiError(409, { code: 'CHARGER_MAY_STILL_SWITCH' }));
      patchMock.mockResolvedValueOnce({ pendingSecurityProfile: null });
      renderSecurity({ securityProfile: 2, pendingSecurityProfile: 3 });
      fireEvent.click(screen.getByText('stations.cancelProfileUpgrade'));
      fireEvent.click(await screen.findByText('chargerCertificates.profile3.confirmButton'));
      await waitFor(() => {
        expect(patchMock).toHaveBeenLastCalledWith('/v1/stations/sta_1', {
          securityProfile: 2,
          confirmMayStillSwitch: true,
        });
      });
      expect(toastMock).not.toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'destructive' }),
      );
    });
  });

  it.each([
    [
      { event: 'auth_failed', metadata: { reason: 'Invalid password' } },
      'stations.passwordRefused',
    ],
    [{ event: 'auth_failed', metadata: { reason: 'SP2 requires TLS' } }, 'stations.passwordSet'],
    [{ event: 'password_changed', metadata: null }, 'stations.passwordSet'],
  ])('tells an offline station whose password was refused: %j', async (row, badge) => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith('?source=connection&limit=1')
          ? [{ id: 'connection:1', source: 'connection', ...row }]
          : [],
        total: 0,
      }),
    );
    renderSecurity({ isOnline: false });
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        '/v1/stations/sta_1/security-logs?source=connection&limit=1',
      );
    });
    expect(await screen.findByText(badge)).toBeTruthy();
    expect(screen.queryByText('stations.passwordRefusedHint') != null).toBe(
      badge === 'stations.passwordRefused',
    );
  });

  it('disables lower profiles while the station is online', () => {
    renderSecurity({ securityProfile: 2, certificateSignIn: 'yes' });
    expect(optionValues()).toEqual([
      { value: '0', disabled: true },
      { value: '1', disabled: true },
      { value: '2', disabled: false },
      { value: '3', disabled: false },
    ]);
  });

  it('allows any profile while the station is offline (provisioning)', () => {
    renderSecurity({ securityProfile: 2, isOnline: false, certificateSignIn: 'yes' });
    expect(optionValues().every((o) => !o.disabled)).toBe(true);
  });

  it('shows a pending upgrade and cancels it by saving the current profile', async () => {
    patchMock.mockResolvedValueOnce({ pendingSecurityProfile: null });
    renderSecurity({ pendingSecurityProfile: 2 });

    expect(screen.getByText('stations.profileUpgradePending:2')).toBeTruthy();
    fireEvent.click(screen.getByText('stations.cancelProfileUpgrade'));

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/stations/sta_1', { securityProfile: 1 });
    });
  });

  it('asks an online OCPP 2.0.1 station upgrade for the network interface and sends it', async () => {
    patchMock.mockResolvedValueOnce({ pendingSecurityProfile: 2 });
    renderSecurity({ ocppProtocol: 'ocpp2.0.1' });

    fireEvent.change(screen.getByLabelText(/stations.changeProfile/), { target: { value: '2' } });
    const select = screen.getByLabelText<HTMLSelectElement>('stations.networkInterface');
    expect(select.value).toBe('Wired0');
    expect(Array.from(select.options).map((o) => o.value)).toEqual([
      'Wired0',
      'Wired1',
      'Wired2',
      'Wired3',
      'Wireless0',
      'Wireless1',
      'Wireless2',
      'Wireless3',
    ]);
    expect(screen.getByText('stations.networkInterfaceHelp')).toBeTruthy();

    fireEvent.change(select, { target: { value: 'Wireless1' } });
    fireEvent.click(screen.getByText('common.save'));
    fireEvent.click(screen.getAllByText('stations.changeProfile').at(-1) as HTMLElement);

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/stations/sta_1', {
        securityProfile: 2,
        ocppInterface: 'Wireless1',
      });
    });
  });

  it('shows no network interface for a 2.1 station or an offline 2.0.1 station', () => {
    renderSecurity();
    fireEvent.change(screen.getByLabelText(/stations.changeProfile/), { target: { value: '2' } });
    expect(screen.queryByLabelText('stations.networkInterface')).toBeNull();
    cleanup();

    renderSecurity({ ocppProtocol: 'ocpp2.0.1', isOnline: false });
    fireEvent.change(screen.getByLabelText(/stations.changeProfile/), { target: { value: '2' } });
    expect(screen.queryByLabelText('stations.networkInterface')).toBeNull();
  });

  it('rejects a password with characters OCPP does not allow', () => {
    renderSecurity();
    fireEvent.click(screen.getByText('stations.changePassword'));
    fireEvent.change(screen.getByLabelText('stations.newPassword'), {
      target: { value: 'has spaces in it 123' },
    });
    fireEvent.change(screen.getByLabelText('stations.confirmPassword'), {
      target: { value: 'has spaces in it 123' },
    });
    const saves = screen.getAllByText('stations.changePassword');
    fireEvent.click(saves[saves.length - 1] as HTMLElement);

    expect(screen.getByText('stations.passwordInvalidCharacters')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('generates a password that meets the OCPP rules', () => {
    renderSecurity();
    fireEvent.click(screen.getByText('stations.rotateCredentials'));
    const value = screen.getByLabelText<HTMLInputElement>('stations.newPassword').value;
    expect(value).toMatch(/^[a-zA-Z0-9]{20}$/);
  });

  it.each([
    ['STATION_TIMEOUT', 'stations.passwordNoAnswer'],
    ['STATION_CHANGE_UNCONFIRMED', 'stations.passwordUnconfirmed'],
  ])('says which password counts after %s', async (code, text) => {
    postMock.mockRejectedValueOnce(new ApiError(504, { code }));
    renderSecurity({ isOnline: false });
    fireEvent.click(screen.getByText('stations.changePassword'));
    for (const label of ['stations.newPassword', 'stations.confirmPassword']) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: 'abcdefghijKLMNOP1234' } });
    }
    fireEvent.click(screen.getAllByText('stations.changePassword').at(-1) as HTMLElement);
    await screen.findByText(text);
  });

  it('says that the new password is in use when only the profile was refused', async () => {
    patchMock.mockRejectedValueOnce(
      new ApiError(502, {
        code: 'STATION_SECURITY_CHANGE_REJECTED',
        details: { passwordChanged: 1 },
      }),
    );
    renderSecurity({ securityProfile: 0, hasPassword: false, isOnline: false });
    fireEvent.change(screen.getByLabelText(/stations.changeProfile/), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('stations.password'), {
      target: { value: 'abcdefghijKLMNOP1234' },
    });
    fireEvent.change(screen.getByLabelText('stations.confirmPassword'), {
      target: { value: 'abcdefghijKLMNOP1234' },
    });
    fireEvent.click(screen.getByText('stations.savePassword'));
    await screen.findByText('stations.newPasswordInUse');
  });

  it('filters the security event log by severity', async () => {
    renderSecurity();
    const severity = screen.getByLabelText<HTMLSelectElement>('common.severity');
    expect(Array.from(severity.options).map((o) => o.value)).toEqual([
      '',
      'critical',
      'high',
      'medium',
      'low',
      'info',
    ]);

    fireEvent.change(severity, { target: { value: 'critical' } });
    await waitFor(() => {
      expect(getMock.mock.calls.some(([url]) => url.includes('severity=critical'))).toBe(true);
    });

    // Connection rows have no severity: picking that source clears and disables the filter.
    fireEvent.change(screen.getByLabelText('stations.securityLogSource'), {
      target: { value: 'connection' },
    });
    expect(severity.value).toBe('');
    expect(severity.disabled).toBe(true);
  });

  it('hides the security event filters without securityEvents:read and says why', () => {
    useAuth.setState({ permissions: ['stations:write'] });
    renderSecurity();
    expect(screen.queryByLabelText('common.severity')).toBeNull();
    expect(screen.queryByLabelText('stations.securityLogSource')).toBeNull();
    expect(screen.getByTestId('security-events-hidden').textContent).toBe(
      'stations.securityEventsHidden',
    );
  });

  it('expands a log row to formatted JSON and collapses it again', async () => {
    const metadata = { techInfo: 'lid sensor tripped' };
    getMock.mockResolvedValue({
      data: [
        {
          id: 'security:5',
          source: 'security',
          event: 'TamperDetectionActivated',
          severity: 'critical',
          remoteAddress: null,
          metadata,
          createdAt: '2026-10-15T10:00:00Z',
        },
        {
          id: 'connection:1',
          source: 'connection',
          event: 'connected',
          severity: null,
          remoteAddress: null,
          metadata: null,
          createdAt: '2026-10-15T09:00:00Z',
        },
      ],
      total: 2,
    });
    renderSecurity();

    const toggle = await screen.findByRole('button', { name: JSON.stringify(metadata) });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // A row without details has no toggle.
    expect(screen.getByTestId('security-log-row-connection:1').querySelector('button')).toBeNull();

    fireEvent.click(screen.getByTestId('security-log-row-security:5'));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const detail = screen.getByTestId('json-detail');
    expect(detail.querySelector('code')?.textContent).toBe(JSON.stringify(metadata, null, 2));
    expect(detail.querySelector('[data-testid="copy-button"]')).not.toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('json-detail')).toBeNull();
  });

  it('shows event labels, and filters by a label, an OCPP name and a vendor name', async () => {
    const row = (id: string, source: string, event: string): Record<string, unknown> => ({
      id: `${source}:${id}`,
      source,
      event,
      severity: null,
      remoteAddress: null,
      metadata: null,
      createdAt: '2026-10-15T10:00:00Z',
    });
    getMock.mockResolvedValue({
      data: [
        row('1', 'security', 'StartupOfTheDevice'),
        row('2', 'connection', 'security_profile_upgraded'),
        row('3', 'security', 'DoorSensorOpen'),
      ],
      total: 3,
    });
    renderSecurity();

    // The stored name stays on the badge for the station manual.
    const badge = await screen.findByText('simulate.securityEvents.StartupOfTheDevice');
    fireEvent.mouseEnter(badge.parentElement as HTMLElement);
    expect(screen.getByRole('tooltip').textContent).toBe('StartupOfTheDevice');
    fireEvent.mouseLeave(badge.parentElement as HTMLElement);
    expect(screen.getByText('stations.connectionEvents.security_profile_upgraded')).toBeTruthy();
    expect(screen.getByText('Door Sensor Open')).toBeTruthy();

    const filter = screen.getByLabelText('stations.eventType');
    const sent = async (text: string, event: string): Promise<void> => {
      fireEvent.change(filter, { target: { value: text } });
      await waitFor(() => {
        const url = getMock.mock.calls.at(-1)?.[0] ?? '';
        expect(new URLSearchParams(url.split('?')[1]).get('event')).toBe(event);
      });
    };
    await sent('stations.connectionEvents.security_profile_upgraded', 'security_profile_upgraded');
    await sent('startupofthedevice', 'StartupOfTheDevice');
    await sent('Door Sensor Open', 'DoorSensorOpen');

    // Typing part of a label suggests the event with both names.
    fireEvent.change(filter, { target: { value: 'ResetOr' } });
    fireEvent.click(
      screen.getByRole('option', {
        name: 'simulate.securityEvents.ResetOrReboot · ResetOrReboot',
      }),
    );
    await sent((filter as HTMLInputElement).value, 'ResetOrReboot');
  });

  it('labels the connection events of the source filter', () => {
    renderSecurity();
    fireEvent.change(screen.getByLabelText('stations.securityLogSource'), {
      target: { value: 'connection' },
    });
    const select = screen.getByLabelText<HTMLSelectElement>('stations.eventType');
    expect(Array.from(select.options).map((option) => option.text)).toContain(
      'stations.connectionEvents.auth_failed',
    );
  });

  function logRow(n: number): Record<string, unknown> {
    return {
      id: `connection:${String(n)}`,
      source: 'connection',
      event: 'connected',
      severity: null,
      remoteAddress: '10.0.0.1',
      metadata: null,
      createdAt: '2026-10-15T09:00:00Z',
    };
  }

  it('pages the log with the shared Pagination and fetches the next page', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/security-logs')
          ? { data: Array.from({ length: 50 }, (_, i) => logRow(i)), total: 120 }
          : { data: [], total: 0 },
      ),
    );
    renderSecurity();

    await screen.findByTestId('security-log-row-connection:0');
    expect(screen.getByText('common.pageOf')).toBeTruthy();
    expect(getMock.mock.calls.some(([url]) => url.includes('page=1&limit=10'))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
    await waitFor(() => {
      expect(getMock.mock.calls.some(([url]) => url.includes('page=2&limit=10'))).toBe(true);
    });

    // A filter change goes back to page 1.
    fireEvent.change(screen.getByLabelText('stations.securityLogSource'), {
      target: { value: 'security' },
    });
    await waitFor(() => {
      expect(getMock.mock.calls.at(-1)?.[0]).toContain('page=1&limit=10&source=security');
    });
  });

  it('hides the Pagination when the log fits on one page', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/security-logs') ? { data: [logRow(1)], total: 1 } : { data: [], total: 0 },
      ),
    );
    renderSecurity();
    await screen.findByTestId('security-log-row-connection:1');
    expect(screen.queryByText('common.pageOf')).toBeNull();
  });

  it('renders the log through the shared table with its states inside it', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/security-logs') ? { data: [logRow(1)], total: 1 } : { data: [], total: 0 },
      ),
    );
    renderSecurity();
    const row = await screen.findByTestId('security-log-row-connection:1');
    // The shared TableRow and TableCell classes, inside the shared Table scroll wrapper.
    expect(row.className).toContain('hover:bg-muted/50');
    expect(row.querySelector('td')?.className).toContain('p-4');
    expect(row.closest('table')?.parentElement?.className).toContain('overflow-auto');
    const headers = Array.from(row.closest('table')?.querySelectorAll('th') ?? []);
    expect(headers.map((h) => h.textContent)).toEqual([
      'common.timestamp',
      'common.source',
      'stations.eventType',
      'common.severity',
      'stations.remoteAddress',
      'common.details',
    ]);
  });

  it('shows the empty state as a row of the table', async () => {
    renderSecurity();
    const empty = await screen.findByText('stations.noSecurityLogs');
    expect(empty.closest('td')?.getAttribute('colspan')).toBe('6');
  });

  it('gives From and To two of the four filter columns from lg', () => {
    renderSecurity();
    const grid = document.getElementById('security-logs-source')?.closest('.grid');
    expect(grid?.className).toContain('lg:grid-cols-4');
    for (const id of ['security-logs-from', 'security-logs-to']) {
      const field = document.getElementById(id)?.closest('.space-y-1');
      expect(field?.className).toContain('lg:col-span-2');
      expect(field?.className).toContain('min-w-0');
    }
  });
});

describe('StationSecurity permissions', () => {
  it.each([
    [502, 'STATION_SECURITY_CHANGE_REJECTED', 'stations.passwordRejected'],
    [504, 'STATION_TIMEOUT', 'stations.passwordNoAnswer'],
  ])(
    'keeps the form open and says what became of the password: %i %s',
    async (status, code, text) => {
      postMock.mockRejectedValue(new ApiError(status, { error: 'x', code }));
      renderSecurity({ isOnline: false });
      fireEvent.click(screen.getByText('stations.changePassword'));
      for (const label of ['stations.newPassword', 'stations.confirmPassword']) {
        fireEvent.change(screen.getByLabelText(label), { target: { value: 'QA-1234567-12345' } });
      }
      const buttons = screen.getAllByRole('button', { name: 'stations.changePassword' });
      fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
      expect(await screen.findByText(text)).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>('stations.newPassword').value).toBe(
        'QA-1234567-12345',
      );
      expect(toastMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    [502, 'STATION_SECURITY_CHANGE_REJECTED', true],
    [504, 'STATION_TIMEOUT', false],
  ])(
    'names the CA certificate for a refused change to TLS only: %i %s',
    async (status, code, hint) => {
      patchMock.mockRejectedValue(new ApiError(status, { error: 'refused', code }));
      renderSecurity({ ocppProtocol: 'ocpp2.0.1' });
      fireEvent.change(screen.getByLabelText(/stations.changeProfile/), { target: { value: '2' } });
      fireEvent.click(screen.getByText('common.save'));
      fireEvent.click(screen.getAllByText('stations.changeProfile').at(-1) as HTMLElement);
      expect(await screen.findByText('refused')).toBeTruthy();
      expect(screen.queryByText('stations.tlsNeedsCertificate') != null).toBe(hint);
    },
  );

  it('explains no control a person without the permission does not have', () => {
    useAuth.setState({ permissions: ['stations:read'] });
    renderSecurity({ securityProfile: 2 });
    expect(screen.queryByText('stations.lowerProfileHint')).toBeNull();
    expect(screen.queryByText('stations.rotateHelpText')).toBeNull();
  });

  it('hides the profile change and its cancel without settings.stationConfig:write', () => {
    useAuth.setState({ permissions: ['stations:write'] });
    renderSecurity({ pendingSecurityProfile: 2 });
    expect(screen.queryByLabelText(/stations.changeProfile/)).toBeNull();
    expect(screen.queryByText('stations.cancelProfileUpgrade')).toBeNull();
  });

  it('keeps change and rotate password with stations:write alone', () => {
    useAuth.setState({ permissions: ['stations:write'] });
    renderSecurity();
    expect(screen.getByText('stations.changePassword')).toBeTruthy();
    expect(screen.getByText('stations.rotateCredentials')).toBeTruthy();
  });
});

it.each([
  [['certificates:read'], true],
  [[], false],
])('names the Certificates tab only to a person who has it: %j', (permissions, named) => {
  useAuth.setState({ permissions });
  renderSecurity({ securityProfile: 3 });
  const text = screen.getByText(/stations\.sp3CertNote/).textContent;
  expect(text.includes('stations.sp3CertTab')).toBe(named);
});

it('names no OCPP command in the questions, since 1.6 and 2.1 stations get different ones', () => {
  for (const [language, texts] of Object.entries({ en, de, es, zh, zhTW })) {
    for (const key of [
      'rotateCredentialsConfirm',
      'changePasswordConfirm',
      'profileChangeOcppOnline',
      'changePasswordOcppOnline',
    ] as const) {
      expect(texts.stations[key], `${language} ${key}`).not.toMatch(/SetVariables|Configuration/);
    }
  }
});
