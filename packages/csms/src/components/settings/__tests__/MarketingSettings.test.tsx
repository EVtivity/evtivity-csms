// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', () => ({ api: { put: vi.fn(), get: vi.fn() } }));
vi.mock('@/lib/auth', () => ({
  useAuth: () => null,
  useHasPermission: () => true,
  useHasCompanyWidePermission: () => true,
}));

import { MarketingSettings } from '../MarketingSettings';

afterEach(cleanup);

it('says at once that a stored ID of another Google product is not used', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MarketingSettings
        settings={{ 'marketing.gtagPortal': 'AW-1234567890', 'marketing.gtagCsms': 'G-ABCDEF1234' }}
      />
    </QueryClientProvider>,
  );
  expect(screen.getAllByText('settings.gtagNotUsed')).toHaveLength(1);
  expect(screen.getByLabelText('settings.gtagPortal').getAttribute('aria-invalid')).toBe('true');
});
