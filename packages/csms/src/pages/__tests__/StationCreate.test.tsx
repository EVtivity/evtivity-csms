// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router';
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

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock },
  getApiErrorFieldDetails: () => ({}),
  getApiErrorCode: (err: { body?: { code?: string } }) => err.body?.code ?? null,
}));

vi.mock('@/components/GoogleMapPicker', () => ({ GoogleMapPicker: () => null }));

import { StationCreate } from '../StationCreate';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

/** Where the page went. */
function Where(): React.JSX.Element {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
}

function renderCreate(
  features: { stationUnitsEnabled?: boolean } = {},
  path = '/stations/new',
): void {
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
      <MemoryRouter initialEntries={[path]}>
        <StationCreate />
        <Where />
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

  it('keeps the form for the next station with Save and Create Another', async () => {
    postMock.mockResolvedValue({ id: 'sta_1', stationId: 'CS-1' });
    renderCreate();
    await fillRequired('ocpp1.6', 'a-long-password-1');
    const station = screen.getByLabelText<HTMLInputElement>('stations.stationId');
    fireEvent.click(screen.getByRole('button', { name: 'common.createAnother' }));
    await waitFor(() => {
      expect(station.value).toBe('');
    });
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(station);
    expect(screen.getByLabelText<HTMLInputElement>('stations.password').value).toBe(
      'a-long-password-1',
    );
    fireEvent.change(station, { target: { value: 'CS-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.createAnother' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(2);
    });
    expect(postMock.mock.calls[1]?.[1]).toMatchObject({ stationId: 'CS-2', siteId: 'sit_1' });
  });

  it('goes back to the layout it was started from, and to the name when it is taken', async () => {
    postMock.mockRejectedValueOnce({ body: { code: 'STATION_ID_EXISTS' } });
    renderCreate({}, '/stations/new?siteId=sit_1&from=layout');
    const station = screen.getByLabelText<HTMLInputElement>('stations.stationId');
    fireEvent.change(station, { target: { value: 'CS-1' } });
    fireEvent.change(screen.getByLabelText('stations.password'), {
      target: { value: 'a-long-password-1' },
    });
    submit();
    expect(await screen.findByText('errors.STATION_ID_EXISTS')).toBeTruthy();
    expect(document.activeElement).toBe(station);
    expect([station.selectionStart, station.selectionEnd]).toEqual([0, 4]);
    postMock.mockResolvedValue({ id: 'sta_1', stationId: 'CS-2' });
    fireEvent.change(station, { target: { value: 'CS-2' } });
    submit();
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/sites/sit_1?tab=layout');
    });
  });
});
