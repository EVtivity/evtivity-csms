// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, o?: object) => (o == null ? key : `${key} ${JSON.stringify(o)}`),
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get, post: h.post },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true, useHasCompanyWidePermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { VehicleCreate } from '../VehicleCreate';

beforeEach(() => {
  h.get.mockResolvedValue({
    makes: ['BMW', 'Tesla'],
    models: [
      { make: 'BMW', model: 'i4' },
      { make: 'Tesla', model: 'Model 3' },
    ],
  });
  h.post.mockResolvedValue({ id: 'veh_1' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/drivers/drv_1/vehicles/new']}>
        <Routes>
          <Route path="/drivers/:id/vehicles/new" element={<VehicleCreate />} />
          <Route path="/drivers/:id/vehicles/:vehicleId" element={<p>the vehicle</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const field = (label: string): HTMLInputElement => screen.getByLabelText(label);
function type(label: string, value: string): void {
  fireEvent.change(field(label), { target: { value } });
}
const create = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
};

describe('VehicleCreate', () => {
  it('drops the model of the list when another make is chosen', async () => {
    fireEvent.focus(field('vehicles.make'));
    await screen.findByRole('option', { name: 'BMW' });
    type('vehicles.make', 'BMW');
    type('vehicles.model', 'i4');
    fireEvent.focus(field('vehicles.make'));
    type('vehicles.make', 'Tesla');
    // Typing alone clears nothing: the make is not finished.
    expect(field('vehicles.model').value).toBe('i4');
    fireEvent.blur(field('vehicles.make'));
    expect(field('vehicles.model').value).toBe('');
    type('vehicles.model', 'My conversion');
    fireEvent.focus(field('vehicles.make'));
    type('vehicles.make', 'BMW');
    fireEvent.blur(field('vehicles.make'));
    expect(field('vehicles.model').value).toBe('My conversion');
  });

  it.each([
    ['vehicles.year', '1899', /^vehicles\.yearFormat .*"from":1990/],
    ['vehicles.vin', 'WDA000000000000012', 'vehicles.vinFormat'],
    ['vehicles.evccid', '00:1A:2B:3C:4D:5G', 'vehicles.evccidFormat'],
  ])('says what is wrong at %s and keeps the value', (label, value, message) => {
    type('vehicles.make', 'BMW');
    type('vehicles.model', 'i4');
    type(label, value);
    create();
    expect(screen.getByText(message)).toBeTruthy();
    // Nothing is cut off without a word.
    expect(field(label).value).toBe(value);
    expect(field(label).maxLength === -1 || field(label).maxLength >= value.length).toBe(true);
    expect(h.post).not.toHaveBeenCalled();
  });

  it('sends the values without the spaces around them', async () => {
    type('vehicles.make', 'BMW');
    type('vehicles.model', 'i4');
    type('vehicles.vin', ' WDA00000000000001 ');
    create();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
    expect(h.post.mock.calls[0]?.[1]).toMatchObject({ vin: 'WDA00000000000001' });
  });
});
