// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Simulate tab: the High Temperature fault and the Security Event dialog
// (the OCPP list of the station version grouped by severity, the vendor tamper
// types, the optional tech info) send the simulator actions.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { postMock, getMock, toastMock } = vi.hoisted(() => ({
  toastMock: vi.fn(),
  postMock: vi.fn<(path: string, body: unknown) => Promise<unknown>>(() =>
    Promise.resolve({ commandId: 'c1' }),
  ),
  getMock: vi.fn<(path: string) => Promise<unknown>>(() => Promise.resolve({ data: [], total: 0 })),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    // An error code key reads as translated text, as in a real locale.
    t: (key: string, opts?: Record<string, unknown>) =>
      key.startsWith('errors.')
        ? `translated ${key}`
        : opts != null && 'type' in opts
          ? `${key}:${String(opts['type'])}`
          : key,
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { post: postMock, get: getMock },
}));
vi.mock('@/components/DriverTokenPicker', () => ({
  DriverTokenPicker: ({ onPick }: { onPick: (v: string) => void }) => (
    <button
      type="button"
      onClick={() => {
        onPick('SIMTEST-0007');
      }}
    >
      simulate.pickDriverCard
    </button>
  ),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { StationSimulate } from '../StationSimulate';

function renderTab(ocppProtocol: string, isOnline = true, status = 'available'): void {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StationSimulate
        stationId="CS-1"
        evseIds={[1]}
        evses={[{ evseId: 1, connectors: [{ status }] }]}
        isOnline={isOnline}
        ocppProtocol={ocppProtocol}
      />
    </QueryClientProvider>,
  );
}

function openEventDialog(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'simulate.sendSecurityEvent' }));
  return screen.getByRole('dialog');
}

afterEach(() => {
  cleanup();
  postMock.mockClear();
  toastMock.mockClear();
  postMock.mockImplementation(() => Promise.resolve({ commandId: 'c1' }));
  getMock.mockReset();
  getMock.mockImplementation(() => Promise.resolve({ data: [], total: 0 }));
});

function tokenRows(hasActiveSession: boolean): void {
  getMock.mockImplementation(() =>
    Promise.resolve({ data: [{ idToken: 'CARD-1', hasActiveSession }], total: 1 }),
  );
}

function enterToken(value: string): void {
  fireEvent.change(screen.getByLabelText('simulate.idToken'), { target: { value } });
}

describe('StationSimulate', () => {
  it.each([
    ['authorize', 'available'],
    ['startCharging', 'occupied'],
  ])(
    'refuses %s with an RFID card that is already charging and sends nothing',
    async (action, status) => {
      tokenRows(true);
      renderTab('ocpp2.1', true, status);
      enterToken('CARD-1');
      fireEvent.click(screen.getByRole('button', { name: `simulate.${action}` }));
      expect(await screen.findByText('simulate.tokenAlreadyCharging')).toBeDefined();
      expect(getMock).toHaveBeenCalledWith('/v1/tokens?search=CARD-1&limit=10');
      expect(postMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['9', 'simulate.evseUnknown'],
    ['0', 'validation.wholeNumberRange'],
    ['', 'validation.required'],
  ])('refuses the EVSE ID "%s" and sends nothing', async (value, message) => {
    renderTab('ocpp2.1');
    fireEvent.change(screen.getByLabelText('simulate.evseId'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'simulate.plugIn' }));
    expect(await screen.findByText(message)).toBeDefined();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('sends Start Charging with an RFID card that has no active session', async () => {
    tokenRows(false);
    renderTab('ocpp2.1', true, 'occupied');
    enterToken('CARD-1');
    fireEvent.click(screen.getByRole('button', { name: 'simulate.startCharging' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/css/actions/startCharging', {
        stationId: 'CS-1',
        evseId: 1,
        idToken: 'CARD-1',
        tokenType: 'ISO14443',
      });
    });
    expect(screen.queryByText('simulate.tokenAlreadyCharging')).toBeNull();
  });

  it('still sends Plug In while the entered RFID card is charging elsewhere', async () => {
    tokenRows(true);
    renderTab('ocpp2.1');
    enterToken('CARD-1');
    fireEvent.click(screen.getByRole('button', { name: 'simulate.plugIn' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/css/actions/plugIn', {
        stationId: 'CS-1',
        evseId: 1,
      });
    });
    expect(getMock).not.toHaveBeenCalled();
  });

  it('sends the car charge limits with Plug In', async () => {
    renderTab('ocpp2.1');
    fireEvent.change(screen.getByLabelText('simulate.carAcLimit'), { target: { value: '16' } });
    fireEvent.change(screen.getByLabelText('simulate.carDcLimit'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'simulate.plugIn' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/css/actions/plugIn', {
        stationId: 'CS-1',
        evseId: 1,
        ev: { maxAcCurrentA: 16, maxDcPowerKw: 50 },
      });
    });
  });

  it('fills the ID Token field with the card picked in the driver search', () => {
    renderTab('ocpp2.1');
    fireEvent.click(screen.getByRole('button', { name: 'simulate.pickDriverCard' }));
    expect(screen.getByLabelText<HTMLInputElement>('simulate.idToken').value).toBe('SIMTEST-0007');
  });

  it('refuses Plug In with a car limit out of range', () => {
    renderTab('ocpp2.1');
    fireEvent.change(screen.getByLabelText('simulate.carAcLimit'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'simulate.plugIn' }));
    expect(screen.getByText(/simulate.carLimitRange/)).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('shows the ID token help under the field and tops the field row', () => {
    renderTab('ocpp2.1');
    const input = screen.getByLabelText('simulate.idToken');
    const help = screen.getByText('simulate.tokenUsedBy');
    expect(input.getAttribute('aria-describedby')).toBe(help.id);
    expect(input.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const row = help.parentElement?.parentElement;
    expect(row?.className).toContain('items-start');
  });

  it('sends the High Temperature fault', async () => {
    renderTab('ocpp2.1');
    fireEvent.change(screen.getByLabelText('simulate.faultType'), {
      target: { value: 'HighTemperature' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'simulate.injectFault' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/css/actions/injectFault', {
        stationId: 'CS-1',
        evseId: 1,
        errorCode: 'HighTemperature',
        mode: 'end',
      });
    });
  });

  it('shows only the Send Security Event button on the tab until it is clicked', () => {
    renderTab('ocpp2.1');
    expect(screen.queryByLabelText('simulate.securityEventType')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    const dialog = openEventDialog();
    expect(within(dialog).getByText('simulate.securityEventDescription')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'common.cancel' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'common.send' })).toBeTruthy();
  });

  it('groups the 2.x security events by severity with plain titles and the vendor types', () => {
    renderTab('ocpp2.1');
    openEventDialog();
    const select = screen.getByLabelText<HTMLSelectElement>('simulate.securityEventType');
    const groups = Array.from(select.querySelectorAll('optgroup')).map((g) => g.label);
    expect(groups).toEqual([
      'severity.critical',
      'severity.high',
      'severity.medium',
      'severity.low',
      'severity.info',
    ]);
    const critical = select.querySelector('optgroup') as HTMLOptGroupElement;
    const values = Array.from(critical.querySelectorAll('option')).map((o) => o.value);
    expect(values).toEqual(expect.arrayContaining(['TamperDetectionActivated', 'TiltDetected']));
    expect(
      within(critical).getByText('simulate.securityEvents.TamperDetectionActivated'),
    ).toBeTruthy();
    expect(Array.from(select.options).map((o) => o.value)).toContain('InvalidCsmsCertificate');
    expect(Array.from(select.options)).toHaveLength(23);
  });

  it('offers the 1.6 whitepaper names to a 1.6 station', () => {
    renderTab('ocpp1.6');
    openEventDialog();
    const values = Array.from(
      screen.getByLabelText<HTMLSelectElement>('simulate.securityEventType').options,
    ).map((o) => o.value);
    expect(values).toContain('InvalidCentralSystemCertificate');
    expect(values).not.toContain('InvalidCsmsCertificate');
    expect(values).toContain('MaintenanceLoginAccepted');
    expect(values).toHaveLength(23);
  });

  it('sends the chosen security event with its tech info and closes the dialog', async () => {
    renderTab('ocpp2.0.1');
    const dialog = openEventDialog();
    fireEvent.change(screen.getByLabelText('simulate.securityEventType'), {
      target: { value: 'TiltDetected' },
    });
    expect(screen.getByText('simulate.securityEventOcppType:TiltDetected')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('simulate.securityEventTechInfo'), {
      target: { value: ' tilt 35 degrees ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.send' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/css/actions/securityEvent', {
        stationId: 'CS-1',
        type: 'TiltDetected',
        techInfo: 'tilt 35 degrees',
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('keeps the dialog open and shows the error inside it when the send fails', async () => {
    postMock.mockImplementation(() =>
      Promise.reject(
        new ApiError(400, { error: 'Station not running', code: 'CSS_ACTION_REJECTED' }),
      ),
    );
    renderTab('ocpp2.1');
    const dialog = openEventDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.send' }));
    await waitFor(() => {
      expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain(
        'Station not running',
      );
    });
  });

  it('sends no tech info when it is empty, and nothing while the station is offline', async () => {
    renderTab('ocpp2.1');
    const dialog = openEventDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.send' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/css/actions/securityEvent', {
        stationId: 'CS-1',
        type: 'TamperDetectionActivated',
      });
    });
    cleanup();
    renderTab('ocpp2.1', false);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'simulate.sendSecurityEvent' })
        .disabled,
    ).toBe(true);
  });

  it('offers Come Online on an offline station and shows the translated refusal', async () => {
    postMock.mockImplementation(() =>
      Promise.reject(
        new ApiError(409, {
          error: 'This simulator uses security profile 3 and has no client certificate',
          code: 'SIMULATOR_CLIENT_CERTIFICATE_REQUIRED',
        }),
      ),
    );
    renderTab('ocpp2.1', false);
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'simulate.comeOnline' });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'simulate.comeOnline: translated errors.SIMULATOR_CLIENT_CERTIFICATE_REQUIRED',
        variant: 'destructive',
      });
    });
    expect(postMock).toHaveBeenCalledWith('/v1/css/actions/comeOnline', { stationId: 'CS-1' });
  });

  it.each([
    [true, false],
    [false, true],
  ])(
    'warns of an unknown token only when no vehicle holds it (known: %s)',
    async (known, warns) => {
      getMock.mockImplementation((path) =>
        Promise.resolve(path.startsWith('/v1/vehicles/') ? { known } : { data: [], total: 0 }),
      );
      renderTab('ocpp2.1', true, 'occupied');
      enterToken('VID:92D50A693F80');
      fireEvent.click(screen.getByRole('button', { name: 'simulate.startCharging' }));
      await waitFor(() => {
        expect(postMock).toHaveBeenCalled();
      });
      expect(getMock).toHaveBeenCalledWith('/v1/vehicles/known-id?value=VID%3A92D50A693F80');
      expect(toastMock.mock.calls.flat()).toEqual(
        warns
          ? expect.arrayContaining([{ title: 'simulate.tokenNotFound' }])
          : expect.not.arrayContaining([{ title: 'simulate.tokenNotFound' }]),
      );
    },
  );
});
