// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const TRANSLATED: Record<string, string> = {
  'errors.OVERSUBSCRIPTION_EXCEEDED':
    'Total connected capacity ({{connectedKw}} kW) exceeds panel effective capacity ({{allowedKw}} kW)',
};

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, options?: { replace?: Record<string, string | number> }) =>
      (TRANSLATED[key] ?? key).replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
        String(options?.replace?.[name] ?? match),
      ),
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '@/lib/api';
import { AssignStationDialog } from '../AssignStationDialog';
import { signInReadEverything, signOutTestViewer } from '@/__tests__/helpers/auth-state';
import { useAuth } from '@/lib/auth';

// Read access to every page, so the links render as links, and the assignment write.
beforeEach(() => {
  signInReadEverything();
  useAuth.setState((s) => ({ permissions: [...s.permissions, 'loadManagement:write'] }));
});
afterEach(signOutTestViewer);

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});

const STATION = {
  id: 'sta_1',
  stationId: 'EM4-MASTER-01',
  currentDrawKw: 0,
  allocatedLimitKw: null,
  maxPowerKw: 352,
  loadPriority: 5,
  isOnline: true,
  hasActiveSession: false,
};

function renderDialog(): {
  onClose: ReturnType<typeof vi.fn>;
  onAssigned: ReturnType<typeof vi.fn>;
} {
  const onClose = vi.fn();
  const onAssigned = vi.fn();
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <AssignStationDialog
          siteId="sit_1"
          circuitId="cir_1"
          stations={[STATION]}
          assignedStationIds={[]}
          open
          onClose={onClose}
          onAssigned={onAssigned}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return { onClose, onAssigned };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** The refusal line, apart from the Charging Limit Check note above the list. */
function refusal(): HTMLElement | undefined {
  return screen
    .queryAllByRole('alert')
    .find((el) => el.getAttribute('data-testid') !== 'assign-station-limit-check');
}

function pickStation(): void {
  fireEvent.focus(screen.getByLabelText('loadManagement.station'));
  fireEvent.click(screen.getByRole('option', { name: /EM4-MASTER-01/ }));
}

describe('AssignStationDialog', () => {
  it('shows the refusal when the panel cannot take the station and stays open', async () => {
    apiMock.patch.mockRejectedValue(
      new ApiError(400, {
        error: 'Total connected capacity (352.0 kW) exceeds panel effective capacity (220.8 kW)',
        code: 'OVERSUBSCRIPTION_EXCEEDED',
        details: { connectedKw: 352, allowedKw: 220.8 },
      }),
    );
    const { onClose, onAssigned } = renderDialog();
    pickStation();
    fireEvent.click(screen.getAllByText('loadManagement.addStation').at(-1) as HTMLElement);
    await waitFor(() => {
      expect(refusal()?.textContent).toBe(
        'Total connected capacity (352 kW) exceeds panel effective capacity (220.8 kW)',
      );
    });
    expect(apiMock.patch).toHaveBeenCalledWith('/v1/sites/sit_1/stations/sta_1/circuit', {
      circuitId: 'cir_1',
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(onAssigned).not.toHaveBeenCalled();
  });

  it('closes after a successful assignment without an error', async () => {
    apiMock.patch.mockResolvedValue({
      id: 'sta_1',
      stationId: 'EM4-MASTER-01',
      circuitId: 'cir_1',
    });
    const { onClose, onAssigned } = renderDialog();
    pickStation();
    fireEvent.click(screen.getAllByText('loadManagement.addStation').at(-1) as HTMLElement);
    await waitFor(() => {
      expect(onAssigned).toHaveBeenCalled();
    });
    expect(onClose).toHaveBeenCalled();
    expect(refusal()).toBeUndefined();
  });

  it('starts empty again after a cancelled attempt', () => {
    const { onClose } = renderDialog();
    pickStation();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByLabelText('loadManagement.station')).toHaveProperty('value', '');
  });

  it('asks to run the Charging Limit Check and links the selected station', async () => {
    renderDialog();
    const note = await screen.findByTestId('assign-station-limit-check');
    expect(note.querySelector('a')).toBeNull();
    pickStation();
    expect(screen.getByLabelText('loadManagement.station')).toHaveProperty(
      'value',
      'EM4-MASTER-01',
    );
    expect(note.querySelector('a')?.getAttribute('href')).toBe(
      '/sites/sit_1?tab=load-management&station=sta_1&check=1',
    );
  });

  it('closes when its link opens the check, which shows in a dialog of its own', async () => {
    const { onClose } = renderDialog();
    pickStation();
    fireEvent.click(await screen.findByText('loadManagement.runLimitCheck'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('floats the station pick list over the dialog body and keeps the buttons in view', () => {
    renderDialog();
    fireEvent.focus(screen.getByLabelText('loadManagement.station'));
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('max-h-[90dvh]');
    const body = dialog.querySelector('[data-dialog-body]');
    // The results list floats in a portal inside the dialog, so the scrolling body never clips it.
    const list = screen.getByRole('listbox');
    expect(body?.contains(list)).toBe(false);
    expect(list.parentElement).toBe(dialog);
    expect(list.contains(screen.getByRole('option', { name: /EM4-MASTER-01/ }))).toBe(true);
    expect(body?.contains(screen.getByRole('button', { name: 'common.cancel' }))).toBe(false);
  });
});
