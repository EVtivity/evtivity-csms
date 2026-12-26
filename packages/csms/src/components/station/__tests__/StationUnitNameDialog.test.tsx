// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key} ${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => ({
  api: { post: postMock },
  ApiError: class ApiError extends Error {},
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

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
});
