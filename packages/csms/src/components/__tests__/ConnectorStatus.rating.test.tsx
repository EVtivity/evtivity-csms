// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { patchMock, postMock } = vi.hoisted(() => ({ patchMock: vi.fn(), postMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: { value?: string | number }) =>
      opts?.value != null ? `${key} ${String(opts.value)}` : key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: vi.fn(), post: postMock, patch: patchMock, delete: vi.fn() },
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/ocpp-command-access', () => ({ useCanSendOcppCommand: () => () => true }));

import { ConnectorStatus } from '../charts/ConnectorStatus';
import { ApiError } from '@/lib/api';
import { ratingField } from '@/lib/connector-rating';

const EVSES = [
  {
    evseId: 1,
    status: 'available',
    connectors: [
      {
        connectorId: 1,
        connectorType: 'Type2',
        maxPowerKw: 7.4,
        maxCurrentAmps: 31.5,
        status: 'available',
        isIdling: false,
      },
    ],
  },
];

function renderTab(connector: Record<string, unknown> = {}): void {
  const data = EVSES.map((evse) => ({
    ...evse,
    connectors: evse.connectors.map((c) => ({ ...c, ...connector })),
  }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ConnectorStatus
        data={data as never}
        stationId="sta_1"
        stationOcppId="CS-0001"
        ocppProtocol="ocpp2.1"
        isOnline
        isSimulator={false}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ConnectorStatus decimal ratings', () => {
  it('shows a decimal power and current', () => {
    renderTab();
    expect(screen.getByText('charts.powerValue 7.4')).toBeTruthy();
    expect(screen.getByText('charts.currentValue 31.5')).toBeTruthy();
  });

  it('edits an EVSE with decimal power and current', async () => {
    patchMock.mockResolvedValue({ evseId: 1, connectors: [] });
    renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'stations.evseActions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'stations.editEvse' }));
    const power = await screen.findByLabelText('stations.maxPower');
    const current = screen.getByLabelText('stations.maxCurrent');
    expect((power as HTMLInputElement).value).toBe('7.4');
    expect((current as HTMLInputElement).value).toBe('31.5');
    fireEvent.change(power, { target: { value: '11.5' } });
    fireEvent.change(current, { target: { value: '16.5' } });
    fireEvent.submit(power.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/stations/sta_1/evses/1', {
        // Only the edited values: the type another user changed meanwhile stays.
        connectors: [{ connectorId: 1, maxPowerKw: 11.5, maxCurrentAmps: 16.5 }],
      });
    });
  });
});

describe('ConnectorStatus emptied and other values', () => {
  it('clears an emptied maximum current and saves the type Other', async () => {
    patchMock.mockResolvedValue({ evseId: 1, connectors: [] });
    renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'stations.evseActions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'stations.editEvse' }));
    const current = await screen.findByLabelText('stations.maxCurrent');
    fireEvent.change(current, { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('stations.connectorType'), {
      target: { value: 'Unknown' },
    });
    fireEvent.submit(current.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/stations/sta_1/evses/1', {
        connectors: [{ connectorId: 1, connectorType: 'Unknown', maxCurrentAmps: null }],
      });
    });
  });
});

describe('ConnectorStatus maximum current a load budget needs', () => {
  it('shows the refusal at the emptied field until it is filled again', async () => {
    patchMock.mockRejectedValue(
      new ApiError(400, {
        error: 'refused',
        code: 'UNIT_BUDGET_NEEDS_CONNECTOR_RATING',
        details: { connectorId: 1, field: 'maxCurrentAmps' },
      }),
    );
    renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'stations.evseActions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'stations.editEvse' }));
    const current = await screen.findByLabelText<HTMLInputElement>('stations.maxCurrent');
    fireEvent.change(current, { target: { value: '' } });
    fireEvent.submit(current.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(document.getElementById('edit-current-0-error')?.textContent).toContain('refused');
    });
    expect(current.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(current, { target: { value: '32' } });
    expect(document.getElementById('edit-current-0-error')).toBeNull();
  });
});

describe('ConnectorStatus a connector without ratings', () => {
  const NONE = { maxPowerKw: null, maxCurrentAmps: null };
  const edit = async (connector: Record<string, unknown>) => {
    patchMock.mockResolvedValue({ evseId: 1, connectors: [] });
    renderTab(connector);
    fireEvent.click(screen.getByRole('button', { name: 'stations.evseActions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'stations.editEvse' }));
    const current = await screen.findByLabelText<HTMLInputElement>('stations.maxCurrent');
    return {
      current,
      power: screen.getByLabelText<HTMLInputElement>('stations.maxPower'),
      save: () => fireEvent.submit(current.closest('form') as HTMLFormElement),
      message: () => document.getElementById('edit-power-0-error')?.textContent ?? '',
    };
  };

  it('asks for a power or a current, and takes the current alone', async () => {
    const form = await edit(NONE);
    form.save();
    expect(form.message()).toContain('errors.CONNECTOR_RATING_REQUIRED');
    expect(form.power.getAttribute('aria-invalid')).toBe('true');
    expect(patchMock).not.toHaveBeenCalled();
    fireEvent.change(form.current, { target: { value: '32' } });
    expect(form.message()).toBe('');
    form.save();
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/stations/sta_1/evses/1', {
        connectors: [{ connectorId: 1, maxCurrentAmps: 32 }],
      });
    });
  });

  it('asks for the power where it decides AC or DC, and where one was stored', async () => {
    for (const [connector, clear] of [
      [{ ...NONE, connectorType: 'NACS', maxCurrentAmps: 32 }, false],
      [{}, true],
    ] as const) {
      const form = await edit(connector);
      if (clear) fireEvent.change(form.power, { target: { value: '' } });
      form.save();
      expect(form.message()).not.toBe('');
      expect(form.message()).not.toContain('CONNECTOR_RATING_REQUIRED');
      expect(patchMock).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('shows the refusal of the API at the empty power', async () => {
    const form = await edit({ ...NONE, maxCurrentAmps: 32 });
    patchMock.mockRejectedValue(
      new ApiError(400, {
        error: 'refused',
        code: 'CONNECTOR_RATING_REQUIRED',
        details: { connectorId: 1, field: 'maxPowerKw' },
      }),
    );
    fireEvent.change(form.current, { target: { value: '16' } });
    form.save();
    await waitFor(() => {
      expect(form.message()).toContain('refused');
    });
    fireEvent.change(form.power, { target: { value: '11' } });
    expect(form.message()).toBe('');
  });
});

describe('ConnectorStatus a new EVSE', () => {
  const open = () => {
    renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'stations.addEvse' }));
    const evseId = screen.getByLabelText<HTMLInputElement>('stations.evseIdLabel');
    const power = screen.getByLabelText<HTMLInputElement>('stations.maxPower');
    fireEvent.change(evseId, { target: { value: '2' } });
    return {
      evseId,
      power,
      save: () => fireEvent.submit(power.closest('form') as HTMLFormElement),
    };
  };

  it('refuses a power or a current below 0.1 at its field', () => {
    const { power, save } = open();
    fireEvent.change(power, { target: { value: '0.05' } });
    fireEvent.change(screen.getByLabelText('stations.maxCurrent'), { target: { value: '0' } });
    save();
    for (const id of ['new-evse-conn-power-error', 'new-evse-conn-current-error']) {
      expect(document.getElementById(id)?.textContent).toContain('validation.min');
    }
    expect(postMock).not.toHaveBeenCalled();
  });

  it('says at the EVSE ID that another EVSE has it, until it changes', async () => {
    postMock.mockRejectedValue(
      new ApiError(409, { error: 'taken', code: 'DUPLICATE_EVSE_ID', details: { evseId: 2 } }),
    );
    const { evseId, power, save } = open();
    fireEvent.change(power, { target: { value: '11' } });
    save();
    await waitFor(() => {
      expect(document.getElementById('new-evse-id-error')?.textContent).toContain('taken');
    });
    fireEvent.change(evseId, { target: { value: '3' } });
    expect(document.getElementById('new-evse-id-error')).toBeNull();
  });
});

describe('ratingField', () => {
  it('holds a reported rating at the decimals the API takes', () => {
    expect(ratingField(3.6805, 2)).toBe('3.68');
    expect(ratingField(31.5, 1)).toBe('31.5');
    expect(ratingField(22, 2)).toBe('22');
    expect(ratingField(null, 1)).toBe('');
  });
});
