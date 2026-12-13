// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import type { OcppProtocol } from '@evtivity/lib/ocpp-version';

const { getMock, postMock } = vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return { getMock: vi.fn(), postMock: vi.fn() };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null
        ? key
        : `${key}:${Object.entries(opts)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(',')}`,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/api', () => ({
  api: { get: getMock, post: postMock },
  getApiErrorFieldDetails: () => ({}),
}));

vi.mock('@/components/GoogleMapPicker', () => ({ GoogleMapPicker: () => null }));

import { StationCreate } from '../StationCreate';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

function renderCreate(features: { stationUnitsEnabled?: boolean } = {}): void {
  getMock.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/v1/portal/features'
        ? features
        : { data: [{ id: 'sit_1', name: 'Depot' }], total: 1 },
    ),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <StationCreate />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function fillRequired(protocol: OcppProtocol, password: string): Promise<void> {
  fireEvent.change(screen.getByLabelText('stations.stationId'), { target: { value: 'CS-1' } });
  // The site is picked from the search combobox, whose first results open on focus.
  fireEvent.focus(screen.getByLabelText('stations.site'));
  fireEvent.click(await screen.findByRole('option', { name: 'Depot' }));
  fireEvent.change(screen.getByLabelText('stations.ocppProtocol'), {
    target: { value: protocol },
  });
  fireEvent.change(screen.getByLabelText('stations.password'), { target: { value: password } });
}

function submit(): void {
  const form = screen.getByLabelText('stations.stationId').closest('form');
  if (form == null) throw new Error('form not found');
  fireEvent.submit(form);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StationCreate password rules', () => {
  it('shows the protocol password length in the placeholder', async () => {
    renderCreate();
    expect(screen.getByLabelText('stations.password').getAttribute('placeholder')).toBe(
      'stations.passwordPlaceholder:min=16,max=20',
    );
    fireEvent.change(screen.getByLabelText('stations.ocppProtocol'), {
      target: { value: 'ocpp2.1' },
    });
    await waitFor(() => {
      expect(screen.getByLabelText('stations.password').getAttribute('placeholder')).toBe(
        'stations.passwordPlaceholder:min=16,max=40',
      );
    });
  });

  it('rejects a password shorter than 16 characters', async () => {
    renderCreate();
    await fillRequired('ocpp2.1', 'abcdefghij');
    submit();
    expect(await screen.findByText('validation.minLength:min=16')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('rejects a password longer than 20 characters on OCPP 1.6', async () => {
    renderCreate();
    await fillRequired('ocpp1.6', 'a'.repeat(21));
    submit();
    expect(await screen.findByText('validation.maxLength:max=20')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('rejects characters outside the OCPP password set', async () => {
    renderCreate();
    await fillRequired('ocpp2.1', 'abcdefghijklmnop!');
    submit();
    expect(await screen.findByText('stations.passwordInvalidCharacters')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('offers OCPP 2.0.1 and sends it with the 2.x password rules', async () => {
    postMock.mockResolvedValue({ id: 'sta_1', stationId: 'CS-1' });
    renderCreate();
    expect(screen.getByRole('option', { name: 'OCPP 2.0.1' })).toBeTruthy();
    await fillRequired('ocpp2.0.1', 'a'.repeat(30));
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/stations',
        expect.objectContaining({ ocppProtocol: 'ocpp2.0.1', password: 'a'.repeat(30) }),
      );
    });
  });

  it('submits a valid OCPP 2.1 password', async () => {
    postMock.mockResolvedValue({ id: 'sta_1', stationId: 'CS-1' });
    renderCreate();
    await fillRequired('ocpp2.1', 'a'.repeat(30));
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/stations',
        expect.objectContaining({ stationId: 'CS-1', password: 'a'.repeat(30) }),
      );
    });
  });
});

describe('StationCreate Uses Station Units checkbox', () => {
  it('hides the checkbox and sends no usesUnits while Enable Station Units is off', async () => {
    postMock.mockResolvedValue({ id: 'sta_1', stationId: 'CS-1' });
    renderCreate({ stationUnitsEnabled: false });
    await fillRequired('ocpp1.6', 'a'.repeat(16));
    expect(screen.queryByRole('checkbox', { name: 'stations.usesUnits' })).toBeNull();
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/stations',
        expect.not.objectContaining({ usesUnits: expect.anything() as unknown }),
      );
    });
  });

  it('sends the checkbox unchecked by default and checked once checked', async () => {
    postMock.mockResolvedValue({ id: 'sta_1', stationId: 'CS-1' });
    renderCreate({ stationUnitsEnabled: true });
    await fillRequired('ocpp1.6', 'a'.repeat(16));
    const checkbox = await screen.findByRole<HTMLInputElement>('checkbox', {
      name: 'stations.usesUnits',
    });
    expect(checkbox.checked).toBe(false);
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/stations',
        expect.objectContaining({ usesUnits: false }),
      );
    });
    postMock.mockClear();
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/stations',
        expect.objectContaining({ usesUnits: true }),
      );
    });
  });
});
