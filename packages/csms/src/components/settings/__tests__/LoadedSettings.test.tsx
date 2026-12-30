// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { ApiError } from '@/lib/api';
import { LoadedSettings } from '../LoadedSettings';

afterEach(cleanup);

it.each([
  [403, false],
  [404, false],
  [500, true],
])('says after a %s that did not load the settings what is wrong', (status, retry) => {
  render(
    <MemoryRouter>
      <LoadedSettings
        settings={undefined}
        loadFailed
        error={new ApiError(status, null)}
        onRetry={vi.fn()}
      >
        {() => <p>form</p>}
      </LoadedSettings>
    </MemoryRouter>,
  );
  expect(screen.queryByTestId('error-state') != null).toBe(retry);
  expect(screen.queryByRole('button', { name: 'common.retry' }) != null).toBe(retry);
  expect(screen.queryByText('form')).toBeNull();
});
