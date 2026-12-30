// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NO_POWER_EQUIPMENT } from '@evtivity/lib/site-layout';
import { designToStored, type DesignFloor } from '@evtivity/lib/site-layout-design';
import { ApiError } from '@/lib/api';
import { newPlanImageKey } from '../plan-store';
import { DesignerEditor } from '../DesignerEditor';
import { convertGenerated } from '@evtivity/lib/site-layout-generate';
import type { DraftStorage } from '../draft-store';
import { fixtureInputs, type FixtureSite } from './helpers/fixture-site';
import { ownTypeOf } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from '../designer-site';
import harbor from './fixtures/harbor-point.json';
import { withNewStation } from './helpers/designer-sites';
import { siteRegion } from '@evtivity/lib/site-region';

const { getMock, putMock, postMock, savedToast } = vi.hoisted(() => {
  // jsdom has no matchMedia: every media query reads false (the desktop frame).
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return { getMock: vi.fn(), putMock: vi.fn(), postMock: vi.fn(), savedToast: vi.fn() };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      public body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return {
    ApiError,
    api: { get: getMock, put: putMock, post: postMock, patch: vi.fn(), delete: vi.fn() },
    getApiErrorCode: (err: unknown) =>
      err instanceof ApiError ? ((err.body as { code?: string } | null)?.code ?? null) : null,
  };
});

// One browser storage for every render of a test: what a page reload finds.
const browser = vi.hoisted(() => ({ store: null as DraftStorage | null }));
vi.mock('../draft-store', async (original) => {
  const real = await original<typeof import('../draft-store')>();
  return { ...real, memoryStorage: () => (browser.store ??= real.memoryStorage()) };
});

// jsdom's storage gives a Blob back as something else.
vi.mock('../plan-store', async (original) => ({
  ...(await original<typeof import('../plan-store')>()),
  loadPlanImage: () => Promise.resolve(new Blob(['png'], { type: 'image/png' })),
}));

vi.mock('../plan-file', async (original) => ({
  ...(await original<typeof import('../plan-file')>()),
  readPlanImage: () =>
    Promise.resolve({
      blob: new Blob(['x'], { type: 'image/png' }),
      widthPx: 40,
      heightPx: 30,
    }),
}));

vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

vi.mock('@/components/saved-message', () => ({ useSavedToast: () => savedToast }));

// The 3D scene (three.js) has its own tests; the editor only needs its props.
vi.mock('../../SiteLayout3D', () => ({
  default: (props: { focusRequest?: { id: string } | null }) => (
    <div data-testid="site-layout-3d" data-focus={props.focusRequest?.id ?? ''} />
  ),
}));

const fixture = harbor as unknown as FixtureSite;
const ownType = ownTypeOf(fixture.site.layoutSettings);
const makeSite = (): DesignerSite => ({
  stations: fixture.layout,
  stored: fixture.site.layoutSettings,
  equipment: fixture.site.powerEquipment ?? NO_POWER_EQUIPMENT,
  hierarchy: fixture.loadManagement?.hierarchy ?? null,
  region: siteRegion(fixture.site),
  california: false,
  logoUrl: null,
  ownType,
  controllers: [],
});
const floors = () => {
  const { stations, settings } = fixtureInputs(fixture);
  return convertGenerated(stations, settings).floors;
};
const SERVER_DOC = designToStored({ v: 1, floors: floors() });

/** The server's design with its first floor renamed. */
function designNamed(name: string): unknown {
  const [first, ...rest] = floors();
  if (first == null) throw new Error('no floor');
  return designToStored({ v: 1, floors: [{ ...first, name }, ...rest] });
}

function serveDesign(revision: number, document: unknown = SERVER_DOC): void {
  getMock.mockImplementation((path: string) =>
    Promise.resolve(
      path.endsWith('/layout-design')
        ? { revision, document, updatedAt: null, updatedBy: null }
        : {},
    ),
  );
}

function renderEditor(canEdit: boolean, opened: DesignerSite = makeSite()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (site: DesignerSite) => (
    <QueryClientProvider client={client}>
      <DesignerEditor siteId="sit_1" canEdit={canEdit} title="Harbor Point" site={site} />
    </QueryClientProvider>
  );
  const view = render(ui(opened));
  return {
    rerenderWithNewSite: () => {
      view.rerender(ui(makeSite()));
    },
  };
}

/** Imports a draft whose first floor is renamed: one unsaved change. */
async function importChange(extra: Record<string, unknown> = {}): Promise<void> {
  const [first, ...rest] = floors();
  if (first == null) throw new Error('no floor');
  const draft = {
    ...designToStored({ v: 1, floors: [{ ...first, name: 'Imported' }, ...rest] }),
    ...extra,
    siteKey: 'site:sit_1',
    savedAt: '2026-12-17T10:00:00Z',
  };
  const input = document.querySelector<HTMLInputElement>('input[accept="application/json,.json"]');
  if (input == null) throw new Error('no import input');
  fireEvent.change(input, {
    target: { files: [new File([JSON.stringify(draft)], 'draft.json')] },
  });
  await waitFor(() => {
    expect(saveDisabled()).toBe(false);
  });
}

const sceneFocus = () => screen.getByTestId('site-layout-3d').getAttribute('data-focus');
const saveButton = () => screen.getByRole('button', { name: 'layoutDesigner.ribbon.save' });
const saveDisabled = () => (saveButton() as HTMLButtonElement).disabled;

beforeEach(() => {
  serveDesign(3);
});

afterEach(() => {
  cleanup();
  browser.store = null;
  vi.clearAllMocks();
});

describe('DesignerEditor save', () => {
  it('saves the design with the revision it opened at', async () => {
    putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    await importChange();
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(savedToast).toHaveBeenCalled();
    });
    expect(putMock).toHaveBeenCalledTimes(1);
    const [path, body] = putMock.mock.calls[0] as [
      string,
      { revision: number; document: Record<string, unknown> },
    ];
    expect(path).toBe('/v1/sites/sit_1/layout-design');
    expect(body.revision).toBe(3);
    expect(body.document).not.toHaveProperty('siteKey');
    expect(body.document).not.toHaveProperty('baseRevision');
    // The design always names its site type, the site's own too.
    expect(body.document['siteType']).toBe(ownType);
    expect((body.document['floors'] as Array<{ name: string }>)[0]?.name).toBe('Imported');
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
  });

  it('marks a station added since the save, and Save keeps its place', async () => {
    putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
    renderEditor(true, withNewStation(makeSite()));
    expect(await screen.findByText('layoutDesigner.newStation')).toBeTruthy();
    // Nothing the user did is unsaved, but there is a place to save.
    expect(screen.queryByText('layoutDesigner.notSavedView')).toBeNull();
    expect(saveDisabled()).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(savedToast).toHaveBeenCalled();
    });
    const [, body] = putMock.mock.calls[0] as [string, { document: { floors: DesignFloor[] } }];
    const floor = body.document.floors[0];
    expect(floor?.equipment.some((q) => q.refId === 'sta_new')).toBe(true);
    expect(floor?.evseSpaces.some((s) => s.stationId === 'sta_new')).toBe(true);
    await waitFor(() => {
      expect(screen.queryByText('layoutDesigner.newStation')).toBeNull();
    });
    expect(saveDisabled()).toBe(true);
  });

  it('keeps unsaved changes when a live update brings a new site object', async () => {
    const view = renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    await importChange();
    view.rerenderWithNewSite();
    await new Promise((r) => setTimeout(r, 50));
    expect(saveDisabled()).toBe(false);
  });

  it('offers a reload when another user saved first, which reopens the server design', async () => {
    putMock.mockRejectedValue(
      new ApiError(409, { code: 'SITE_LAYOUT_DESIGN_STALE', details: { revision: 5 } }),
    );
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    await importChange();
    fireEvent.click(saveButton());
    await screen.findByText('layoutDesigner.confirm.staleTitle');
    expect(screen.getByText('layoutDesigner.confirm.staleDescription')).not.toBeNull();
    serveDesign(5);
    const designReads = getMock.mock.calls.filter(([p]) =>
      String(p).endsWith('/layout-design'),
    ).length;
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.confirm.staleOpen' }));
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    expect(
      getMock.mock.calls.filter(([p]) => String(p).endsWith('/layout-design')).length,
    ).toBeGreaterThan(designReads);
    expect(savedToast).not.toHaveBeenCalled();
    // The own changes are gone from this browser too: nothing of them opens or is saved later.
    cleanup();
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    expect(screen.queryByText('Imported')).toBeNull();
    expect(screen.queryByText('layoutDesigner.notSaved')).toBeNull();
    expect(screen.queryByText('layoutDesigner.older.text')).toBeNull();
  });

  it('saves the kept version over the one another user saved, on their revision', async () => {
    putMock.mockRejectedValueOnce(
      new ApiError(409, { code: 'SITE_LAYOUT_DESIGN_STALE', details: { revision: 5 } }),
    );
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    await importChange();
    fireEvent.click(saveButton());
    await screen.findByText('layoutDesigner.confirm.staleTitle');
    serveDesign(5);
    putMock.mockResolvedValue({ revision: 6, updatedAt: '2026-12-17T10:02:00Z' });
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.confirm.staleConfirm' }));
    await waitFor(() => {
      expect(savedToast).toHaveBeenCalled();
    });
    const sent = putMock.mock.calls.map(
      ([, b]) => b as { revision: number; document: { floors: Array<{ name: string }> } },
    );
    expect(sent.map((b) => b.revision)).toEqual([3, 5]);
    expect(sent[1]?.document.floors[0]?.name).toBe('Imported');
  });

  it('keeps showing the kept version when only a new station was saved', async () => {
    putMock.mockRejectedValueOnce(
      new ApiError(409, { code: 'SITE_LAYOUT_DESIGN_STALE', details: { revision: 5 } }),
    );
    renderEditor(true, withNewStation(makeSite()));
    await screen.findByText('layoutDesigner.newStation');
    fireEvent.click(saveButton());
    await screen.findByText('layoutDesigner.confirm.staleTitle');
    serveDesign(5, designNamed('Theirs'));
    let answer: (saved: unknown) => void = () => undefined;
    putMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.confirm.staleConfirm' }));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(2);
    });
    // Their version arrived; the page draws what it has before the save ends.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const [, sent] = putMock.mock.calls[1] as [string, { document: unknown }];
    serveDesign(6, sent.document);
    await act(async () => {
      answer({ revision: 6, updatedAt: '2026-12-17T10:01:00Z' });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(savedToast).toHaveBeenCalled();
    });
    expect(document.body.textContent).not.toContain('Theirs');
    expect(saveDisabled()).toBe(true);
  });

  it('keeps the changes when the save conflict is closed without an answer', async () => {
    putMock.mockRejectedValue(
      new ApiError(409, { code: 'SITE_LAYOUT_DESIGN_STALE', details: { revision: 5 } }),
    );
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    await importChange();
    fireEvent.click(saveButton());
    await screen.findByText('layoutDesigner.confirm.staleTitle');
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(saveDisabled()).toBe(false);
    expect(screen.getByText('layoutDesigner.notSaved')).toBeTruthy();
  });

  it('marks unsaved changes in Edit and in View mode, and nothing after a save', async () => {
    putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    expect(screen.queryByText('layoutDesigner.notSaved')).toBeNull();
    await importChange();
    expect(screen.getByText('layoutDesigner.notSaved')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.viewMode' }));
    expect(screen.getByText('layoutDesigner.notSavedView')).toBeTruthy();
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(savedToast).toHaveBeenCalled();
    });
    expect(screen.queryByText('layoutDesigner.notSaved')).toBeNull();
    expect(screen.queryByText('layoutDesigner.notSavedView')).toBeNull();
  });

  describe('left within the time a change waits before it is kept', () => {
    const kept = async () => {
      const draft = (await browser.store?.get('draft:site:sit_1')) as
        | { floors: Array<{ name: string }> }
        | undefined;
      return draft?.floors[0]?.name;
    };
    async function change(): Promise<void> {
      renderEditor(true);
      await waitFor(() => {
        expect(saveDisabled()).toBe(true);
      });
      await importChange();
      expect(await kept()).toBeUndefined();
    }
    // Longer than nothing, shorter than the wait: a late write would show.
    const settle = () => new Promise((r) => setTimeout(r, 50));
    /** The change is there before the wait of 800 ms could have kept it. */
    const keptAtOnce = () =>
      waitFor(
        async () => {
          expect(await kept()).toBe('Imported');
        },
        { timeout: 500 },
      );

    it('keeps the change when the editor goes away', async () => {
      await change();
      cleanup();
      await keptAtOnce();
    });

    it('keeps the change when the page is left', async () => {
      await change();
      fireEvent(window, new Event('pagehide'));
      await keptAtOnce();
    });

    it('keeps nothing after a save', async () => {
      putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
      await change();
      fireEvent.click(saveButton());
      await waitFor(() => {
        expect(savedToast).toHaveBeenCalled();
      });
      cleanup();
      await settle();
      expect(await kept()).toBeUndefined();
    });

    it('keeps nothing when a save that still ran goes through', async () => {
      let answer: (v: unknown) => void = () => undefined;
      putMock.mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      await change();
      fireEvent.click(saveButton());
      await waitFor(() => {
        expect(putMock).toHaveBeenCalled();
      });
      // The write of the draft takes longer than the rest of the save.
      const store = browser.store;
      if (store == null) throw new Error('no storage');
      const write = vi.fn(store.set.bind(store));
      store.set = async (key, value) => {
        await settle();
        await write(key, value);
      };
      cleanup();
      answer({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
      await waitFor(() => {
        expect(write).toHaveBeenCalled();
      });
      await settle();
      expect(await kept()).toBeUndefined();
    });

    it('keeps nothing after a discard', async () => {
      putMock.mockRejectedValue(
        new ApiError(409, { code: 'SITE_LAYOUT_DESIGN_STALE', details: { revision: 5 } }),
      );
      await change();
      fireEvent.click(saveButton());
      await screen.findByText('layoutDesigner.confirm.staleTitle');
      serveDesign(5);
      fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.confirm.staleOpen' }));
      await waitFor(() => {
        expect(saveDisabled()).toBe(true);
      });
      cleanup();
      await settle();
      expect(await kept()).toBeUndefined();
    });

    it('keeps nothing after a sign-out deleted the drafts', async () => {
      const { useAuth } = await import('@/lib/auth');
      const user = useAuth.getState().user;
      await change();
      // The account changes in the step that takes the editor away.
      act(() => {
        useAuth.setState({ user: { id: 'usr_other' } as never });
        cleanup();
      });
      await settle();
      expect(await kept()).toBeUndefined();
      useAuth.setState({ user });
    });
  });

  describe('with a floor plan only this browser holds', () => {
    const planOf = () => ({
      imageKey: newPlanImageKey(),
      widthPx: 10,
      heightPx: 10,
      calibration: null,
      opacity: 1,
      locked: false,
    });
    async function openWithPlan(): Promise<void> {
      const [first, ...rest] = floors();
      if (first == null) throw new Error('no floor');
      const { memoryStorage } = await import('../draft-store');
      await memoryStorage().set('draft:site:sit_1', {
        ...designToStored({
          v: 1,
          floors: [{ ...first, name: 'Mine', plan: planOf() }, ...rest],
        }),
        siteKey: 'site:sit_1',
        savedAt: '2026-12-17T10:00:00Z',
        baseRevision: 3,
      });
      putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
      renderEditor(true);
      await waitFor(() => {
        expect(saveDisabled()).toBe(false);
      });
    }
    it('keeps an edit made while the server checks a new plan', async () => {
      let accept: (ok: unknown) => void = () => undefined;
      postMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            accept = resolve;
          }),
      );
      renderEditor(true);
      await screen.findByRole('button', { name: 'layoutDesigner.browser.addFloor' });
      const stage = document.querySelector('[data-designer-stage]');
      if (stage == null) throw new Error('no stage');
      fireEvent.drop(stage, {
        dataTransfer: {
          files: [new File(['x'], 'plan.png', { type: 'image/png' })],
          types: ['Files'],
          getData: () => '',
        },
      });
      await waitFor(() => {
        expect(postMock).toHaveBeenCalled();
      });
      fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.browser.addFloor' }));
      const levels = () => document.body.textContent.split('layoutDesigner.levelName').length - 1;
      expect(levels()).toBeGreaterThan(0);
      const before = levels();
      accept({});
      await screen.findByText('layoutDesigner.notice.planPlaced');
      expect(levels()).toBe(before);
    });
    const ticket = { uploadUrl: 'https://storage.test/x', fields: {}, s3Key: 'k', s3Bucket: 'b' };
    const storage = vi.fn();
    beforeEach(() => {
      postMock.mockReset();
      storage.mockReset();
      vi.stubGlobal('fetch', storage);
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each([
      [
        'the API refuses it',
        () => postMock.mockRejectedValue(new ApiError(400, { code: 'STORAGE_NOT_CONFIGURED' })),
        'layoutDesigner.notice.savedNoStorage',
      ],
      [
        'the storage refuses it',
        () => {
          postMock.mockResolvedValue(ticket);
          storage.mockResolvedValue(new Response(null, { status: 403 }));
        },
        'layoutDesigner.notice.savedWithoutPlan',
      ],
      [
        'the browser cannot reach the storage, but the API answers',
        () => {
          postMock.mockResolvedValue(ticket);
          storage.mockRejectedValue(new TypeError('Failed to fetch'));
        },
        'layoutDesigner.notice.savedWithoutPlan',
      ],
    ])('saves the rest and says so when %s', async (_case, refuse, text) => {
      refuse();
      await openWithPlan();
      fireEvent.click(saveButton());
      expect(await screen.findByText(text)).toBeTruthy();
      const [, body] = putMock.mock.calls[0] as [string, { document: { floors: DesignFloor[] } }];
      expect(body.document.floors[0]).toMatchObject({ name: 'Mine', plan: null });
      // The plan is still a change to save.
      expect(saveDisabled()).toBe(false);
    });

    it.each([
      [
        'the connection is lost during the upload',
        () => {
          postMock.mockResolvedValueOnce(ticket);
          postMock.mockRejectedValue(new TypeError('Failed to fetch'));
          storage.mockRejectedValue(new TypeError('Failed to fetch'));
        },
        2,
      ],
      [
        'the API gives no answer to the start of the upload',
        () => postMock.mockRejectedValue(new TypeError('Failed to fetch')),
        1,
      ],
      [
        'the page is left',
        () => {
          postMock.mockResolvedValue(ticket);
          storage.mockImplementation(() => {
            window.dispatchEvent(new Event('beforeunload'));
            return Promise.reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        },
        1,
      ],
      [
        'the page is left while the API is asked',
        () => {
          postMock.mockImplementation(() => {
            if (storage.mock.calls.length > 0) window.dispatchEvent(new Event('beforeunload'));
            return Promise.resolve(ticket);
          });
          storage.mockRejectedValue(new TypeError('Failed to fetch'));
        },
        2,
      ],
      ['only a gateway answers', () => postMock.mockRejectedValue(new ApiError(502, null)), 1],
    ])(
      'sends nothing, says why and keeps the changes when %s',
      async (_case, breakOff, requests) => {
        breakOff();
        await openWithPlan();
        fireEvent.click(saveButton());
        expect(await screen.findByText('errors.networkError')).toBeTruthy();
        expect(postMock).toHaveBeenCalledTimes(requests);
        expect(putMock).not.toHaveBeenCalled();
        expect(savedToast).not.toHaveBeenCalled();
        expect(saveDisabled()).toBe(false);
        const { memoryStorage } = await import('../draft-store');
        expect(JSON.stringify(await memoryStorage().get('draft:site:sit_1'))).toContain('"Mine"');
      },
    );
  });

  describe('with unsaved changes from before the layout was saved again', () => {
    async function reopened(): Promise<void> {
      const [first, ...rest] = floors();
      if (first == null) throw new Error('no floor');
      const { memoryStorage } = await import('../draft-store');
      await memoryStorage().set('draft:site:sit_1', {
        ...designToStored({ v: 1, floors: [{ ...first, name: 'Mine' }, ...rest] }),
        siteKey: 'site:sit_1',
        savedAt: '2026-12-17T10:00:00Z',
        baseRevision: 2,
      });
      renderEditor(true);
      await screen.findByText('layoutDesigner.older.text');
    }

    it('opens the saved layout and lets the user open the older changes, which Save sends', async () => {
      putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
      await reopened();
      expect(saveDisabled()).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.older.open' }));
      expect(screen.queryByText('layoutDesigner.older.text')).toBeNull();
      expect(saveDisabled()).toBe(false);
      fireEvent.click(saveButton());
      await waitFor(() => {
        expect(savedToast).toHaveBeenCalled();
      });
      const [, body] = putMock.mock.calls[0] as [
        string,
        { revision: number; document: { floors: Array<{ name: string }> } },
      ];
      expect(body.revision).toBe(3);
      expect(body.document.floors[0]?.name).toBe('Mine');
    });

    const note = () => screen.queryByText('layoutDesigner.older.text');
    const open = () => {
      fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.older.open' }));
    };
    const undo = () => {
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    };
    const kept = async (key: 'draft' | 'older') => {
      const value = await browser.store?.get(`${key}:site:sit_1`);
      return [value ?? []].flat().map((d) => (d as { floors: DesignFloor[] }).floors[0]?.name);
    };

    it('keeps them through a save of other changes', async () => {
      putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
      await reopened();
      await importChange();
      fireEvent.click(saveButton());
      await waitFor(() => {
        expect(savedToast).toHaveBeenCalled();
      });
      expect(note()).not.toBeNull();
      cleanup();
      serveDesign(4, designNamed('Imported'));
      renderEditor(true);
      await screen.findByText('layoutDesigner.older.text');
      expect(await kept('older')).toEqual(['Mine']);
    });

    it('keeps them through a discard of other changes', async () => {
      await reopened();
      await importChange();
      fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.file' }));
      fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.reset' }));
      fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.confirm.resetConfirm' }));
      await waitFor(() => {
        expect(saveDisabled()).toBe(true);
      });
      expect(await kept('older')).toEqual(['Mine']);
      expect(await kept('draft')).toEqual([]);
      expect(note()).not.toBeNull();
    });

    it('keeps changes made beside them, and both when the layout was saved once more', async () => {
      await reopened();
      await importChange();
      cleanup();
      await waitFor(async () => {
        expect(await kept('draft')).toEqual(['Imported']);
      });
      expect(await kept('older')).toEqual(['Mine']);
      renderEditor(true);
      await waitFor(() => {
        expect(saveDisabled()).toBe(false);
      });
      expect(note()).not.toBeNull();
      cleanup();
      serveDesign(4, designNamed('Theirs'));
      renderEditor(true);
      await screen.findByText('layoutDesigner.older.text');
      await waitFor(async () => {
        expect(await kept('older')).toEqual(['Imported', 'Mine']);
      });
      expect(await kept('draft')).toEqual([]);
    });

    it('asks before they replace changes made since', async () => {
      await reopened();
      await importChange();
      open();
      expect(note()).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.confirm.olderConfirm' }));
      await waitFor(async () => {
        expect(await kept('draft')).toEqual(['Mine']);
      });
      expect(note()).toBeNull();
    });

    it('offers them again after an undo took them out', async () => {
      await reopened();
      open();
      expect(note()).toBeNull();
      await waitFor(async () => {
        expect([await kept('draft'), await kept('older')]).toEqual([['Mine'], []]);
      });
      undo();
      expect(note()).not.toBeNull();
      await waitFor(async () => {
        expect([await kept('draft'), await kept('older')]).toEqual([[], ['Mine']]);
      });
    });

    it('deletes them only when the user says so', async () => {
      await reopened();
      cleanup();
      renderEditor(true);
      await screen.findByText('layoutDesigner.older.text');
      fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.older.delete' }));
      cleanup();
      renderEditor(true);
      await waitFor(() => {
        expect(saveDisabled()).toBe(true);
      });
      expect(screen.queryByText('layoutDesigner.older.text')).toBeNull();
    });
  });

  it('shows a refused save as an error and keeps the changes', async () => {
    putMock.mockRejectedValue(
      new ApiError(400, { code: 'VALIDATION_ERROR', error: 'Station style does not fit' }),
    );
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    await importChange();
    fireEvent.click(saveButton());
    expect(await screen.findByRole('alert')).not.toBeNull();
    expect(screen.queryByText('layoutDesigner.confirm.staleTitle')).toBeNull();
    expect(saveDisabled()).toBe(false);
  });

  const element = (id: string, more: Record<string, unknown>) => ({ id, v: 1, ...more });
  const crossed = element('area-1', {
    kind: 'paved_area',
    geometry: {
      type: 'polygon',
      points: [
        { x: 0, z: 0 },
        { x: 10, z: 10 },
        { x: 10, z: 0 },
        { x: 0, z: 12 },
      ],
    },
  });

  it('names and selects the item that cannot be saved, and sends nothing', async () => {
    const [first, ...rest] = floors();
    if (first == null) throw new Error('no floor');
    // Two steps from as far away as an item may lie.
    const wall = element('wall-1', {
      kind: 'wall',
      heightM: 2,
      label: 'North Wall',
      geometry: {
        type: 'polyline',
        widthM: 0.2,
        points: [
          { x: 4980, z: 0 },
          { x: 4998.5, z: 0 },
        ],
      },
    });
    serveDesign(3, {
      v: 1,
      siteType: ownType,
      floors: [{ ...first, elements: [...first.elements, wall] }, ...rest],
    });
    putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.browser.layers' }));
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.layers.structures' }));
    fireEvent.click(screen.getByText('North Wall'));
    const key = (name: string) => {
      fireEvent.keyDown(document.body, { key: name, shiftKey: true });
    };
    key('ArrowRight');
    key('ArrowRight');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.click(saveButton());
    expect((await screen.findByRole('alert')).textContent).toBe('layoutDesigner.refused.tooFar');
    expect(putMock).not.toHaveBeenCalled();
    // It is selected: a key moves it back, which a save takes.
    key('ArrowLeft');
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(savedToast).toHaveBeenCalled();
    });
    expect(JSON.stringify(putMock.mock.calls[0])).toContain('"x":4999.5');
  });

  it('leaves out what an imported file holds and no server takes, so the rest is saved', async () => {
    putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    const [first, ...rest] = floors();
    if (first == null) throw new Error('no floor');
    await importChange({
      floors: [{ ...first, elements: [...first.elements, crossed] }, ...rest],
    });
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(savedToast).toHaveBeenCalled();
    });
    const sent = JSON.stringify(putMock.mock.calls[0]);
    expect(sent).not.toContain('area-1');
  });

  it.each([
    ['floors.plan', 'layoutDesigner.refused.plan'],
    ['floors.evseSpaces', 'layoutDesigner.refused.evses'],
    ['stationStyles', 'layoutDesigner.refused.style'],
    ['settings.rows', 'layoutDesigner.refused.unknown'],
  ])('says in plain words why the server refused %s', async (field, text) => {
    const stationId = makeSite().stations[0]?.id;
    putMock.mockRejectedValue(
      new ApiError(400, {
        code: 'VALIDATION_ERROR',
        error: `Invalid site layout design (${field}): x`,
        field,
        details: { stationId },
      }),
    );
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    await importChange();
    fireEvent.click(saveButton());
    expect((await screen.findByRole('alert')).textContent).toBe(text);
  });

  it('never sends a station style the station cannot take', async () => {
    putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    // A style for a station not on the site, and one no station of any kind can take.
    const station = fixture.layout[0];
    if (station == null) throw new Error('no station');
    await importChange({
      stationStyles: { sta_gone: 'ac_slim_post', [station.id]: 'not_a_style' },
    });
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(savedToast).toHaveBeenCalled();
    });
    const [, body] = putMock.mock.calls[0] as [string, { document: Record<string, unknown> }];
    expect(body.document['stationStyles'] ?? {}).toEqual({});
  });

  it('opens View only with a notice when a newer version saved the layout', async () => {
    serveDesign(3, { v: 99, floors: 'from a newer release' });
    renderEditor(true);
    await screen.findByText('layoutDesigner.notice.newerVersion');
    expect(screen.queryByRole('button', { name: 'layoutDesigner.ribbon.save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'layoutDesigner.ribbon.editMode' })).toBeNull();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('turns View only when a save finds a layout a newer version saved', async () => {
    putMock.mockRejectedValue(
      new ApiError(409, {
        code: 'SITE_LAYOUT_DESIGN_STALE',
        details: { revision: 4, unreadable: true },
      }),
    );
    renderEditor(true);
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    expect(screen.queryByText('layoutDesigner.notice.newerVersion')).toBeNull();
    await importChange();
    fireEvent.click(saveButton());
    await screen.findByText('layoutDesigner.notice.newerVersion');
    expect(screen.queryByText('layoutDesigner.confirm.staleTitle')).toBeNull();
    expect(screen.queryByRole('button', { name: 'layoutDesigner.ribbon.save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'layoutDesigner.ribbon.editMode' })).toBeNull();
  });

  it('asks for the view of a station picked in the Browser, and selects it in Edit mode', async () => {
    renderEditor(true);
    const station = fixture.layout[1];
    const row = await screen.findByTestId(`site-layout-list-${station?.id ?? ''}`);
    fireEvent.click(row);
    // Edit mode: the charger with its spaces, so Delete and Turn have something to act on.
    await waitFor(() => {
      expect(row.getAttribute('aria-current')).toBe('true');
    });
    expect(sceneFocus()).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.viewMode' }));
    fireEvent.click(row);
    expect(sceneFocus()).toBe(station?.id);
  });

  it('opens in View mode without Save or Edit for a user who cannot edit', async () => {
    renderEditor(false);
    await screen.findByTestId('site-layout-3d');
    expect(screen.queryByRole('button', { name: 'layoutDesigner.ribbon.save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'layoutDesigner.ribbon.editMode' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'layoutDesigner.ribbon.viewMode' })).toBeNull();
    expect(document.querySelector('input[accept="application/json,.json"]')).not.toBeNull();
    expect(putMock).not.toHaveBeenCalled();
  });
});
