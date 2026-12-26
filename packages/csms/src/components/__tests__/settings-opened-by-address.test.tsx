// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A settings page opened or reloaded by its web address mounts before the settings arrive.
// While the stored values equal the defaults the form shows, nothing on the form changes when
// they do. The first save must work, and a real change of another person is still told.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({ api: { get: h.get, put: h.put } }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true, useHasCompanyWidePermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { SustainabilitySettings } from '../settings/SustainabilitySettings';

const KEY = 'sustainability.avgMpg';
/** What the seed stores: the defaults the form shows without any settings. */
const DEFAULTS = {
  'sustainability.gridEmissionFactor': 0.386,
  'sustainability.evEfficiency': 3.3,
  'sustainability.gasolineEmissionFactor': 8.887,
  [KEY]: 25.4,
};

let client: QueryClient;

function Page(): React.JSX.Element {
  const { data } = useQuery({
    queryKey: ['settings'],
    queryFn: () => h.get('/v1/settings') as Promise<Record<string, unknown>>,
    staleTime: Infinity,
  });
  return <SustainabilitySettings settings={data} />;
}

/** Opens the page by its address: the form is there first, the settings come after. */
async function openByAddress(stored: Record<string, unknown>): Promise<void> {
  let arrive: (settings: Record<string, unknown>) => void = () => {};
  h.get.mockReturnValueOnce(
    new Promise((resolve) => {
      arrive = resolve;
    }),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
  expect(screen.getByLabelText<HTMLInputElement>('settings.avgMpg').value).toBe('25.4');
  arrive(stored);
  await waitFor(() => {
    expect(client.getQueryData(['settings'])).toEqual(stored);
  });
}

function changeAndSave(): void {
  fireEvent.change(screen.getByLabelText('settings.avgMpg'), { target: { value: '30' } });
  fireEvent.click(screen.getByRole('button', { name: /save/i }));
}

beforeEach(() => {
  h.put.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.put.mockReset();
});

describe('a settings page opened by its web address', () => {
  it('saves at the first try while the stored values are still the defaults', async () => {
    await openByAddress(DEFAULTS);
    h.get.mockResolvedValue(DEFAULTS);
    changeAndSave();
    await waitFor(() => {
      expect(h.put).toHaveBeenCalledWith(`/v1/settings/${KEY}`, { value: 30 });
    });
    expect(h.put).toHaveBeenCalledTimes(1);
  });

  it('still refuses the save when another person changed the same value meanwhile', async () => {
    await openByAddress(DEFAULTS);
    h.get.mockResolvedValue({ ...DEFAULTS, [KEY]: 40 });
    changeAndSave();
    await waitFor(() => {
      expect(client.getMutationCache().getAll()[0]?.state.status).toBe('error');
    });
    expect(client.getMutationCache().getAll()[0]?.state.error?.message).toBe(
      'settings.changedByOther',
    );
    expect(h.put).not.toHaveBeenCalled();
  });
});
