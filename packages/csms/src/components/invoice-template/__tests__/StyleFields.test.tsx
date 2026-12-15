// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';

const { postMock, sendMock } = vi.hoisted(() => ({ postMock: vi.fn(), sendMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && Object.keys(opts).length > 0 ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));
// The write buttons read the viewer's permissions: this viewer holds them all.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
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
    api: { post: postMock },
    ApiError,
    getApiErrorCode: (err: unknown) =>
      err instanceof ApiError ? ((err.body as { code?: string }).code ?? null) : null,
  };
});
vi.mock('@evtivity/lib/storage-upload', () => ({ sendStorageUpload: sendMock }));

import { StyleFields } from '../StyleFields';
import { ApiError } from '@/lib/api';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderFields(
  overrides: Partial<InvoiceTemplateDocument> = {},
  letterhead: string | null = null,
): { onChange: ReturnType<typeof vi.fn>; onLetterhead: ReturnType<typeof vi.fn> } {
  const onChange = vi.fn();
  const onLetterhead = vi.fn();
  render(
    <StyleFields
      document={{ ...structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic), ...overrides }}
      onChange={onChange}
      letterheadSha256={letterhead}
      onLetterheadChange={onLetterhead}
      language="de"
      currency="EUR"
    />,
  );
  return { onChange, onLetterhead };
}

describe('StyleFields', () => {
  it('refuses a modern accent color below 4.5:1 on white', () => {
    renderFields({ style: 'modern', accentColor: '#ffff00' });
    expect(screen.getByTestId('accent-contrast-error')).toBeTruthy();
    cleanup();
    // Classic prints no text in the accent.
    renderFields({ accentColor: '#ffff00' });
    expect(screen.queryByTestId('accent-contrast-error')).toBeNull();
    cleanup();
    renderFields({ style: 'modern', accentColor: '#2563eb' });
    expect(screen.queryByTestId('accent-contrast-error')).toBeNull();
  });

  it('lists every font, the sans-serif and serif families in their own groups', () => {
    const { onChange } = renderFields();
    const select = screen.getByLabelText('invoiceTemplates.font');
    const groups = Array.from(select.querySelectorAll('optgroup')).map((g) => ({
      label: g.label,
      fonts: Array.from(g.querySelectorAll('option')).map((o) => o.value),
    }));
    expect(groups).toEqual([
      {
        label: 'invoiceTemplates.fontGroups.sansSerif',
        fonts: ['helvetica', 'notoSans', 'inter', 'roboto', 'openSans', 'ibmPlexSans'],
      },
      {
        label: 'invoiceTemplates.fontGroups.serif',
        fonts: ['notoSerif', 'sourceSerif4', 'merriweather'],
      },
    ]);
    expect(select.querySelector('option[value="sourceSerif4"]')?.textContent).toBe(
      'invoiceTemplates.fonts.sourceSerif4',
    );
    fireEvent.change(select, { target: { value: 'merriweather' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ font: 'merriweather' }));
  });

  it('shows the number format on an example amount', () => {
    renderFields({ numberFormat: 'apostropheDot' });
    expect(screen.getByTestId('number-format-example').textContent).toContain("1'234.56");
  });

  it('shows no unverified note for a DIN 5008 preset', () => {
    renderFields({ addressPreset: 'din5008A' });
    expect(screen.queryByText('invoiceTemplates.addressPresetUnverified')).toBeNull();
  });

  it('offers Print Fold Marks only with a DIN 5008 form, unchecked by default', () => {
    renderFields();
    expect(screen.queryByLabelText('invoiceTemplates.printFoldMarks')).toBeNull();
    cleanup();
    const { onChange } = renderFields({ addressPreset: 'din5008B' });
    const box = screen.getByLabelText('invoiceTemplates.printFoldMarks');
    expect(box).toHaveProperty('checked', false);
    expect(box.getAttribute('aria-describedby')).toBe('invoice-fold-marks-help');
    expect(screen.getByText('invoiceTemplates.printFoldMarksHelp').id).toBe(
      'invoice-fold-marks-help',
    );
    fireEvent.click(box);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ addressPreset: 'din5008B', printFoldMarks: true }),
    );
    cleanup();
    const unchecking = renderFields({ addressPreset: 'din5008A', printFoldMarks: true });
    const checked = screen.getByLabelText('invoiceTemplates.printFoldMarks');
    expect(checked).toHaveProperty('checked', true);
    fireEvent.click(checked);
    expect(unchecking.onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ printFoldMarks: false }),
    );
  });

  it('allows seller details on the letterhead only with a letterhead', () => {
    renderFields();
    const box = screen.getByLabelText('invoiceTemplates.sellerOnLetterhead');
    expect(box).toHaveProperty('disabled', true);
    cleanup();
    renderFields({}, 'a'.repeat(64));
    const enabled = screen.getByLabelText('invoiceTemplates.sellerOnLetterhead');
    expect(enabled).toHaveProperty('disabled', false);
  });

  it('turns seller details off when the letterhead is removed', () => {
    const { onChange, onLetterhead } = renderFields(
      { letterheadCarriesSellerDetails: true },
      'a'.repeat(64),
    );
    fireEvent.click(screen.getByRole('button', { name: 'invoiceTemplates.letterheadRemove' }));
    expect(onLetterhead).toHaveBeenCalledWith(null);
    expect(
      (onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument).letterheadCarriesSellerDetails,
    ).toBe(false);
  });
});

describe('LetterheadField upload', () => {
  const pdf = (): File => new File(['%PDF-1.7'], 'head.pdf', { type: 'application/pdf' });

  it('uploads, confirms and names the clean letterhead', async () => {
    postMock
      .mockResolvedValueOnce({
        uploadUrl: 'u',
        uploadMethod: 'PUT',
        fields: {},
        uploadHeaders: {},
        s3Key: 'k',
      })
      .mockResolvedValueOnce({ sha256: 'b'.repeat(64), byteSize: 8 });
    sendMock.mockResolvedValue({ ok: true });
    const { onLetterhead } = renderFields();
    fireEvent.change(document.getElementById('invoice-letterhead-file') as HTMLInputElement, {
      target: { files: [pdf()] },
    });
    await waitFor(() => {
      expect(onLetterhead).toHaveBeenCalledWith('b'.repeat(64));
    });
    expect(postMock.mock.calls[1]).toEqual([
      '/v1/invoice-templates/letterheads/confirm',
      { s3Key: 'k' },
    ]);
  });

  it('names the reason of a refused letterhead', async () => {
    postMock
      .mockResolvedValueOnce({
        uploadUrl: 'u',
        uploadMethod: 'PUT',
        fields: {},
        uploadHeaders: {},
        s3Key: 'k',
      })
      .mockRejectedValueOnce(
        new ApiError(400, { code: 'INVOICE_LETTERHEAD_REJECTED', details: { reason: 'not_a4' } }),
      );
    sendMock.mockResolvedValue({ ok: true });
    renderFields();
    fireEvent.change(document.getElementById('invoice-letterhead-file') as HTMLInputElement, {
      target: { files: [pdf()] },
    });
    expect(await screen.findByText(/invoiceTemplates\.letterheadReasons\.not_a4/)).toBeTruthy();
  });

  it('disables the upload when no storage is configured', async () => {
    postMock.mockRejectedValueOnce(new ApiError(400, { code: 'STORAGE_NOT_CONFIGURED' }));
    renderFields();
    fireEvent.change(document.getElementById('invoice-letterhead-file') as HTMLInputElement, {
      target: { files: [pdf()] },
    });
    expect(await screen.findByText('invoiceTemplates.letterheadStorageMissing')).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: /invoiceTemplates.letterheadUpload/,
      }),
    ).toHaveProperty('disabled', true);
  });

  it('refuses a file over 2 MB before any request', () => {
    renderFields();
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'big.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(document.getElementById('invoice-letterhead-file') as HTMLInputElement, {
      target: { files: [big] },
    });
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByText(/invoiceTemplates\.letterheadReasons\.too_large/)).toBeTruthy();
  });
});
