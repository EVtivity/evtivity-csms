// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({ api: { get: h.get } }));

import { EntityPickForm } from '../entity-pick-form';
import { EntityCombobox } from '../entity-combobox';
import { CreateButton } from '../create-button';
import { FormField } from '../ui/form-field';
import { useAuth } from '@/lib/auth';

useAuth.setState({ permissions: ['fleets:read'] });

function description(el: HTMLElement): string {
  return (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

interface Vehicle {
  id: string;
  name: string;
}

function Harness({ onAdd }: { onAdd: (id: string) => void }): React.JSX.Element {
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  return (
    <EntityPickForm
      id="pick"
      label="Vehicle"
      picked={vehicle != null}
      onSubmit={() => {
        if (vehicle != null) onAdd(vehicle.id);
      }}
      action={<CreateButton access="local" type="submit" label="Add Vehicle" />}
      error="Refused"
    >
      {(field) => (
        <EntityCombobox<Vehicle>
          id={field.id}
          invalid={field.invalid}
          aria-describedby={field['aria-describedby']}
          value={vehicle?.id ?? ''}
          valueLabel={vehicle?.name ?? null}
          onChange={(_id, next) => {
            setVehicle(next);
          }}
          placeholder="Search"
          source="/fleets"
          queryKey="vehicles"
          listPath="/v1/fleets/flt_1/vehicles/available"
          listResponse="array"
          getLabel={(item) => item.name}
        />
      )}
    </EntityPickForm>
  );
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
});

describe('EntityPickForm', () => {
  it('asks for a pick, then submits the picked record from a bare list route', async () => {
    h.get.mockResolvedValue([{ id: 'veh_1', name: 'Model Y' }]);
    const onAdd = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness onAdd={onAdd} />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Refused')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add Vehicle' }));
    expect(screen.getByText('validation.selectRequired')).toBeTruthy();
    expect(screen.getByLabelText('Vehicle').className).toContain('border-destructive');
    expect(onAdd).not.toHaveBeenCalled();

    fireEvent.focus(screen.getByLabelText('Vehicle'));
    fireEvent.click(await screen.findByRole('option', { name: 'Model Y' }));
    expect(h.get.mock.calls[0]?.[0]).toBe('/v1/fleets/flt_1/vehicles/available?page=1&limit=10');
    expect(screen.queryByText('validation.selectRequired')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add Vehicle' }));
    expect(onAdd).toHaveBeenCalledWith('veh_1');
  });

  it('links the pick error and the request error to the combobox, picked or not', async () => {
    h.get.mockResolvedValue([{ id: 'veh_1', name: 'Model Y' }]);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness onAdd={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(description(screen.getByLabelText('Vehicle'))).toBe('Refused');
    fireEvent.click(screen.getByRole('button', { name: 'Add Vehicle' }));
    expect(description(screen.getByLabelText('Vehicle'))).toBe('validation.selectRequired Refused');
    fireEvent.focus(screen.getByLabelText('Vehicle'));
    fireEvent.click(await screen.findByRole('option', { name: 'Model Y' }));
    expect(description(screen.getByLabelText('Vehicle'))).toBe('Refused');
  });

  it('takes the help and error ids of a FormField', () => {
    h.get.mockResolvedValue([]);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FormField id="veh" label="Vehicle" help="Pick one." error="Required">
          <EntityCombobox<Vehicle>
            id="veh"
            value=""
            onChange={vi.fn()}
            placeholder="Search"
            source="/fleets"
            queryKey="vehicles"
            listPath="/v1/vehicles"
            getLabel={(item) => item.name}
          />
        </FormField>
      </QueryClientProvider>,
    );
    expect(description(screen.getByLabelText('Vehicle'))).toBe('Required Pick one.');
  });
});
