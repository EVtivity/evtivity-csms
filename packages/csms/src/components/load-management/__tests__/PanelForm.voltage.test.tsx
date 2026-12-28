// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { useAuth } from '@/lib/auth';
import { PanelForm } from '../PanelForm';

afterEach(cleanup);

describe('PanelForm voltage', () => {
  it('marks a voltage that a three-phase panel does not take, and saves nothing', () => {
    useAuth.setState({ permissions: ['loadManagement:write'] });
    apiMock.get.mockResolvedValue({});
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <PanelForm siteId="site1" panels={[]} open onClose={vi.fn()} onSaved={vi.fn()} />
      </QueryClientProvider>,
    );
    const voltage = screen.getByLabelText('loadManagement.voltage');
    fireEvent.change(screen.getByLabelText('loadManagement.panelName'), {
      target: { value: 'Main' },
    });
    fireEvent.change(voltage, { target: { value: '480' } });
    fireEvent.change(screen.getByLabelText('loadManagement.phases'), { target: { value: '3' } });
    expect(voltage.getAttribute('aria-invalid')).not.toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    expect(voltage.getAttribute('aria-invalid')).toBe('true');
    const message = document.getElementById(voltage.getAttribute('aria-describedby') ?? '');
    expect(message?.textContent).toBe('loadManagement.threePhaseVoltageHint');
    expect(apiMock.post).not.toHaveBeenCalled();
  });
});
