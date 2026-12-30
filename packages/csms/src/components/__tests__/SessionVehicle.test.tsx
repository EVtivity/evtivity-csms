// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: () => Promise.resolve([]), post: vi.fn() },
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: () => true,
  useAuth: (select: (s: unknown) => unknown) => select({ permissions: ['drivers:write'] }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { SessionVehicle } from '../session/SessionVehicle';

const VEHICLE = { id: 'veh_1', make: 'VW', model: 'ID.4', year: '2024' };

function renderVehicle(props: Partial<React.ComponentProps<typeof SessionVehicle>>): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <SessionVehicle
          sessionId="ses_1"
          driverId="drv_1"
          vehicle={null}
          capture={null}
          autocharge={false}
          {...props}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('SessionVehicle', () => {
  it('names the vehicle of a session without a driver, without a link', () => {
    renderVehicle({ vehicle: VEHICLE, driverId: null });
    expect(screen.getByText('2024 VW ID.4')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('starts the vehicle window empty again after it was closed', async () => {
    renderVehicle({
      capture: { value: 'A1B2C3D4E5F6', type: 'MacAddress' } as React.ComponentProps<
        typeof SessionVehicle
      >['capture'],
    });
    const open = (): void => {
      fireEvent.click(screen.getByRole('button', { name: 'sessions.useVehicleForPlugIn' }));
    };
    open();
    const make = await screen.findByLabelText<HTMLInputElement>('vehicles.make');
    // The API takes 100 characters; the field stops there.
    expect(make.maxLength).toBe(100);
    fireEvent.change(make, { target: { value: 'Tesla' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    open();
    expect((await screen.findByLabelText<HTMLInputElement>('vehicles.make')).value).toBe('');
  });
});
