// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router';

// A translated error code must differ from its key, as getErrorMessage only uses a translation.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      key.startsWith('errors.')
        ? `translated:${key}`
        : opts != null && 'document' in opts
          ? `${key}:${String(opts['document'])}`
          : opts != null && 'path' in opts
            ? `${key}:${String(opts['path'])}`
            : opts != null && 'language' in opts
              ? `${key}:${String(opts['language'])}`
              : key,
    i18n: { language: 'de' },
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

const { api, ApiError, permission } = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return {
    ApiError,
    api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
    permission: { write: true },
  };
});
vi.mock('@/lib/api', () => ({
  api,
  ApiError,
  getApiErrorCode: (err: unknown) =>
    err instanceof ApiError ? ((err.body as { code?: string } | null)?.code ?? null) : null,
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (p: string) => (p === 'legalDocuments:write' ? permission.write : true),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));
vi.mock('@/components/wysiwyg-editor', () => ({
  WysiwygEditor: ({ value }: { value: string }) => (
    <textarea data-testid="wysiwyg" value={value} readOnly />
  ),
}));

import type { LegalDocumentDetail, LegalDocumentSummary } from '@/lib/legal-documents';
import { LegalDocumentsSettings } from '@/components/settings/LegalDocumentsSettings';
import { LegalDocumentDetail as LegalDocumentPage } from '@/pages/LegalDocumentDetail';

function summary(over: Partial<LegalDocumentSummary> & { key: string }): LegalDocumentSummary {
  return {
    id: `ldc_${over.key}`,
    names: { en: over.key },
    system: false,
    sortOrder: 0,
    archivedAt: null,
    requirement: 'none',
    currentVersion: 1,
    currentPublishedAt: '2026-12-01T00:00:00.000Z',
    hasDraft: false,
    ...over,
  };
}

const TERMS = summary({
  key: 'terms_of_service',
  names: { en: 'Terms of Service', de: 'Nutzungsbedingungen' },
  system: true,
});
const PRIVACY = summary({
  key: 'privacy_policy',
  names: { en: 'Privacy Policy', de: 'Datenschutzerklärung' },
  system: true,
  sortOrder: 1,
});
const RULES = summary({
  key: 'charging-rules',
  names: { en: 'Charging Rules', de: 'Laderegeln' },
  sortOrder: 2,
  hasDraft: true,
});
const HOUSE = summary({
  key: 'house-rules',
  names: { en: 'House Rules' },
  sortOrder: 3,
  archivedAt: '2026-12-02T00:00:00.000Z',
  requirement: 'accept',
});

function detail(doc: LegalDocumentSummary): LegalDocumentDetail {
  return {
    ...doc,
    draft: null,
    draftUpdatedAt: null,
    current: {
      id: 'ldv_1',
      number: 1,
      requiresRenewal: false,
      changeNote: null,
      publishedAt: '2026-12-01T00:00:00.000Z',
      publishedByUserId: null,
      publishedByName: null,
      texts: { en: `<p>${doc.key}</p>` },
    },
    template: doc.system ? { en: '<p>template</p>' } : null,
  };
}

function serve(list: LegalDocumentSummary[]): void {
  api.get.mockImplementation((url: string) => {
    if (url === '/v1/legal-documents') return Promise.resolve({ data: list });
    if (url.includes('/versions')) return Promise.resolve({ data: [], total: 0 });
    if (url.includes('/publish-impact')) {
      return Promise.resolve({ activeDrivers: 9, driversAsked: 4, nextVersion: 2 });
    }
    const key = decodeURIComponent(url.replace('/v1/legal-documents/', ''));
    const doc = list.find((d) => d.key === key);
    return doc == null
      ? Promise.reject(new ApiError(404, { code: 'LEGAL_DOCUMENT_NOT_FOUND' }))
      : Promise.resolve(detail(doc));
  });
}

function renderPath(path: string): void {
  window.history.pushState({}, '', path);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <BrowserRouter>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/settings" element={<LegalDocumentsSettings />} />
          <Route path="/settings/legal-documents/:key" element={<LegalDocumentPage />} />
        </Routes>
      </QueryClientProvider>
    </BrowserRouter>,
  );
}

function renderAt(search: string): void {
  renderPath(`/settings${search}`);
}

function renderDocument(key: string): void {
  renderPath(`/settings/legal-documents/${key}`);
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  permission.write = true;
});
afterEach(cleanup);

describe('Legal Documents list', () => {
  it('lists the active documents in order with their names in the UI language and a draft badge', async () => {
    serve([TERMS, PRIVACY, RULES, HOUSE]);
    renderAt('?tab=content');
    const rows = await screen.findAllByTestId(/^legal-document-row-/);
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual([
      'legal-document-row-terms_of_service',
      'legal-document-row-privacy_policy',
      'legal-document-row-charging-rules',
    ]);
    const terms = screen.getByTestId('legal-document-row-terms_of_service');
    const rules = screen.getByTestId('legal-document-row-charging-rules');
    expect(within(terms).getByText('Nutzungsbedingungen')).toBeTruthy();
    expect(within(rules).getByText('Laderegeln')).toBeTruthy();
    expect(within(rules).getByText('legalDocuments.documents.draftBadge')).toBeTruthy();
    expect(within(terms).queryByText('legalDocuments.documents.draftBadge')).toBeNull();
    expect(within(terms).getByText('legalDocuments.requirement.options.none')).toBeTruthy();
  });

  it('moves one document up or down in the order stored now', async () => {
    serve([TERMS, PRIVACY, RULES]);
    api.put.mockResolvedValue({ changed: true });
    renderAt('?tab=content');
    const rules = await screen.findByTestId('legal-document-row-charging-rules');
    fireEvent.click(within(rules).getByRole('button', { name: 'legalDocuments.documents.moveUp' }));
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith('/v1/legal-documents/order', {
        move: { key: 'charging-rules', by: -1 },
      });
    });
    const terms = screen.getByTestId('legal-document-row-terms_of_service');
    expect(
      within(terms)
        .getByRole('button', { name: 'legalDocuments.documents.moveUp' })
        .hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.click(
      within(terms).getByRole('button', { name: 'legalDocuments.documents.moveDown' }),
    );
    await waitFor(() => {
      expect(api.put).toHaveBeenLastCalledWith('/v1/legal-documents/order', {
        move: { key: 'terms_of_service', by: 1 },
      });
    });
  });

  it('offers Archive only for documents an operator added and sends it after the confirmation', async () => {
    serve([TERMS, PRIVACY, RULES]);
    api.post.mockResolvedValue({ changed: true });
    renderAt('?tab=content');
    const rules = await screen.findByTestId('legal-document-row-charging-rules');
    for (const key of ['terms_of_service', 'privacy_policy']) {
      const row = screen.getByTestId(`legal-document-row-${key}`);
      expect(
        within(row).queryByRole('button', { name: 'legalDocuments.documents.archive' }),
      ).toBeNull();
    }
    fireEvent.click(
      within(rules).getByRole('button', { name: 'legalDocuments.documents.archive' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText('legalDocuments.documents.archiveDescription:Laderegeln'),
    ).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole('button', { name: /legalDocuments.documents.archive/ }),
    );
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/v1/legal-documents/charging-rules/archive', {});
    });
  });

  it('shows the refusal of a system document archive', async () => {
    serve([TERMS, PRIVACY, RULES]);
    api.post.mockRejectedValue(new ApiError(400, { code: 'LEGAL_DOCUMENT_SYSTEM' }));
    renderAt('?tab=content');
    const rules = await screen.findByTestId('legal-document-row-charging-rules');
    fireEvent.click(
      within(rules).getByRole('button', { name: 'legalDocuments.documents.archive' }),
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: /legalDocuments.documents.archive/ }),
    );
    expect(await within(dialog).findByText('translated:errors.LEGAL_DOCUMENT_SYSTEM')).toBeTruthy();
  });

  it('hides every write control without legalDocuments:write', async () => {
    permission.write = false;
    serve([TERMS, PRIVACY, RULES, HOUSE]);
    renderAt('?tab=content');
    await screen.findByTestId('legal-document-row-charging-rules');
    expect(screen.queryByTestId('legal-add-document')).toBeNull();
    expect(screen.queryByRole('button', { name: 'legalDocuments.documents.moveUp' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'legalDocuments.documents.archive' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.documents.archivedTitle/ }));
    expect(screen.getByTestId('legal-archived-row-house-rules')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'legalDocuments.documents.unarchive' })).toBeNull();
  });

  it('disables Add Document with a note at 20 active documents', async () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      summary({ key: `doc-${String(i)}`, sortOrder: i }),
    );
    serve(many);
    renderAt('?tab=content');
    await screen.findByTestId('legal-document-row-doc-0');
    expect(screen.getByTestId('legal-add-document').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('legal-limit-note')).toBeTruthy();
    cleanup();
    serve(many.slice(0, 19));
    renderAt('?tab=content');
    await screen.findByTestId('legal-document-row-doc-0');
    expect(screen.getByTestId('legal-add-document').hasAttribute('disabled')).toBe(false);
    expect(screen.queryByTestId('legal-limit-note')).toBeNull();
  });
});

describe('Add Document', () => {
  const NAME = 'legalDocuments.documents.nameIn:Deutsch';

  it('has exactly two fields, the name in the UI language and the key', async () => {
    serve([TERMS, PRIVACY]);
    renderAt('?tab=content');
    fireEvent.click(await screen.findByTestId('legal-add-document'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByRole('textbox')).toHaveLength(2);
    expect(within(dialog).getByLabelText(NAME)).toBeTruthy();
    expect(within(dialog).getByLabelText('legalDocuments.documents.key')).toBeTruthy();
    expect(within(dialog).queryByLabelText('legalDocuments.documents.nameEnglish')).toBeNull();
  });

  it('suggests the key from the name, keeps an edited key and sends the name in the UI language', async () => {
    serve([TERMS, PRIVACY]);
    api.post.mockResolvedValue({ id: 'ldc_x', key: 'site-rules', names: {}, sortOrder: 2 });
    renderAt('?tab=content');
    fireEvent.click(await screen.findByTestId('legal-add-document'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(NAME), {
      target: { value: 'Laderegeln' },
    });
    const key = within(dialog).getByLabelText<HTMLInputElement>('legalDocuments.documents.key');
    expect(key.value).toBe('laderegeln');
    expect(
      within(dialog).getByText('legalDocuments.documents.keyHelp:/legal/laderegeln'),
    ).toBeTruthy();
    fireEvent.change(key, { target: { value: 'site-rules' } });
    fireEvent.change(within(dialog).getByLabelText(NAME), {
      target: { value: 'Standortregeln ' },
    });
    expect(key.value).toBe('site-rules');
    fireEvent.click(within(dialog).getByRole('button', { name: /legalDocuments.documents.add/ }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/v1/legal-documents', {
        key: 'site-rules',
        names: { de: 'Standortregeln' },
      });
    });
  });

  it('suggests document-<n> for a name without Latin letters, skipping taken keys', async () => {
    serve([TERMS, PRIVACY, summary({ key: 'document-1', sortOrder: 2 })]);
    renderAt('?tab=content');
    fireEvent.click(await screen.findByTestId('legal-add-document'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(NAME), { target: { value: '充电规则' } });
    const key = within(dialog).getByLabelText<HTMLInputElement>('legalDocuments.documents.key');
    expect(key.value).toBe('document-2');
  });

  it('requires the name before it sends', async () => {
    serve([TERMS, PRIVACY]);
    renderAt('?tab=content');
    fireEvent.click(await screen.findByTestId('legal-add-document'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('legalDocuments.documents.key'), {
      target: { value: 'house-rules' },
    });
    fireEvent.change(within(dialog).getByLabelText(NAME), { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /legalDocuments.documents.add/ }));
    expect(within(dialog).getAllByText('validation.required')).toHaveLength(1);
    expect(within(dialog).getByLabelText(NAME).getAttribute('aria-invalid')).toBe('true');
    // Only the submit with a name sends: the empty one before it sent nothing.
    api.post.mockResolvedValue({ id: 'ldc_x', key: 'house-rules', names: {}, sortOrder: 2 });
    fireEvent.change(within(dialog).getByLabelText(NAME), { target: { value: 'Hausordnung' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /legalDocuments.documents.add/ }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledTimes(1);
    });
    expect(api.post).toHaveBeenCalledWith('/v1/legal-documents', {
      key: 'house-rules',
      names: { de: 'Hausordnung' },
    });
  });

  it('requires a key that is present, valid and free before it sends', async () => {
    serve([
      TERMS,
      PRIVACY,
      summary({ key: 'old-rules', sortOrder: 2, archivedAt: '2026-12-01T00:00:00Z' }),
    ]);
    renderAt('?tab=content');
    fireEvent.click(await screen.findByTestId('legal-add-document'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(NAME), { target: { value: 'Regeln' } });
    const key = within(dialog).getByLabelText('legalDocuments.documents.key');
    const submit = within(dialog).getByRole('button', { name: /legalDocuments.documents.add/ });
    fireEvent.change(key, { target: { value: '' } });
    fireEvent.click(submit);
    expect(within(dialog).getByText('validation.required')).toBeTruthy();
    expect(key.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(key, { target: { value: 'Bad Key' } });
    expect(within(dialog).getByText('legalDocuments.documents.keyInvalid')).toBeTruthy();
    // An archived document's key is never reused.
    fireEvent.change(key, { target: { value: 'old-rules' } });
    expect(within(dialog).getByText('legalDocuments.documents.keyTaken')).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('suggests a free key for "Terms of Service" and refuses a typed reserved key (case 690)', async () => {
    serve([TERMS, PRIVACY]);
    renderAt('?tab=content');
    fireEvent.click(await screen.findByTestId('legal-add-document'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(NAME), {
      target: { value: 'Terms of Service' },
    });
    const keyInput = within(dialog).getByLabelText<HTMLInputElement>(
      'legalDocuments.documents.key',
    );
    expect(keyInput.value).toBe('terms-of-service-2');
    fireEvent.change(keyInput, { target: { value: 'privacy-policy' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /legalDocuments.documents.add/ }));
    expect(within(dialog).getByText('legalDocuments.documents.keyReserved')).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('shows the 20-document limit and the key problems the API answers', async () => {
    serve([TERMS, PRIVACY]);
    api.post.mockRejectedValueOnce(
      new ApiError(400, { code: 'LEGAL_DOCUMENT_LIMIT', details: { limit: 20 } }),
    );
    api.post.mockRejectedValueOnce(
      new ApiError(400, { code: 'VALIDATION_ERROR', details: { problems: ['key_taken'] } }),
    );
    renderAt('?tab=content');
    fireEvent.click(await screen.findByTestId('legal-add-document'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(NAME), {
      target: { value: 'Rules' },
    });
    const submit = within(dialog).getByRole('button', { name: /legalDocuments.documents.add/ });
    fireEvent.click(submit);
    expect(await within(dialog).findByText('translated:errors.LEGAL_DOCUMENT_LIMIT')).toBeTruthy();
    fireEvent.click(submit);
    expect(await within(dialog).findByText('legalDocuments.documents.keyTaken')).toBeTruthy();
    api.post.mockRejectedValueOnce(
      new ApiError(400, { code: 'VALIDATION_ERROR', details: { problems: ['key_reserved'] } }),
    );
    fireEvent.click(submit);
    expect(await within(dialog).findByText('legalDocuments.documents.keyReserved')).toBeTruthy();
  });
});

describe('Archived documents', () => {
  it('lists them collapsed and unarchives after a confirmation with the drivers asked', async () => {
    serve([TERMS, PRIVACY, HOUSE]);
    api.post.mockResolvedValue({ changed: true });
    renderAt('?tab=content');
    await screen.findByTestId('legal-document-row-terms_of_service');
    expect(screen.queryByTestId('legal-document-row-house-rules')).toBeNull();
    expect(screen.queryByTestId('legal-archived-row-house-rules')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.documents.archivedTitle/ }));
    const row = screen.getByTestId('legal-archived-row-house-rules');
    fireEvent.click(
      within(row).getByRole('button', { name: 'legalDocuments.documents.unarchive' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByTestId('legal-impact-count')).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith(
      '/v1/legal-documents/house-rules/publish-impact?change=unarchive',
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: /legalDocuments.documents.unarchive/ }),
    );
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/v1/legal-documents/house-rules/unarchive', {});
    });
  });

  it('asks no impact for a Show Only document and shows the limit refusal', async () => {
    serve([TERMS, PRIVACY, { ...HOUSE, requirement: 'none' }]);
    api.post.mockRejectedValue(new ApiError(400, { code: 'LEGAL_DOCUMENT_LIMIT' }));
    renderAt('?tab=content');
    await screen.findByTestId('legal-document-row-terms_of_service');
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.documents.archivedTitle/ }));
    fireEvent.click(screen.getByRole('button', { name: 'legalDocuments.documents.unarchive' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: /legalDocuments.documents.unarchive/ }),
    );
    expect(await within(dialog).findByText('translated:errors.LEGAL_DOCUMENT_LIMIT')).toBeTruthy();
    expect(within(dialog).queryByTestId('legal-impact-warning')).toBeNull();
    expect(within(dialog).queryByRole('status')).toBeNull();
    expect(api.get).not.toHaveBeenCalledWith(
      '/v1/legal-documents/house-rules/publish-impact?change=unarchive',
    );
  });

  it('opens an archived document read only, with its versions', async () => {
    serve([TERMS, PRIVACY, HOUSE]);
    renderDocument('house-rules');
    expect(await screen.findByTestId('legal-document-archived')).toBeTruthy();
    expect(screen.queryByTestId('wysiwyg')).toBeNull();
    expect(screen.queryByLabelText('legalDocuments.requirement.label')).toBeNull();
    expect(screen.queryByRole('button', { name: /legalDocuments.documents.rename/ })).toBeNull();
    expect(screen.getByText('legalDocuments.versions.title')).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith(
      '/v1/legal-documents/house-rules/versions?page=1&limit=10',
    );
  });
});

describe('Document editor', () => {
  it('describes the documents in the list card only, not above a document', async () => {
    serve([TERMS, PRIVACY, RULES]);
    renderAt('?tab=content');
    const title = await screen.findByText('legalDocuments.documents.title');
    const card = title.closest('[class*="rounded"]') ?? title.parentElement?.parentElement;
    expect(within(card as HTMLElement).getByText('legalDocuments.description')).toBeTruthy();
    expect(screen.getAllByText('legalDocuments.description')).toHaveLength(1);
    cleanup();
    renderDocument('charging-rules');
    await screen.findByTestId('wysiwyg');
    expect(screen.queryByText('legalDocuments.description')).toBeNull();
  });

  it('opens a document from its row on its own page with the standard header', async () => {
    serve([TERMS, PRIVACY, RULES]);
    renderAt('?tab=content');
    const rules = await screen.findByTestId('legal-document-row-charging-rules');
    fireEvent.click(within(rules).getByTestId('row-click-target'));
    expect(await screen.findByTestId('wysiwyg')).toBeTruthy();
    expect(window.location.pathname).toBe('/settings/legal-documents/charging-rules');
    expect(api.get).toHaveBeenCalledWith('/v1/legal-documents/charging-rules');
    const header = screen.getByTestId('detail-page-header');
    expect(within(header).getByRole('heading', { level: 1 }).textContent).toBe('Laderegeln');
    expect(within(header).getByText('charging-rules')).toBeTruthy();
    expect(within(header).getByText('legalDocuments.documents.draftBadge')).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'nav.back' })).toBeTruthy();
    expect(screen.queryByTestId('legal-document-row-charging-rules')).toBeNull();
  });

  it('opens a newly added document on its page', async () => {
    serve([TERMS, PRIVACY]);
    api.post.mockResolvedValue({ id: 'ldc_x', key: 'charging-rules', names: {}, sortOrder: 2 });
    renderAt('?tab=content');
    fireEvent.click(await screen.findByTestId('legal-add-document'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('legalDocuments.documents.nameIn:Deutsch'), {
      target: { value: 'Charging Rules' },
    });
    serve([TERMS, PRIVACY, RULES]);
    fireEvent.click(within(dialog).getByRole('button', { name: /legalDocuments.documents.add/ }));
    await waitFor(() => {
      expect(window.location.pathname).toBe('/settings/legal-documents/charging-rules');
    });
  });

  it('redirects the old sub links, terms and privacy included, to the document page', async () => {
    serve([TERMS, PRIVACY, RULES]);
    for (const [sub, key, name] of [
      ['privacy', 'privacy_policy', 'Datenschutzerklärung'],
      ['terms', 'terms_of_service', 'Nutzungsbedingungen'],
      ['charging-rules', 'charging-rules', 'Laderegeln'],
    ] as const) {
      renderAt(`?tab=content&sub=${sub}`);
      expect(await screen.findByTestId('wysiwyg')).toBeTruthy();
      expect(window.location.pathname).toBe(`/settings/legal-documents/${key}`);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(name);
      expect(api.get).toHaveBeenCalledWith(`/v1/legal-documents/${key}`);
      cleanup();
    }
  });

  it('shows the list for a sub that names no document', async () => {
    serve([TERMS, PRIVACY, RULES]);
    renderAt('?tab=content&sub=unknown');
    expect(await screen.findByTestId('legal-document-row-charging-rules')).toBeTruthy();
    expect(window.location.pathname).toBe('/settings');
  });

  it('renames a custom document and offers no rename for a system document', async () => {
    serve([TERMS, PRIVACY, RULES]);
    api.patch.mockResolvedValue({ changed: true, requirement: 'none' });
    renderDocument('charging-rules');
    fireEvent.click(await screen.findByRole('button', { name: /legalDocuments.documents.rename/ }));
    const dialog = screen.getByRole('dialog');
    const english = within(dialog).getByLabelText<HTMLInputElement>(
      'legalDocuments.documents.nameEnglish',
    );
    expect(english.value).toBe('Charging Rules');
    fireEvent.change(english, { target: { value: 'Station Rules' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/v1/legal-documents/charging-rules', {
        names: { en: 'Station Rules', de: 'Laderegeln' },
        base: { names: { en: 'Charging Rules', de: 'Laderegeln' } },
      });
    });
    cleanup();
    renderDocument('charging-rules');
    fireEvent.click(await screen.findByRole('button', { name: /legalDocuments.documents.rename/ }));
    const again = screen.getByRole('dialog');
    // Every language can be set; the last name cannot be removed.
    for (const code of ['en', 'de', 'es', 'zh', 'zh-TW']) {
      const field = document.getElementById(`legal-rename-name-${code}`);
      if (field == null) throw new Error(`name field ${code} missing`);
      fireEvent.change(field, { target: { value: '' } });
    }
    api.patch.mockClear();
    fireEvent.click(within(again).getByRole('button', { name: /common.save/ }));
    expect(within(again).getByText('legalDocuments.documents.nameRequired')).toBeTruthy();
    expect(api.patch).not.toHaveBeenCalled();
    const spanish = document.getElementById('legal-rename-name-es');
    if (spanish == null) throw new Error('Spanish name field missing');
    fireEvent.change(spanish, { target: { value: 'Reglas' } });
    fireEvent.click(within(again).getByRole('button', { name: /common.save/ }));
    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/v1/legal-documents/charging-rules', {
        names: { es: 'Reglas' },
        base: { names: { en: 'Charging Rules', de: 'Laderegeln' } },
      });
    });
    cleanup();
    renderDocument('terms_of_service');
    await screen.findByTestId('wysiwyg');
    expect(screen.queryByRole('button', { name: /legalDocuments.documents.rename/ })).toBeNull();
  });

  it('says a custom document without a version is not shown to drivers', async () => {
    serve([TERMS, PRIVACY, { ...RULES, currentVersion: null }]);
    api.get.mockImplementation((url: string) =>
      url === '/v1/legal-documents'
        ? Promise.resolve({ data: [TERMS, PRIVACY, RULES] })
        : url.includes('/versions')
          ? Promise.resolve({ data: [], total: 0 })
          : Promise.resolve({ ...detail(RULES), current: null, currentVersion: null }),
    );
    renderDocument('charging-rules');
    expect(await screen.findByTestId('legal-warning-unpublished')).toBeTruthy();
    expect(screen.queryByTestId('legal-warning-template')).toBeNull();
    expect(screen.getByTestId('legal-current-version').textContent).toBe(
      'legalDocuments.current.noneCustom',
    );
    expect(screen.getByTestId<HTMLTextAreaElement>('wysiwyg').value).toBe('');
  });
});
