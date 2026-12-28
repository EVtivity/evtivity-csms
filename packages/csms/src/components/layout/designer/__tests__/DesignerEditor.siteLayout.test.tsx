// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NO_POWER_EQUIPMENT } from '@evtivity/lib/site-layout';
import { designToStored, type DesignFloor } from '@evtivity/lib/site-layout-design';
import { DesignerEditor } from '../DesignerEditor';
import { convertGenerated, layoutForType } from '@evtivity/lib/site-layout-generate';
import { fixtureInputs, type FixtureSite } from './helpers/fixture-site';
import { ownTypeOf } from '@evtivity/lib/site-layout-generate';
import { PALETTE_DRAG } from '../PaletteStrip';
import { SITE_TYPE_DRAG } from '../SiteTypeTiles';
import type { DesignerSite } from '../designer-site';
import harbor from './fixtures/harbor-point.json';
import { siteRegion } from '@evtivity/lib/site-region';

const { getMock, putMock, savedToast } = vi.hoisted(() => {
  // jsdom has no matchMedia: every media query reads false (the desktop frame).
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return { getMock: vi.fn(), putMock: vi.fn(), savedToast: vi.fn() };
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
    api: { get: getMock, put: putMock, post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
    getApiErrorCode: (err: unknown) =>
      err instanceof ApiError ? ((err.body as { code?: string }).code ?? null) : null,
  };
});

vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

vi.mock('@/components/saved-message', () => ({ useSavedToast: () => savedToast }));

// The 3D scene (three.js) has its own tests; the editor only needs its props.
vi.mock('../../SiteLayout3D', () => ({
  default: () => <div data-testid="site-layout-3d" />,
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

function serveDesign(revision: number, document: unknown = SERVER_DOC): void {
  getMock.mockImplementation((path: string) =>
    Promise.resolve(
      path.endsWith('/layout-design')
        ? { revision, document, updatedAt: null, updatedBy: null }
        : {},
    ),
  );
}

function renderEditor(canEdit: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (site: DesignerSite) => (
    <QueryClientProvider client={client}>
      <DesignerEditor siteId="sit_1" canEdit={canEdit} title="Harbor Point" site={site} />
    </QueryClientProvider>
  );
  const view = render(ui(makeSite()));
  return {
    rerenderWithNewSite: () => {
      view.rerender(ui(makeSite()));
    },
  };
}

const saveButton = () => screen.getByRole('button', { name: 'layoutDesigner.ribbon.save' });
const saveDisabled = () => (saveButton() as HTMLButtonElement).disabled;
const bar = () => screen.queryByRole('toolbar', { name: 'layoutDesigner.siteLayout.label' });
const count = (field: string) =>
  within(screen.getByRole('group', { name: `layoutDesigner.siteLayout.fields.${field}` }));
const more = (field: string) =>
  count(field).getByRole('button', { name: 'layoutDesigner.siteLayout.more' });
const less = (field: string) =>
  count(field).getByRole('button', { name: 'layoutDesigner.siteLayout.less' });

/** Saves and returns the document the editor sent. */
async function savedDocument(): Promise<Record<string, unknown>> {
  putMock.mockResolvedValue({ revision: 4, updatedAt: '2026-12-17T10:01:00Z' });
  fireEvent.click(saveButton());
  await waitFor(() => {
    expect(savedToast).toHaveBeenCalled();
  });
  const [, body] = putMock.mock.calls[0] as [string, { document: Record<string, unknown> }];
  return body.document;
}

async function opened(canEdit = true): Promise<void> {
  renderEditor(canEdit);
  await waitFor(() => {
    expect(saveDisabled()).toBe(true);
  });
}

beforeEach(() => {
  localStorage.setItem('layout-designer-bar:site-layout', 'open');
  serveDesign(3);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Gestures and Keys', () => {
  it('is never wider than the drawing, as on a phone', async () => {
    await opened();
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.help' }));
    const help = document
      .getElementById('layout-designer-help-title')
      ?.closest('section') as HTMLElement;
    // The box at the right edge, and the help in it.
    expect(help.closest('.absolute')?.className).toContain('max-w-[calc(100%-1.5rem)]');
    expect(help.parentElement?.className).toContain('max-w-full');
    expect(help.className).toContain('max-w-full');
  });
});

describe('a drag over the designer', () => {
  it('is taken at every element it enters, a label or handle included', async () => {
    await opened();
    const enter = (type: string) =>
      fireEvent.dragEnter(screen.getByTestId('site-layout-3d'), {
        dataTransfer: { types: [type], dropEffect: 'none' },
      });
    // fireEvent returns false when the drag was accepted (default prevented).
    expect(enter(PALETTE_DRAG)).toBe(false);
    expect(enter(SITE_TYPE_DRAG)).toBe(false);
    expect(enter('Files')).toBe(false);
    expect(enter('text/plain')).toBe(true);
  });
});

describe('DesignerEditor site layout values', () => {
  it('starts folded and stays as the user left it', async () => {
    localStorage.clear();
    await opened();
    const buttons = (name: string) => screen.queryAllByRole('button', { name });
    expect(bar()).toBeNull();
    // The layout values and the history.
    const folded = buttons('layoutDesigner.bars.unfold');
    expect(folded).toHaveLength(2);
    fireEvent.click(folded[0] as HTMLElement);
    expect(bar()).toBeTruthy();
    cleanup();
    await opened();
    expect(bar()).toBeTruthy();
    fireEvent.click(buttons('layoutDesigner.bars.fold')[0] as HTMLElement);
    expect(bar()).toBeNull();
    localStorage.clear();
  });

  it('adds a spot to each row as one change and saves it with the redrawn floor', async () => {
    await opened();
    expect(
      count('spotsPerRow').getByRole('button', { name: 'layoutDesigner.siteLayout.typeCount' })
        .textContent,
    ).toBe('12');
    fireEvent.click(more('spotsPerRow'));
    await waitFor(() => {
      expect(saveDisabled()).toBe(false);
    });
    expect(
      count('spotsPerRow').getByRole('button', { name: 'layoutDesigner.siteLayout.typeCount' })
        .textContent,
    ).toBe('13');
    const doc = await savedDocument();
    expect(doc['settings']).toEqual({ spotsPerRow: 13 });
    expect(JSON.stringify(doc['floors'])).not.toBe(JSON.stringify(SERVER_DOC.floors));
  });

  it('asks before one row more only when a drawn building stands there, and names it', async () => {
    // Just past the last row of spaces.
    const past =
      Math.max(
        ...floors().flatMap((f) =>
          f.elements.flatMap((e) => (e.geometry.type === 'rect' ? [e.geometry.center.z] : [])),
        ),
      ) + 3;
    const withBuilding = (x: number, z: number) => ({
      ...SERVER_DOC,
      floors: (SERVER_DOC.floors as DesignFloor[]).map((f) => ({
        ...f,
        elements: [
          ...f.elements,
          {
            id: 'mine',
            kind: 'building',
            v: 1,
            heightM: 4,
            geometry: {
              type: 'polygon',
              points: [
                { x, z },
                { x: x + 6, z },
                { x: x + 6, z: z + 60 },
                { x, z: z + 60 },
              ],
            },
          },
        ],
      })),
    });
    const rows = () =>
      count('rows').getByRole('button', { name: 'layoutDesigner.siteLayout.typeCount' })
        .textContent;
    serveDesign(3, withBuilding(6, past));
    await opened();
    fireEvent.click(more('rows'));
    expect(await screen.findByText('layoutDesigner.confirm.valueTitle')).toBeTruthy();
    expect(screen.getByText('layoutDesigner.confirm.removes')).toBeTruthy();
    expect(rows()).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.confirm.valueConfirm' }));
    await waitFor(() => {
      expect(rows()).toBe('4');
    });
    cleanup();
    serveDesign(3, withBuilding(-200, past));
    await opened();
    fireEvent.click(more('rows'));
    await waitFor(() => {
      expect(rows()).toBe('4');
    });
    expect(screen.queryByText('layoutDesigner.confirm.valueTitle')).toBeNull();
    expect(JSON.stringify((await savedDocument())['floors'])).toContain('"mine"');
  });

  it('undoes and redoes a layout value as one step', async () => {
    await opened();
    fireEvent.click(more('rows'));
    const shown = () =>
      count('rows').getByRole('button', { name: 'layoutDesigner.siteLayout.typeCount' })
        .textContent;
    await waitFor(() => {
      expect(shown()).toBe('4');
    });
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.undo' }));
    await waitFor(() => {
      expect(shown()).toBe('3');
    });
    // Back at the saved drawing nothing is left to save.
    expect(saveDisabled()).toBe(true);
    expect(screen.queryByText('layoutDesigner.notSaved')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.redo' }));
    await waitFor(() => {
      expect(shown()).toBe('4');
    });
    expect(saveDisabled()).toBe(false);
    expect((await savedDocument())['settings']).toEqual({ rows: 4 });
  });

  it('turns the lot and switches the charger placement', async () => {
    await opened();
    const islands = screen.getByRole('button', {
      name: 'sites.layoutSettings.chargerPlacementIslands',
    });
    expect(islands.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(islands);
    await waitFor(() => {
      expect(
        screen
          .getByRole('button', { name: 'sites.layoutSettings.chargerPlacementIslands' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
    });
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.siteLayout.turn' }));
    expect((await savedDocument())['settings']).toEqual({
      chargerPlacement: 'islands',
      facingDeg: 90,
    });
  });

  it('refuses fewer spots than the stations need: the step is disabled and a typed count is refused', async () => {
    await opened();
    // 11 chargers with two EVSEs on two Lot Edge rows: 12 spots a row hold 12 of them, 11 hold 10.
    expect((less('spotsPerRow') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(
      count('spotsPerRow').getByRole('button', { name: 'layoutDesigner.siteLayout.typeCount' }),
    );
    const input = count('spotsPerRow').getByRole('textbox');
    fireEvent.change(input, { target: { value: '11' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(input.closest('form')?.textContent).toMatch(
      /tooFew layoutDesigner\.siteLayout\.sideBySide/,
    );
    // 22 spots in all would do for the 22 they need: only a lower total names the number.
    fireEvent.change(input, { target: { value: '10' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(input.closest('form')?.textContent).toMatch(
      /tooFew layoutDesigner\.siteLayout\.spotsNeeded layoutDesigner\.siteLayout\.sideBySide/,
    );
    expect(saveDisabled()).toBe(true);
    // The field stays open with the reason, for another number.
    fireEvent.change(input, { target: { value: '13' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect((less('spotsPerRow') as HTMLButtonElement).disabled).toBe(false);
    });
    expect((await savedDocument())['settings']).toEqual({ spotsPerRow: 13 });
  });

  it('keeps the count of the other side when one side of a street changes', async () => {
    const street = layoutForType(makeSite(), 'curbside').floors;
    serveDesign(3, designToStored({ v: 1, siteType: 'curbside', floors: street }));
    await opened();
    const shown = (field: string) =>
      Number(
        count(field).getByRole('button', { name: 'layoutDesigner.siteLayout.typeCount' })
          .textContent,
      );
    const [left, right] = [shown('chargersLeft'), shown('chargersRight')];
    expect(left).toBeGreaterThan(0);
    fireEvent.click(more('chargersRight'));
    await waitFor(() => {
      expect(shown('chargersRight')).toBe(right + 1);
    });
    expect(shown('chargersLeft')).toBe(left);
    expect((await savedDocument())['settings']).toEqual({
      chargersLeft: left,
      chargersRight: right + 1,
    });
  });

  it('undoes by keyboard after Save turned its own button off', async () => {
    await opened();
    const rows = () =>
      count('rows').getByRole('button', { name: 'layoutDesigner.siteLayout.typeCount' })
        .textContent;
    fireEvent.click(more('rows'));
    await savedDocument();
    await waitFor(() => {
      expect(saveDisabled()).toBe(true);
    });
    // A disabled button gives the focus back to the page.
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    await waitFor(() => {
      expect(rows()).toBe('3');
    });
    // The server holds the change that was undone.
    expect(saveDisabled()).toBe(false);
  });

  it('moves a charger chosen in the list with the arrow keys, but never from a text field', async () => {
    await opened();
    const station = fixture.layout[1];
    const row = screen.getByTestId(`site-layout-list-${station?.id ?? ''}`);
    fireEvent.click(row);
    await waitFor(() => {
      expect(row.getAttribute('aria-current')).toBe('true');
    });
    const field = document.createElement('input');
    document.body.append(field);
    fireEvent.keyDown(field, { key: 'ArrowRight' });
    expect(saveDisabled()).toBe(true);
    field.remove();
    fireEvent.keyDown(row, { key: 'ArrowRight', shiftKey: true });
    await waitFor(() => {
      expect(saveDisabled()).toBe(false);
    });
    const saved = (await savedDocument())['floors'] as DesignFloor[];
    const at = (all: DesignFloor[]) =>
      all.flatMap((f) => f.equipment).find((q) => q.refId === station?.id)?.at.x ?? 0;
    expect(at(saved) - at(floors())).toBeCloseTo(1, 3);
  });

  it('shows no layout controls to a reader', async () => {
    renderEditor(false);
    await waitFor(() => {
      expect(screen.queryByTestId('site-layout-3d')).not.toBeNull();
    });
    expect(bar()).toBeNull();
  });
});
