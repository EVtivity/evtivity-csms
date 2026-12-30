// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock } = vi.hoisted(() => {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return { getMock: vi.fn() };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: () => Promise.resolve({}) },
}));

import { ApiError } from '@/lib/api';
import { ToastProvider } from '@/components/ui/toast';
import { ConfigTemplateDetail } from '../ConfigTemplateDetail';
import { ConfigTemplatePushDetail } from '../ConfigTemplatePushDetail';
import { ConformanceDetail } from '../ConformanceDetail';
import { DriverDetail } from '../DriverDetail';
import { FirmwareCampaignDetail } from '../FirmwareCampaignDetail';
import { FirmwareCampaignProgressDetail } from '../FirmwareCampaignProgressDetail';
import { InvoiceDetail } from '../InvoiceDetail';
import { SmartChargingPushDetail } from '../SmartChargingPushDetail';
import { SmartChargingTemplateDetail } from '../SmartChargingTemplateDetail';
import { SupportCaseDetail } from '../SupportCaseDetail';
import { VehicleDetail } from '../VehicleDetail';
import appSource from '@/App.tsx?raw';

afterEach(cleanup);

const PAGES = [
  ['a configuration template', '/x/:id', ConfigTemplateDetail],
  ['a configuration push', '/x/:pushId', ConfigTemplatePushDetail],
  ['a conformance run', '/x/:runId', ConformanceDetail],
  ['a driver', '/x/:id', DriverDetail],
  ['a firmware campaign', '/x/:id', FirmwareCampaignDetail],
  ['a firmware campaign progress', '/x/:id', FirmwareCampaignProgressDetail],
  ['an invoice', '/x/:id', InvoiceDetail],
  ['a charging profile push', '/x/:pushId', SmartChargingPushDetail],
  ['a charging profile template', '/x/:id', SmartChargingTemplateDetail],
  ['a support case', '/x/:id', SupportCaseDetail],
  ['a vehicle', '/x/:vehicleId/:id', VehicleDetail],
] as const;

function show(path: string, Page: () => React.JSX.Element, error: Error): void {
  getMock.mockRejectedValue(error);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter initialEntries={[path.replace(/:\w+/g, '1')]}>
          <Routes>
            <Route path={path} element={<Page />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe.each(PAGES)('the page of %s that does not load', (_name, path, Page) => {
  it('says "not found" for a 404, without Retry', async () => {
    show(path, Page, new ApiError(404, { error: 'Not there', code: 'RECORD_NOT_FOUND' }));
    expect(await screen.findByText('Not there')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull();
  });

  it('says "not found" for an id of the wrong form too', async () => {
    show(path, Page, new ApiError(400, { error: 'Bad id', code: 'VALIDATION_ERROR' }));
    expect(await screen.findByText('common.recordNotFound')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull();
  });

  it.each([
    ['a server error', new ApiError(500, null)],
    ['no connection', new TypeError('Failed to fetch')],
  ])('says that it could not be loaded for %s, and Retry asks again', async (_kind, error) => {
    show(path, Page, error);
    const retry = await screen.findByRole('button', { name: 'common.retry' });
    expect(screen.getByText('common.loadError')).toBeTruthy();
    getMock.mockClear();
    fireEvent.click(retry);
    await waitFor(() => {
      expect(getMock).toHaveBeenCalled();
    });
  });
});

describe('the create pages a link never offers to a reader', () => {
  it.each([
    ['sites/new', 'sites:write'],
    ['drivers/:id/vehicles/new', 'drivers:write'],
  ])('%s needs %s', (path, permission) => {
    const at = appSource.indexOf(`path="${path}"`);
    expect(appSource.slice(at, at + 160)).toContain(`requiredPermission="${permission}"`);
  });
});
