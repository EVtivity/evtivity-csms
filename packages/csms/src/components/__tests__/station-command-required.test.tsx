// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return { apiMock: { get: vi.fn(), post: vi.fn() } };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  Trans: () => null,
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/components/DriverTokenPicker', () => ({
  DriverTokenPicker: ({ onPick }: { onPick: (idToken: string, type: string) => void }) => (
    <button
      type="button"
      onClick={() => {
        onPick('WDB123', 'VIN');
      }}
    >
      pick-vin
    </button>
  ),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { permissionCatalog } from '@evtivity/lib/permissions';
import { ocppRequestSchemaPath, schemaToCommandDef } from '@evtivity/lib/ocpp-command-schema';
import type { OcppCommandVersion, OcppRequestSchema } from '@evtivity/lib/ocpp-command-schema';
import { useAuth } from '@/lib/auth';
import { StationCommands } from '../StationCommands';

const SCHEMAS = import.meta.glob<string>('../../../../../schemas/ocpp-*/*.json', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The real schema of the station's version, as the API serves it. */
function serveSchemas(): void {
  apiMock.get.mockImplementation((url: string) => {
    const match = /commands\/(v16|v21)\/(\w+)\/schema(\?protocol=ocpp2\.0\.1)?$/.exec(url);
    if (match == null) return Promise.resolve({ data: [], total: 0 });
    const version: OcppCommandVersion =
      match[1] === 'v16' ? 'ocpp1.6' : match[3] != null ? 'ocpp2.0.1' : 'ocpp2.1';
    const action = match[2] as string;
    const schema = JSON.parse(
      SCHEMAS[`../../../../../schemas/${ocppRequestSchemaPath(version, action)}`] as string,
    ) as OcppRequestSchema;
    return Promise.resolve(schemaToCommandDef(action, version, schema));
  });
}

beforeEach(() => {
  useAuth.setState({ permissions: permissionCatalog.defaultsFor('admin') });
  serveSchemas();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openCommand(protocol: string, label: string): Promise<HTMLElement> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StationCommands stationId="CS-1" ocppProtocol={protocol} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: label }));
  const dialog = screen.getByRole('dialog');
  await waitFor(() => {
    expect(within(dialog).getByRole('button', { name: 'common.send' })).toHaveProperty(
      'disabled',
      false,
    );
  });
  return dialog;
}

function send(dialog: HTMLElement): void {
  fireEvent.click(within(dialog).getByRole('button', { name: 'common.send' }));
}

describe('quick commands need the fields their OCPP schema requires', () => {
  it.each(['ocpp2.1', 'ocpp2.0.1', 'ocpp1.6'])(
    'does not send a session start without an ID token (%s)',
    async (protocol) => {
      const dialog = await openCommand(protocol, 'commands.startSession');
      send(dialog);
      expect(within(dialog).getByText('validation.required')).toBeTruthy();
      expect(apiMock.post).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['ocpp1.6', '#cmd16-fw-url-error'],
    ['ocpp2.1', '#cmd-fw-url-error'],
  ])('shows a firmware URL no station can download from (%s)', async (protocol, error) => {
    const dialog = await openCommand(protocol, 'commands.updateFirmware');
    fireEvent.change(within(dialog).getByLabelText(/commands\.firmwareLocationUrl/), {
      target: { value: 'file:///fw.bin' },
    });
    send(dialog);
    expect(dialog.querySelector(error)?.textContent).toBe('validation.firmwareUrl');
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('shows what is wrong with Retries and Retry Interval (1.6)', async () => {
    const dialog = await openCommand('ocpp1.6', 'commands.updateFirmware');
    fireEvent.change(within(dialog).getByLabelText(/commands\.firmwareLocationUrl/), {
      target: { value: 'https://files.test/fw.bin' },
    });
    for (const label of ['commands.retries', 'commands.retryInterval']) {
      fireEvent.change(within(dialog).getByLabelText(label), { target: { value: '1.5' } });
    }
    const errors = (): number =>
      dialog.querySelectorAll('#cmd16-fw-retries-error, #cmd16-fw-retry-interval-error').length;
    expect(errors()).toBe(0);
    send(dialog);
    expect(errors()).toBe(2);
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it.each([
    ['ocpp1.6', 'commands.changeConfiguration', '#cmd16-change-config-value-error', 501],
    ['ocpp2.1', 'commands.setVariables', '#cmd-set-var-value-error', 2501],
  ])('shows that a value is too long (%s)', async (protocol, command, error, length) => {
    const dialog = await openCommand(protocol, command);
    fireEvent.change(within(dialog).getByLabelText(/^commands\.(configValue|value)$/), {
      target: { value: 'x'.repeat(length) },
    });
    send(dialog);
    expect(dialog.querySelector(error)?.textContent).toMatch(/^validation\./);
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('does not send an unlock without the EVSE and connector (2.1)', async () => {
    const dialog = await openCommand('ocpp2.1', 'commands.unlockConnector');
    send(dialog);
    expect(within(dialog).getAllByText('validation.required')).toHaveLength(2);
    fireEvent.change(within(dialog).getByLabelText(/commands\.evseId/), { target: { value: '1' } });
    fireEvent.change(within(dialog).getByLabelText(/commands\.connectorId/), {
      target: { value: '1' },
    });
    apiMock.post.mockResolvedValue({
      status: 'accepted',
      response: { status: 'UnknownConnector' },
    });
    send(dialog);
    expect(await within(dialog).findByText('commands.result.unknownConnector')).toBeTruthy();
    expect(apiMock.post).toHaveBeenCalledWith('/v1/ocpp/commands/v21/UnlockConnector', {
      stationId: 'CS-1',
      evseId: 1,
      connectorId: 1,
    });
    // The JSON waits behind Details, and the API's own `accepted` is not in it.
    expect(within(dialog).queryByTestId('command-result-json')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.details' }));
    expect(within(dialog).getByTestId('command-result-json').textContent).not.toContain('accepted');
  });

  it.each([
    ['Immediate', 'commands.confirmDescription'],
    ['OnIdle', 'commands.confirmWhenIdle'],
  ])('asks before a reset of the type %s when it takes effect', async (type, question) => {
    const dialog = await openCommand('ocpp2.1', 'commands.reset');
    fireEvent.change(within(dialog).getByLabelText('commands.type'), { target: { value: type } });
    send(dialog);
    expect(screen.getByText(question)).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('never takes the whole OCPP 1.6 station out of service by an empty connector', async () => {
    const dialog = await openCommand('ocpp1.6', 'commands.changeAvailability');
    send(dialog);
    expect(within(dialog).getByText('validation.required')).toBeTruthy();

    // The whole station is a choice of its own (connector 0).
    fireEvent.change(within(dialog).getByLabelText('commands.appliesTo'), {
      target: { value: 'station' },
    });
    expect(within(dialog).queryByLabelText(/commands\.connectorId/)).toBeNull();
    apiMock.post.mockResolvedValue({ status: 'accepted', response: { status: 'Accepted' } });
    send(dialog);
    const confirm = screen.getByText('commands.confirmDescription').closest('[role="dialog"]');
    fireEvent.click(within(confirm as HTMLElement).getByRole('button', { name: 'common.send' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/ocpp/commands/v16/ChangeAvailability', {
        stationId: 'CS-1',
        connectorId: 0,
        type: 'Operative',
      });
    });
  });

  it('names the token type that the OCPP version of the station does not know', async () => {
    const dialog = await openCommand('ocpp2.0.1', 'commands.startSession');
    // The driver search picks a vehicle id, a type OCPP 2.1 added.
    fireEvent.click(within(dialog).getByRole('button', { name: 'pick-vin' }));
    const type = within(dialog).getByLabelText<HTMLSelectElement>(/commands\.tokenType/);
    expect(type.value).toBe('VIN');
    send(dialog);
    expect(document.getElementById('token-type-select-error')?.textContent).toBe(
      'validation.invalidValue',
    );
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('sends a session without authorization with an empty token (2.1)', async () => {
    const dialog = await openCommand('ocpp2.1', 'commands.startSession');
    fireEvent.change(within(dialog).getByLabelText(/commands\.tokenType/), {
      target: { value: 'NoAuthorization' },
    });
    apiMock.post.mockResolvedValue({ status: 'accepted', response: { status: 'Accepted' } });
    send(dialog);
    expect(await within(dialog).findByText('commands.result.accepted')).toBeTruthy();
  });

  it('shows the plain title with the OCPP name beside it', async () => {
    const dialog = await openCommand('ocpp1.6', 'commands.startSession');
    expect(within(dialog).getByRole('heading').textContent).toBe(
      'commands.startSession RemoteStartTransaction',
    );
  });
});
