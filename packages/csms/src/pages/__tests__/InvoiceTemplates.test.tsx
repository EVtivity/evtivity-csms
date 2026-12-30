// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';

const { getMock, postMock, putMock, perms } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  putMock: vi.fn(),
  perms: { write: true },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super('api');
    }
  }
  return {
    api: { get: getMock, post: postMock, put: putMock },
    ApiError,
    getApiErrorCode: () => null,
  };
});
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: (p: string) => (p.endsWith(':write') ? perms.write : true) };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (v: string) => v,
}));
vi.mock('@/components/saved-message', () => ({ useCreatedToast: () => vi.fn() }));
vi.mock('@/components/EntityHistoryTab', () => ({
  EntityHistoryTab: ({ entityType }: { entityType: string }) => <div>history {entityType}</div>,
}));
vi.mock('@/components/invoice-template/TemplateEditor', () => ({
  TemplateEditor: () => <div data-testid="template-editor" />,
}));

import { ApiError } from '@/lib/api';
import { InvoiceTemplates } from '../InvoiceTemplates';
import { InvoiceTemplateNew } from '../InvoiceTemplateNew';
import { InvoiceTemplateDetail } from '../InvoiceTemplateDetail';

const summary = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'ivt_000000000001',
  name: 'Standard',
  isSystem: true,
  isDefault: true,
  archivedAt: null,
  revision: 1,
  style: 'classic',
  updatedAt: '2026-12-01T00:00:00Z',
  ...overrides,
});

function wrap(node: React.ReactNode, path: string, route = '*'): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={route} element={node} />
          <Route path="/settings/invoice-templates/:id" element={<div>opened</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  perms.write = true;
});

describe('InvoiceTemplates list', () => {
  it('lists templates with their badges and asks for archived ones on request', async () => {
    getMock.mockResolvedValue([
      summary(),
      summary({
        id: 'ivt_x',
        name: 'Old',
        isSystem: false,
        isDefault: false,
        archivedAt: '2026-11-01',
      }),
    ]);
    wrap(<InvoiceTemplates />, '/settings/invoice-templates');
    expect(await screen.findByText('Standard')).toBeTruthy();
    expect(screen.getByText('invoiceTemplates.default')).toBeTruthy();
    expect(getMock).toHaveBeenCalledWith('/v1/invoice-templates');
    fireEvent.click(screen.getByLabelText('invoiceTemplates.showArchived'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/invoice-templates?includeArchived=true');
    });
  });

  it('hides New Template without write permission', async () => {
    perms.write = false;
    getMock.mockResolvedValue([summary()]);
    wrap(<InvoiceTemplates />, '/settings/invoice-templates');
    await screen.findByText('Standard');
    expect(screen.queryByRole('button', { name: /invoiceTemplates.newTemplate/ })).toBeNull();
  });
});

describe('InvoiceTemplateNew', () => {
  it('creates from the chosen template and opens it', async () => {
    getMock.mockResolvedValue([
      summary(),
      summary({ id: 'ivt_000000000002', name: 'Modern', isDefault: false }),
    ]);
    postMock.mockResolvedValue(summary({ id: 'ivt_new' }));
    wrap(
      <InvoiceTemplateNew />,
      '/settings/invoice-templates/new',
      '/settings/invoice-templates/new',
    );
    await screen.findByText('Modern');
    fireEvent.click(screen.getByRole('button', { name: /invoiceTemplates.newTemplate/ }));
    expect(screen.getByText('invoiceTemplates.nameRequired')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('invoiceTemplates.name'), {
      target: { value: ' Blue ' },
    });
    fireEvent.change(screen.getByLabelText('invoiceTemplates.startFrom'), {
      target: { value: 'ivt_000000000002' },
    });
    fireEvent.click(screen.getByRole('button', { name: /invoiceTemplates.newTemplate/ }));
    await screen.findByText('opened');
    expect(postMock).toHaveBeenCalledWith('/v1/invoice-templates', {
      name: 'Blue',
      fromTemplateId: 'ivt_000000000002',
    });
  });
});

describe('InvoiceTemplateDetail', () => {
  const detail = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    ...summary({ id: 'ivt_x', name: 'Blue', isSystem: false, isDefault: false }),
    currentRevision: {
      id: 'ivr_1',
      revision: 1,
      document: DEFAULT_INVOICE_DOCUMENTS.classic,
      letterheadSha256: null,
    },
    warnings: [],
    zeroRateInUse: false,
    companyCurrency: 'EUR',
    assignedFleets: 2,
    assignedDrivers: 1,
    ...overrides,
  });

  function open(): void {
    wrap(
      <InvoiceTemplateDetail />,
      '/settings/invoice-templates/ivt_x',
      '/settings/invoice-templates/:id',
    );
  }

  it('makes a template the default', async () => {
    getMock.mockResolvedValue(detail());
    putMock.mockResolvedValue(detail({ isDefault: true }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: /invoiceTemplates.makeDefault/ }));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/invoice-templates/ivt_x/default', {});
    });
    expect(
      screen.getByText(
        `invoiceTemplates.assignedCount:${JSON.stringify({
          fleets: 'invoiceTemplates.assignedFleets:{"count":2}',
          drivers: 'invoiceTemplates.assignedDrivers:{"count":1}',
        })}`,
      ),
    ).toBeTruthy();
  });

  it('archives after confirmation', async () => {
    getMock.mockResolvedValue(detail());
    postMock.mockResolvedValue(detail({ archivedAt: '2026-12-02' }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: /invoiceTemplates.archive/ }));
    expect(postMock).not.toHaveBeenCalled();
    const buttons = screen.getAllByRole('button', { name: /invoiceTemplates.archive/ });
    fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/invoice-templates/ivt_x/archive', {});
    });
  });

  it('shows why the archive was refused after the dialog closed, until the next try', async () => {
    getMock.mockResolvedValue(detail());
    postMock.mockRejectedValue(
      new ApiError(409, { code: 'INVOICE_TEMPLATE_IN_USE', error: 'It is assigned' }),
    );
    open();
    const archive = (): HTMLElement[] =>
      screen.getAllByRole('button', { name: /invoiceTemplates.archive/ });
    fireEvent.click(await screen.findByRole('button', { name: /invoiceTemplates.archive/ }));
    fireEvent.click(archive().at(-1) as HTMLElement);
    expect((await screen.findByRole('alert')).textContent).toBe('It is assigned');
    expect(screen.queryByText('invoiceTemplates.archiveConfirm')).toBeNull();
    fireEvent.click(archive()[0] as HTMLElement);
    await waitFor(() => {
      expect(screen.queryByText('It is assigned')).toBeNull();
    });
  });

  it('offers Restore only on an archived template and no archive on the default', async () => {
    getMock.mockResolvedValue(detail({ archivedAt: '2026-12-02' }));
    open();
    expect(await screen.findByRole('button', { name: /invoiceTemplates.restore/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /invoiceTemplates.makeDefault/ })).toBeNull();
    cleanup();
    getMock.mockResolvedValue(detail({ isDefault: true }));
    open();
    await screen.findByTestId('template-editor');
    expect(screen.queryByRole('button', { name: /invoiceTemplates.archive/ })).toBeNull();
  });
});

describe('InvoiceTemplates exemption note banner (OD-17)', () => {
  afterEach(() => {
    cleanup();
  });

  it('names every template that will issue 0 % lines without the exemption note', async () => {
    getMock.mockResolvedValue([
      summary({ exemptionNoteMissing: true }),
      summary({
        id: 'ivt_x',
        name: 'Fleet',
        isSystem: false,
        isDefault: false,
        exemptionNoteMissing: true,
      }),
      summary({
        id: 'ivt_y',
        name: 'Other',
        isSystem: false,
        isDefault: false,
        exemptionNoteMissing: false,
      }),
    ]);
    wrap(<InvoiceTemplates />, '/settings/invoice-templates');
    const banner = await screen.findByTestId('exemption-note-missing');
    expect(banner.textContent).toContain('Standard, Fleet');
    expect(banner.textContent).not.toContain('Other');
  });

  it('shows no banner while every template has its note', async () => {
    getMock.mockResolvedValue([summary({ exemptionNoteMissing: false })]);
    wrap(<InvoiceTemplates />, '/settings/invoice-templates');
    await screen.findAllByText('Standard');
    expect(screen.queryByTestId('exemption-note-missing')).toBeNull();
  });
});
