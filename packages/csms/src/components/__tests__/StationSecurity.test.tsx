// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, patchMock, postMock, toastMock } = vi.hoisted(() => {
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

vi.mock('@/lib/api', () => ({
  api: {
    get: getMock,
    patch: patchMock,
    post: postMock,
  },
}));

vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { useAuth } from '@/lib/auth';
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
        isOnline
        timezone="UTC"
        ocppProtocol="ocpp2.1"
        {...overrides}
      />
    </QueryClientProvider>,
  );
}

const optionValues = (): { value: string; disabled: boolean }[] =>
  Array.from(screen.getByLabelText<HTMLSelectElement>(/stations.changeProfile/).options).map(
    (o) => ({ value: o.value, disabled: o.disabled }),
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  getMock.mockResolvedValue({ data: [], total: 0 });
});

describe('StationSecurity', () => {
  it('lets an OCPP 1.6 station change its profile over OCPP (profiles 0-2)', () => {
    renderSecurity({ ocppProtocol: 'ocpp1.6' });
    expect(optionValues().map((o) => o.value)).toEqual(['0', '1', '2']);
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
    renderSecurity({ securityProfile: 2 });
    expect(optionValues()).toEqual([
      { value: '0', disabled: true },
      { value: '1', disabled: true },
      { value: '2', disabled: false },
      { value: '3', disabled: false },
    ]);
  });

  it('allows any profile while the station is offline (provisioning)', () => {
    renderSecurity({ securityProfile: 2, isOnline: false });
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
