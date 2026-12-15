// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { LetterheadField } from '../LetterheadField';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// The write buttons read the viewer's permissions: this viewer holds them all.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', () => ({
  api: { post: vi.fn() },
  ApiError: class ApiError extends Error {},
}));

afterEach(cleanup);

describe('LetterheadField', () => {
  it('keeps the upload icon and its label on one line', () => {
    render(<LetterheadField letterheadSha256={null} onChange={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'invoiceTemplates.letterheadUpload' });
    const icon = button.querySelector('svg');
    const row = icon?.parentElement;
    expect(row?.className).toContain('flex');
    expect(row?.className).toContain('items-center');
    expect(row?.textContent).toBe('invoiceTemplates.letterheadUpload');
  });
});
