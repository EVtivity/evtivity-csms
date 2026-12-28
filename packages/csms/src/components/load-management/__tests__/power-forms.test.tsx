// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the panel, circuit, unmanaged load and battery forms say at their fields: their own
// checks, and the refusals of the server.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      key === 'errors.ENERGY_ASSET_NEEDS_THREE_PHASES'
        ? 'three phases needed'
        : opts == null || Object.keys(opts).length === 0
          ? key
          : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { CircuitForm } from '../CircuitForm';
import { EnergyAssetForm } from '../EnergyAssetForm';
import { PanelForm } from '../PanelForm';
import { UnmanagedLoadForm } from '../UnmanagedLoadForm';

const FORMS = {
  panel: (open: boolean) => (
    <PanelForm siteId="s" panels={[]} open={open} onClose={vi.fn()} onSaved={vi.fn()} />
  ),
  circuit: (open: boolean) => (
    <CircuitForm
      siteId="s"
      panelId="p"
      panelVoltageV={240}
      panelPhases={1}
      open={open}
      onClose={vi.fn()}
      onSaved={vi.fn()}
    />
  ),
  load: (open: boolean) => (
    <UnmanagedLoadForm siteId="s" panelId="p" open={open} onClose={vi.fn()} onSaved={vi.fn()} />
  ),
  asset: (open: boolean) => (
    <EnergyAssetForm
      siteId="s"
      transformers={[]}
      panels={[]}
      simulatedAllowed={false}
      open={open}
      onClose={vi.fn()}
      onSaved={vi.fn()}
    />
  ),
} as const;

function show(form: keyof typeof FORMS): (open: boolean) => void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (open: boolean): React.JSX.Element => (
    <QueryClientProvider client={client}>{FORMS[form](open)}</QueryClientProvider>
  );
  const view = render(tree(true));
  return (open) => {
    view.rerender(tree(open));
  };
}

const type = (id: string, value: string): void => {
  const field = document.getElementById(id);
  if (field == null) throw new Error(`no field ${id}`);
  fireEvent.change(field, { target: { value } });
};
const save = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
};
const errorAt = (id: string): string | null =>
  document.getElementById(`${id}-error`)?.textContent ?? null;

beforeEach(() => {
  useAuth.setState({ permissions: ['loadManagement:write'] });
  apiMock.get.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('a value the server refuses', () => {
  const tooLong = 'must NOT have more than 255 characters';
  it.each([
    ['panel', 'panel-name', 'name', tooLong, 'validation.maxLength:{"max":255}'],
    ['circuit', 'circuit-name', 'name', tooLong, 'validation.maxLength:{"max":255}'],
    ['load', 'load-name', 'name', tooLong, 'validation.maxLength:{"max":255}'],
    [
      'load',
      'estimated-draw',
      'estimatedDrawKw',
      'must be <= 10000',
      'validation.max:{"max":10000}',
    ],
    ['asset', 'asset-name', 'name', tooLong, 'validation.maxLength:{"max":255}'],
  ] as const)('stands at its field (%s, %s)', async (form, id, field, reason, text) => {
    apiMock.post.mockRejectedValue(
      new ApiError(400, {
        error: 'Validation error',
        code: 'VALIDATION_ERROR',
        details: { [field]: reason },
      }),
    );
    const setOpen = show(form);
    const nameId = { panel: 'panel-name', circuit: 'circuit-name', load: 'load-name' };
    type(form === 'asset' ? 'asset-name' : nameId[form], 'Main');
    if (id === 'estimated-draw') type(id, '20000');
    save();
    await waitFor(() => {
      expect(errorAt(id)).toBe(text);
    });
    // The next opening starts clean.
    setOpen(false);
    setOpen(true);
    expect(errorAt(id)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('gives the text of its code at the phases of a battery', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(400, {
        error: 'A three-phase battery ...',
        code: 'ENERGY_ASSET_NEEDS_THREE_PHASES',
        field: 'phases',
      }),
    );
    show('asset');
    type('asset-name', 'Battery');
    save();
    await waitFor(() => {
      expect(errorAt('asset-phases')).toBe('three phases needed');
    });
  });
});

describe('the own checks of the forms', () => {
  it.each([
    ['panel', 'panel-name', 'breaker-rating'],
    ['circuit', 'circuit-name', 'circuit-breaker'],
  ] as const)('keeps an emptied breaker rating empty and asks for it (%s)', (form, name, id) => {
    show(form);
    type(name, 'Main');
    type(id, '');
    expect((document.getElementById(id) as HTMLInputElement).value).toBe('');
    save();
    expect(errorAt(id)).toBe('validation.required');
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('sends the breaker rating as a number', async () => {
    apiMock.post.mockResolvedValue({});
    show('panel');
    type('panel-name', 'Main');
    type('breaker-rating', '125');
    save();
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/sites/s/panels',
        expect.objectContaining({ breakerRatingAmps: 125 }),
      );
    });
  });

  it('shows no error in the next empty form after a saved unmanaged load', async () => {
    apiMock.post.mockResolvedValue({});
    const setOpen = show('load');
    type('load-name', 'HVAC');
    save();
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalled();
    });
    setOpen(false);
    setOpen(true);
    expect((document.getElementById('load-name') as HTMLInputElement).value).toBe('');
    expect(errorAt('load-name')).toBeNull();
  });

  it('scrolls the first field with an error into view', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.id);
    };
    show('asset');
    type('asset-name', 'Battery');
    type('asset-telemetry', 'api');
    type('asset-ttl', '5');
    save();
    await waitFor(() => {
      expect(seen).toEqual(['asset-ttl']);
    });
  });

  it('asks for whole numbers and for the lifetime of the readings', () => {
    show('asset');
    type('asset-name', 'Battery');
    type('asset-capacity', '10.5');
    type('asset-telemetry', 'api');
    type('asset-ttl', '');
    type('asset-reserve', '10.5');
    save();
    expect(errorAt('asset-capacity')).toContain('validation.wholeNumberRange');
    expect(errorAt('asset-ttl')).toBe('validation.required');
    expect(errorAt('asset-reserve')).toBe('validation.wholeNumberRange:{"min":0,"max":100}');
    type('asset-ttl', '5');
    expect(errorAt('asset-ttl')).toBe('validation.wholeNumberRange:{"min":15,"max":600}');
    expect(apiMock.post).not.toHaveBeenCalled();
  });
});
