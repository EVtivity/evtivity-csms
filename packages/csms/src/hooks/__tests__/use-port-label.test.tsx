// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock },
}));

import i18n, { loadLanguage } from '@/i18n';
import { useConnectorChoices } from '../use-connector-choices';
import { usePortLabel } from '../use-port-label';

beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

const connector = (connectorId: number, connectorType: string, retiredAt?: string) => ({
  connectorId,
  connectorType,
  maxPowerKw: 22,
  retiredAt: retiredAt ?? null,
});

async function choices(evses: unknown[]): Promise<string[]> {
  getMock.mockResolvedValue(evses);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useConnectorChoices('sta_1'), { wrapper });
  await waitFor(() => {
    expect(result.current.isLoaded).toBe(true);
  });
  return result.current.options.map((option) => option.label);
}

describe('the name of a port', () => {
  it('is the same in a choice and on a page', async () => {
    const { result } = renderHook(() => usePortLabel());
    const page = result.current({ id: 1, connectorType: 'Type2', maxPowerKw: '22.00' });
    expect(page).toBe('Port 1: Type 2 (22 kW)');
    expect(await choices([{ evseId: 1, connectors: [connector(1, 'Type2')] }])).toEqual([page]);
  });

  it('names the connector only where the EVSE has several in service', async () => {
    const both = [connector(1, 'Type2'), connector(2, 'CCS2')];
    const one = [connector(1, 'Type2'), connector(2, 'CCS2', '2026-01-01T00:00:00Z')];
    const labels = await choices([
      { evseId: 1, connectors: both },
      { evseId: 2, connectors: one },
    ]);
    expect(labels.map((label) => label.split(':')[0])).toEqual(['Port 1-1', 'Port 1-2', 'Port 2']);
  });

  it('is in the language of the page', async () => {
    await loadLanguage('de');
    const { result } = renderHook(() => usePortLabel());
    expect(result.current({ id: 1 })).toBe('Anschluss 1');
  });
});
