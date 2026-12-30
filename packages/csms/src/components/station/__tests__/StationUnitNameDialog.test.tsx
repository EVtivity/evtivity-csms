// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { postMock, toastMock } = vi.hoisted(() => ({ postMock: vi.fn(), toastMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key} ${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { post: postMock },
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { ApiError } from '@/lib/api';
import { emptyUnitDraft, StationUnitNameDialog, type UnitNameDraft } from '../station-unit-actions';

function Dialog(): React.JSX.Element {
  const [draft, setDraft] = useState<UnitNameDraft | null>(emptyUnitDraft);
  return <StationUnitNameDialog stationId="sta_1" draft={draft} onDraftChange={setDraft} />;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StationUnitNameDialog', () => {
  it('takes a long name whole, says that it is too long and does not save it', async () => {
    postMock.mockResolvedValue({});
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Dialog />
      </QueryClientProvider>,
    );
    const field = screen.getByLabelText<HTMLInputElement>('stationUnits.unitName');
    expect(field.maxLength).toBe(-1);
    fireEvent.change(field, { target: { value: 'x'.repeat(60) } });
    expect(field.value).toHaveLength(60);
    expect(screen.getByText('stationUnits.unitNameTooLong {"max":50,"count":60}')).toBeTruthy();
    const form = field.closest('form') as HTMLFormElement;
    fireEvent.submit(form);
    expect(postMock).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: 'x'.repeat(50) } });
    fireEvent.submit(form);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(1);
    });
  });

  it('says at the field that another unit has the name, until it changes', async () => {
    postMock.mockRejectedValue(
      new ApiError(409, { error: 'name in use', code: 'STATION_UNIT_NAME_IN_USE' }),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Dialog />
      </QueryClientProvider>,
    );
    const field = screen.getByLabelText<HTMLInputElement>('stationUnits.unitName');
    fireEvent.change(field, { target: { value: 'BOX 1' } });
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(field.getAttribute('aria-invalid')).toBe('true');
    });
    expect(screen.getAllByText('name in use')).toHaveLength(1);
    expect(toastMock).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'BOX 2' } });
    expect(screen.queryByText('name in use')).toBeNull();
  });
});
