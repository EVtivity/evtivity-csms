// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, patchMock, perms } = vi.hoisted(() => ({
  getMock: vi.fn(),
  patchMock: vi.fn(),
  perms: { read: true, write: true },
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/api', () => ({ api: { get: getMock, patch: patchMock } }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => perms.read,
    useHasCompanyWidePermission: () => perms.write,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { DriverInvoiceTemplateCard } from '../driver/DriverInvoiceTemplateCard';

const templates = [
  { id: 'ivt_000000000001', name: 'Standard', isDefault: true, isSystem: true, archivedAt: null },
  { id: 'ivt_blue', name: 'Blue', isDefault: false, isSystem: false, archivedAt: null },
];

function renderCard(invoiceTemplateId: string | null): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DriverInvoiceTemplateCard driver={{ id: 'drv_1', invoiceTemplateId }} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  perms.read = true;
  perms.write = true;
});

describe('DriverInvoiceTemplateCard', () => {
  it('assigns a template and back to the default', async () => {
    getMock.mockResolvedValue(templates);
    patchMock.mockResolvedValue({});
    renderCard(null);
    await screen.findByText('Blue');
    fireEvent.change(screen.getByLabelText('invoiceTemplates.assignment.label'), {
      target: { value: 'ivt_blue' },
    });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/drivers/drv_1', {
        invoiceTemplateId: 'ivt_blue',
      });
    });
    cleanup();
    renderCard('ivt_blue');
    await screen.findByText('Blue');
    fireEvent.change(screen.getByLabelText('invoiceTemplates.assignment.label'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(patchMock).toHaveBeenLastCalledWith('/v1/drivers/drv_1', { invoiceTemplateId: null });
    });
  });

  it('shows the template name read-only without payments:write', async () => {
    perms.write = false;
    getMock.mockResolvedValue(templates);
    renderCard('ivt_blue');
    expect(await screen.findByText('Blue')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /common.save/ })).toBeNull();
  });

  it('is hidden without the template read permission', () => {
    perms.read = false;
    renderCard(null);
    expect(screen.queryByTestId('driver-invoice-template')).toBeNull();
    expect(getMock).not.toHaveBeenCalled();
  });
});
