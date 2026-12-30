// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && 'formatted' in opts ? `${key}:${String(opts['formatted'])}` : key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

const { api, ApiError } = vi.hoisted(() => {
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
  };
});
vi.mock('@/lib/api', () => ({
  api,
  ApiError,
  getApiErrorCode: (err: unknown) =>
    err instanceof ApiError ? ((err.body as { code?: string } | null)?.code ?? null) : null,
}));
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));
vi.mock('@/components/wysiwyg-editor', () => ({
  // Reads the lock of its page, like the real editor.
  WysiwygEditor: ({ value, onChange }: { value: string; onChange: (html: string) => void }) => {
    const locked = useFieldLocked();
    return (
      <textarea
        data-testid="wysiwyg"
        value={value}
        disabled={locked}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    );
  },
}));

import { useFieldLocked } from '@/components/ui/field-lock';
import { legalDocumentWarnings, type LegalDocumentDetail } from '@/lib/legal-documents';
import { LegalDocumentWarnings } from '../LegalDocumentWarnings';
import { LegalDraftEditor } from '../LegalDraftEditor';
import { LegalPublishDialog } from '../LegalPublishDialog';
import { LegalRequirementCard } from '../LegalRequirementCard';

// The viewer may use the write controls these tests drive.
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: Record<string, unknown>) => unknown) =>
    select({ permissions: ['legalDocuments:write'] }),
}));

function wrap(node: React.ReactNode): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </MemoryRouter>,
  );
}

const DOC: LegalDocumentDetail = {
  id: 'ldc_000000000001',
  key: 'terms_of_service',
  names: { en: 'Terms of Service' },
  system: true,
  sortOrder: 0,
  archivedAt: null,
  requirement: 'accept',
  currentVersion: 2,
  currentPublishedAt: '2026-12-01T00:00:00.000Z',
  hasDraft: true,
  draft: { en: '<p>draft</p>' },
  draftUpdatedAt: '2026-12-05T10:00:00.000Z',
  current: {
    id: 'ldv_2',
    number: 2,
    requiresRenewal: false,
    changeNote: 'Typo',
    publishedAt: '2026-12-01T00:00:00.000Z',
    publishedByUserId: null,
    publishedByName: null,
    texts: { en: '<p>current</p>' },
  },
  template: { en: '<p>template</p>' },
};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});
afterEach(cleanup);

describe('LegalDraftEditor', () => {
  it('starts from the draft and sends the draft time it loaded', async () => {
    api.put.mockResolvedValue({ changed: true, draftUpdatedAt: '2026-12-05T11:00:00.000Z' });
    wrap(
      <LegalDraftEditor documentName="Terms of Service" doc={DOC} canWrite onReload={vi.fn()} />,
    );
    const editor = screen.getByTestId<HTMLTextAreaElement>('wysiwyg');
    expect(editor.value).toBe('<p>draft</p>');
    fireEvent.change(editor, { target: { value: '<p>mine</p>' } });
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.editor.saveDraft/ }));
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith('/v1/legal-documents/terms_of_service/draft', {
        texts: { en: '<p>mine</p>' },
        baseUpdatedAt: '2026-12-05T10:00:00.000Z',
      });
    });
  });

  it('starts from the current version when there is no draft', () => {
    wrap(
      <LegalDraftEditor
        documentName="Terms of Service"
        doc={{ ...DOC, hasDraft: false, draft: null, draftUpdatedAt: null }}
        canWrite
        onReload={vi.fn()}
      />,
    );
    expect(screen.getByTestId<HTMLTextAreaElement>('wysiwyg').value).toBe('<p>current</p>');
    expect(screen.queryByRole('button', { name: /discardDraft/ })).toBeNull();
  });

  it('shows the conflict and reloads the other user draft on a 409', async () => {
    api.put.mockRejectedValue(
      new ApiError(409, { error: 'changed', code: 'LEGAL_DOCUMENT_DRAFT_CHANGED' }),
    );
    const fresh = {
      ...DOC,
      draft: { en: '<p>theirs</p>' },
      draftUpdatedAt: '2026-12-05T10:30:00.000Z',
    };
    const onReload = vi.fn().mockResolvedValue(fresh);
    wrap(
      <LegalDraftEditor documentName="Terms of Service" doc={DOC} canWrite onReload={onReload} />,
    );
    fireEvent.change(screen.getByTestId('wysiwyg'), { target: { value: '<p>mine</p>' } });
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.editor.saveDraft/ }));
    const conflict = await screen.findByTestId('legal-draft-conflict');
    expect(within(conflict).getByText('errors.LEGAL_DOCUMENT_DRAFT_CHANGED')).toBeTruthy();
    fireEvent.click(within(conflict).getByRole('button', { name: /legalDocuments.editor.reload/ }));
    await waitFor(() => {
      expect(screen.getByTestId<HTMLTextAreaElement>('wysiwyg').value).toBe('<p>theirs</p>');
    });
    expect(screen.queryByTestId('legal-draft-conflict')).toBeNull();
  });

  it('discards the draft it loaded and keeps a newer one, with the reload', async () => {
    api.delete.mockRejectedValue(
      new ApiError(409, { error: 'changed', code: 'LEGAL_DOCUMENT_DRAFT_CHANGED' }),
    );
    const onReload = vi.fn().mockResolvedValue({
      ...DOC,
      draft: { en: '<p>theirs</p>' },
      draftUpdatedAt: '2026-12-05T10:30:00.000Z',
    });
    wrap(
      <LegalDraftEditor documentName="Terms of Service" doc={DOC} canWrite onReload={onReload} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /discardDraft/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /discardDraft/ }));
    const conflict = await screen.findByTestId('legal-draft-conflict');
    expect(api.delete).toHaveBeenCalledWith(
      '/v1/legal-documents/terms_of_service/draft?baseUpdatedAt=2026-12-05T10%3A00%3A00.000Z',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(within(conflict).getByRole('button', { name: /legalDocuments.editor.reload/ }));
    await waitFor(() => {
      expect(screen.getByTestId<HTMLTextAreaElement>('wysiwyg').value).toBe('<p>theirs</p>');
    });
    expect(screen.queryByTestId('legal-draft-conflict')).toBeNull();
  });

  it.each([
    [DOC.current, DOC.template, 'legalDocuments.editor.noDraft'],
    [null, DOC.template, 'legalDocuments.editor.noDraftTemplate'],
    [null, null, 'legalDocuments.editor.noDraftEmpty'],
  ])('says what the editor starts from without a draft (%#)', (current, template, text) => {
    wrap(
      <LegalDraftEditor
        documentName="Terms of Service"
        doc={{
          ...DOC,
          hasDraft: false,
          draft: null,
          draftUpdatedAt: null,
          current,
          currentVersion: current?.number ?? null,
          template,
        }}
        canWrite
        onReload={vi.fn()}
      />,
    );
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('opens Publish empty again after a publish', async () => {
    api.get.mockResolvedValue({ activeDrivers: 0, driversAsked: 0, nextVersion: 3 });
    api.post.mockResolvedValue({});
    wrap(
      <LegalDraftEditor documentName="Terms of Service" doc={DOC} canWrite onReload={vi.fn()} />,
    );
    const open = () => {
      fireEvent.click(screen.getByRole('button', { name: /legalDocuments.editor.publish/ }));
    };
    open();
    fireEvent.change(await screen.findByLabelText('legalDocuments.publish.changeNote'), {
      target: { value: 'New fees' },
    });
    fireEvent.click(screen.getByLabelText('legalDocuments.publish.renewalMinor'));
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.publish.confirm/ }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    open();
    const note = await screen.findByLabelText<HTMLTextAreaElement>(
      'legalDocuments.publish.changeNote',
    );
    expect(note.value).toBe('');
    expect(
      screen.getByLabelText<HTMLInputElement>('legalDocuments.publish.renewalRequired').checked,
    ).toBe(true);
  });

  it('publishes with the draft time and version number it loaded and offers the reload on a 409 (LA-L1)', async () => {
    api.get.mockResolvedValue({ activeDrivers: 0, driversAsked: 0, nextVersion: 3 });
    api.post.mockRejectedValue(
      new ApiError(409, { error: 'changed', code: 'LEGAL_DOCUMENT_DRAFT_CHANGED' }),
    );
    const fresh = {
      ...DOC,
      draft: { en: '<p>theirs</p>' },
      draftUpdatedAt: '2026-12-05T10:30:00Z',
    };
    const onReload = vi.fn().mockResolvedValue(fresh);
    wrap(
      <LegalDraftEditor documentName="Terms of Service" doc={DOC} canWrite onReload={onReload} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.editor.publish/ }));
    fireEvent.change(await screen.findByLabelText('legalDocuments.publish.changeNote'), {
      target: { value: 'New fees' },
    });
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.publish.confirm/ }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/v1/legal-documents/terms_of_service/versions',
        expect.objectContaining({
          texts: { en: '<p>draft</p>' },
          baseUpdatedAt: '2026-12-05T10:00:00.000Z',
          expectedNumber: 3,
        }),
      );
    });
    const conflict = await screen.findByTestId('legal-draft-conflict');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(within(conflict).getByRole('button', { name: /legalDocuments.editor.reload/ }));
    await waitFor(() => {
      expect(screen.getByTestId<HTMLTextAreaElement>('wysiwyg').value).toBe('<p>theirs</p>');
    });
    expect(screen.queryByTestId('legal-draft-conflict')).toBeNull();
  });

  it('refuses to open Publish without an English text', () => {
    wrap(
      <LegalDraftEditor
        documentName="Terms of Service"
        doc={{ ...DOC, draft: { de: '<p>nur deutsch</p>' } }}
        canWrite
        onReload={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.editor.publish/ }));
    expect(screen.getByText('legalDocuments.editor.englishRequired')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('hides the write actions without the write permission', () => {
    wrap(
      <LegalDraftEditor
        documentName="Terms of Service"
        doc={DOC}
        canWrite={false}
        onReload={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /legalDocuments.editor.publish/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /saveDraft/ })).toBeNull();
    // The text is locked, the languages are not: a reader reads every one.
    expect(screen.getByTestId<HTMLTextAreaElement>('wysiwyg').disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Deutsch' }).disabled).toBe(false);
  });
});

describe('LegalPublishDialog', () => {
  it('requires a change note before it publishes', () => {
    const onPublish = vi.fn();
    api.get.mockResolvedValue({ activeDrivers: 10, driversAsked: 10, nextVersion: 3 });
    wrap(
      <LegalPublishDialog
        open
        onOpenChange={vi.fn()}
        documentKey="terms_of_service"
        documentName="Terms of Service"
        nextVersion={3}
        requirement="accept"
        placeholders={[]}
        isPending={false}
        error={null}
        onPublish={onPublish}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.publish.confirm/ }));
    expect(screen.getByText('validation.required')).toBeTruthy();
    expect(onPublish).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('legalDocuments.publish.changeNote'), {
      target: { value: '  New fees ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.publish.confirm/ }));
    expect(onPublish).toHaveBeenCalledWith({ changeNote: 'New fees', requiresRenewal: true });
  });

  it('warns with the driver count while renewal is on, and not for a minor change', async () => {
    api.get.mockResolvedValue({ activeDrivers: 1250, driversAsked: 1250, nextVersion: 3 });
    const onPublish = vi.fn();
    wrap(
      <LegalPublishDialog
        open
        onOpenChange={vi.fn()}
        documentKey="terms_of_service"
        documentName="Terms of Service"
        nextVersion={3}
        requirement="accept"
        placeholders={[]}
        isPending={false}
        error={null}
        onPublish={onPublish}
      />,
    );
    const count = await screen.findByTestId('legal-impact-count');
    expect(count.textContent).toBe('legalDocuments.impact.driversAsked:1,250');
    expect(api.get).toHaveBeenCalledWith(
      '/v1/legal-documents/terms_of_service/publish-impact?change=publish&requiresRenewal=true',
    );
    expect(screen.getByText('legalDocuments.impact.blocked')).toBeTruthy();
    expect(screen.getByText('legalDocuments.impact.irreversible')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('legalDocuments.publish.renewalMinor'));
    expect(screen.getByTestId('legal-impact-minor')).toBeTruthy();
    expect(screen.queryByTestId('legal-impact-warning')).toBeNull();
    fireEvent.change(screen.getByLabelText('legalDocuments.publish.changeNote'), {
      target: { value: 'Typo' },
    });
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.publish.confirm/ }));
    expect(onPublish).toHaveBeenCalledWith({ changeNote: 'Typo', requiresRenewal: false });
  });
});

describe('LegalPublishDialog and who is asked', () => {
  function open(nextVersion: number, requirement: 'none' | 'accept'): void {
    api.get.mockResolvedValue({ activeDrivers: 7, driversAsked: 7, nextVersion });
    wrap(
      <LegalPublishDialog
        open
        onOpenChange={vi.fn()}
        documentKey="terms_of_service"
        documentName="Terms of Service"
        nextVersion={nextVersion}
        requirement={requirement}
        placeholders={[]}
        isPending={false}
        error={null}
        onPublish={vi.fn()}
      />,
    );
  }

  it('says that a first version asks drivers also as a minor change', async () => {
    open(1, 'accept');
    expect(screen.queryByLabelText('legalDocuments.publish.renewalMinor')).toBeNull();
    fireEvent.click(screen.getByLabelText('legalDocuments.versions.renewalMinor'));
    expect((await screen.findByTestId('legal-impact-count')).textContent).toBe(
      'legalDocuments.impact.driversAsked:7',
    );
    expect(screen.getByText('legalDocuments.impact.firstVersion')).toBeTruthy();
    expect(screen.queryByTestId('legal-impact-minor')).toBeNull();
  });

  it('asks nobody for a document without a requirement', () => {
    open(1, 'none');
    expect(screen.getByTestId('legal-impact-minor')).toBeTruthy();
    expect(screen.queryByTestId('legal-impact-warning')).toBeNull();
  });
});

describe('LegalPublishDialog placeholders (OD-5)', () => {
  it('lists the placeholders and publishes only after the explicit confirmation', () => {
    api.get.mockResolvedValue({ activeDrivers: 1, driversAsked: 1, nextVersion: 3 });
    const onPublish = vi.fn();
    wrap(
      <LegalPublishDialog
        open
        onOpenChange={vi.fn()}
        documentKey="terms_of_service"
        documentName="Terms of Service"
        nextVersion={3}
        requirement="accept"
        placeholders={['[Company Name]', '[Contact Email]']}
        isPending={false}
        error={null}
        onPublish={onPublish}
      />,
    );
    const warning = screen.getByTestId('legal-publish-placeholders');
    expect(within(warning).getByText('[Company Name]')).toBeTruthy();
    expect(within(warning).getByText('[Contact Email]')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('legalDocuments.publish.changeNote'), {
      target: { value: 'First' },
    });
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.publish.confirm/ }));
    expect(onPublish).not.toHaveBeenCalled();
    expect(screen.getByText('legalDocuments.placeholders.confirmRequired')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('legalDocuments.placeholders.confirm'));
    fireEvent.click(screen.getByRole('button', { name: /legalDocuments.publish.confirm/ }));
    expect(onPublish).toHaveBeenCalledWith({
      changeNote: 'First',
      requiresRenewal: true,
      confirmPlaceholders: true,
    });
  });
});

describe('LegalDocumentWarnings', () => {
  it('warns that the template is shown while nothing is published', () => {
    wrap(
      <LegalDocumentWarnings doc={{ ...DOC, current: null, currentVersion: null, draft: null }} />,
    );
    expect(screen.getByTestId('legal-warning-template')).toBeTruthy();
    expect(screen.queryByTestId('legal-warning-current')).toBeNull();
  });

  it('names the placeholders left in the current version and in the draft', () => {
    wrap(
      <LegalDocumentWarnings
        doc={{
          ...DOC,
          current:
            DOC.current == null ? null : { ...DOC.current, texts: { en: '<p>[Company Name]</p>' } },
          draft: { en: '<p>[Contact Email]</p>' },
        }}
      />,
    );
    expect(screen.queryByTestId('legal-warning-template')).toBeNull();
    expect(screen.getByTestId('legal-warning-current')).toBeTruthy();
    expect(screen.getByTestId('legal-warning-draft')).toBeTruthy();
    expect(legalDocumentWarnings({ ...DOC, draft: { en: '<p>[Contact Email]</p>' } })).toEqual([
      { kind: 'placeholders', where: 'draft', placeholders: ['[Contact Email]'] },
    ]);
  });

  it('shows nothing for a published text without placeholders', () => {
    wrap(<LegalDocumentWarnings doc={DOC} />);
    expect(screen.queryByTestId('legal-document-warnings')).toBeNull();
  });
});

describe('LegalRequirementCard', () => {
  it('confirms a change from none with the count of drivers it asks', async () => {
    api.get.mockResolvedValue({ activeDrivers: 40, driversAsked: 37, nextVersion: 2 });
    api.patch.mockResolvedValue({ changed: true, requirement: 'accept' });
    wrap(<LegalRequirementCard documentKey="privacy_policy" requirement="none" canWrite />);
    fireEvent.change(screen.getByLabelText('legalDocuments.requirement.label'), {
      target: { value: 'accept' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    const dialog = await screen.findByRole('dialog');
    expect((await within(dialog).findByTestId('legal-impact-count')).textContent).toBe(
      'legalDocuments.impact.driversAsked:37',
    );
    // The requirement can be set back, unlike a published version.
    expect(within(dialog).queryByText('legalDocuments.impact.irreversible')).toBeNull();
    expect(api.get).toHaveBeenCalledWith(
      '/v1/legal-documents/privacy_policy/publish-impact?change=requirement&requirement=accept',
    );
    expect(api.patch).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole('button', { name: /legalDocuments.requirement.confirm/ }),
    );
    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/v1/legal-documents/privacy_policy', {
        requirement: 'accept',
      });
    });
  });

  it('saves a change between two requirements without the warning', async () => {
    api.patch.mockResolvedValue({ changed: true, requirement: 'acknowledge' });
    wrap(<LegalRequirementCard documentKey="terms_of_service" requirement="accept" canWrite />);
    fireEvent.change(screen.getByLabelText('legalDocuments.requirement.label'), {
      target: { value: 'acknowledge' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/v1/legal-documents/terms_of_service', {
        requirement: 'acknowledge',
      });
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });
});

describe('LegalRequirementCard raise and lower (OD-10)', () => {
  async function choose(from: 'none' | 'acknowledge' | 'accept', to: string): Promise<void> {
    wrap(<LegalRequirementCard documentKey="terms_of_service" requirement={from} canWrite />);
    fireEvent.change(screen.getByLabelText('legalDocuments.requirement.label'), {
      target: { value: to },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await Promise.resolve();
  }

  it.each([
    ['none', 'acknowledge'],
    ['none', 'accept'],
    ['acknowledge', 'accept'],
  ] as const)('confirms a raise from %s to %s with the drivers it asks', async (from, to) => {
    api.get.mockResolvedValue({ activeDrivers: 40, driversAsked: 12, nextVersion: 2 });
    api.patch.mockResolvedValue({ changed: true, requirement: to });
    await choose(from, to);
    const dialog = await screen.findByRole('dialog');
    expect((await within(dialog).findByTestId('legal-impact-count')).textContent).toBe(
      'legalDocuments.impact.driversAsked:12',
    );
    expect(api.get).toHaveBeenCalledWith(
      `/v1/legal-documents/terms_of_service/publish-impact?change=requirement&requirement=${to}`,
    );
    expect(api.patch).not.toHaveBeenCalled();
  });

  it.each([
    ['accept', 'acknowledge'],
    ['accept', 'none'],
    ['acknowledge', 'none'],
  ] as const)('saves a lowering from %s to %s without asking anybody', async (from, to) => {
    api.patch.mockResolvedValue({ changed: true, requirement: to });
    await choose(from, to);
    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/v1/legal-documents/terms_of_service', {
        requirement: to,
      });
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('says the default is the first option and that a stricter one asks drivers (OD-11)', () => {
    wrap(<LegalRequirementCard documentKey="privacy_policy" requirement="none" canWrite />);
    const select = screen.getByLabelText('legalDocuments.requirement.label');
    expect(select.getAttribute('aria-describedby')).toContain(
      'legal-requirement-privacy_policy-default',
    );
    expect(screen.getByText('legalDocuments.requirement.defaultHelp')).toBeTruthy();
  });
});
