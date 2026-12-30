// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: () => new Promise(() => {}), post: postMock },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true, useHasAllSiteAccess: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { ApiError } from '@/lib/api';
import { DriverCreate } from '../DriverCreate';
import { SiteCreate } from '../SiteCreate';

afterEach(() => {
  cleanup();
  postMock.mockReset();
});

function type(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
const submit = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
};

describe.each([
  {
    form: 'Create Driver',
    page: <DriverCreate />,
    fill: () => {
      type('drivers.firstName', 'Ada');
      type('drivers.lastName', 'L');
      type('common.email', 'ada@refused.example');
    },
    label: 'common.email',
    field: 'email',
  },
  {
    form: 'Create Site',
    page: <SiteCreate />,
    fill: () => {
      type('common.name', 'North');
      // An address the form takes and the server refuses.
      type('sites.contactEmail', 'ada@refused.example');
    },
    label: 'sites.contactEmail',
    field: 'contactEmail',
  },
])('$form after a refusal by the server', ({ page, fill, label, field }) => {
  it('shows the reason at the field and sends the corrected form', async () => {
    postMock.mockRejectedValue(
      new ApiError(400, {
        error: 'body/x must match format "email"',
        code: 'VALIDATION_ERROR',
        details: { [field]: 'must match format "email"' },
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>{page}</MemoryRouter>
      </QueryClientProvider>,
    );
    fill();
    submit();
    expect(await screen.findByText('validation.email')).toBeTruthy();

    type(label, 'ada@example.com');
    expect(screen.queryByText('validation.email')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(2);
    });
    expect(postMock.mock.calls[1]?.[1]).toMatchObject({ [field]: 'ada@example.com' });

    // The same values can be sent again too: the reason may be gone on the server.
    await screen.findByRole('alert');
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(3);
    });
  });
});
