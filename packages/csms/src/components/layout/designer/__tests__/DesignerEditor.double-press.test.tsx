// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A double click or double tap on an item of the layout moves the view once.

import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NO_POWER_EQUIPMENT } from '@evtivity/lib/site-layout';
import { designToStored } from '@evtivity/lib/site-layout-design';
import { DesignerEditor } from '../DesignerEditor';
import { convertGenerated } from '@evtivity/lib/site-layout-generate';
import { fixtureInputs, type FixtureSite } from './helpers/fixture-site';
import { ownTypeOf } from '@evtivity/lib/site-layout-generate';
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

const focusOn = vi.hoisted(() => vi.fn());
const pickAt = vi.hoisted(() => vi.fn());
const sceneProps = vi.hoisted(() => vi.fn());

// The 3D scene (three.js) has its own tests: a canvas, a station marker, a popup, and the
// scene functions the editor calls.
vi.mock('../../SiteLayout3D', () => {
  const doing = (known: Record<string, unknown>) =>
    new Proxy(known, { get: (o, key) => (key in o ? o[key as string] : () => null) });
  const scene = doing({
    designer: doing({
      focusOn,
      pickAt,
      toScreen: () => ({ x: 0, y: 0 }),
      groundAt: () => ({ x: 0, z: 0 }),
    }),
  });
  return {
    default: (props: { onScene?: (scene: unknown) => void; doubleClickFocus?: boolean }) => {
      const { onScene } = props;
      sceneProps(props.doubleClickFocus);
      useEffect(() => {
        onScene?.(scene);
      }, [onScene]);
      return (
        <div>
          <canvas data-testid="canvas" />
          <button type="button" data-scene-marker data-testid="marker" />
          <p data-testid="popup" />
        </div>
      );
    },
  };
});

vi.mock('../ViewCube', () => ({ ViewCube: () => null }));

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

const station = () => floors()[0]?.equipment.find((q) => q.kind === 'station');

beforeEach(() => {
  serveDesign(3);
  pickAt.mockReturnValue({ kind: 'station', id: station()?.refId ?? '' });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const tap = (at: HTMLElement, timeStamp: number, more = {}) => {
  for (const type of ['pointerdown', 'pointerup']) {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    Object.defineProperties(e, {
      pointerType: { value: 'touch' },
      pointerId: { value: 1 },
      isPrimary: { value: true },
      timeStamp: { value: timeStamp },
      ...Object.fromEntries(Object.entries(more).map(([k, value]) => [k, { value }])),
    });
    fireEvent(at, e);
  }
};

describe('a double click or double tap on the layout', () => {
  const opened = async (mode: string) => {
    renderEditor(mode === 'edit');
    if (mode === 'edit') {
      await screen.findByRole('button', { name: 'layoutDesigner.ribbon.save' });
    }
    const canvas = await screen.findByTestId('canvas');
    await waitFor(() => {
      expect(sceneProps).toHaveBeenCalled();
    });
    return canvas;
  };
  const framed = () => {
    const at = station()?.at;
    expect(focusOn.mock.calls).toEqual([
      [
        {
          ids: [expect.stringMatching(/^eq:station:/)],
          at: { x: at?.x, z: at?.z },
          sizeM: expect.any(Number) as number,
        },
      ],
    ]);
    return (focusOn.mock.calls[0]?.[0] as { sizeM: number }).sizeM;
  };

  it.each(['view', 'edit'])(
    'frames the charger once, by mouse and finger alike: %s',
    async (mode) => {
      const canvas = await opened(mode);
      // The scene leaves it to the editor.
      expect(sceneProps).toHaveBeenLastCalledWith(false);
      fireEvent.doubleClick(canvas);
      const byMouse = framed();
      focusOn.mockClear();
      tap(canvas, 1000);
      expect(focusOn).not.toHaveBeenCalled();
      tap(canvas, 1200);
      // The browser's own double click after two taps moves nothing again.
      fireEvent.doubleClick(canvas);
      expect(framed()).toBe(byMouse);
      // A third tap starts a new pair, and a slow second tap is no double tap.
      tap(canvas, 1300);
      tap(canvas, 1700);
      expect(focusOn).toHaveBeenCalledTimes(1);
    },
  );

  it('counts a station marker as the drawing, and no popup or window over it', async () => {
    await opened('view');
    fireEvent.doubleClick(screen.getByTestId('popup'));
    tap(screen.getByTestId('popup'), 1000);
    tap(screen.getByTestId('popup'), 1100);
    expect(focusOn).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByTestId('marker'), { pointerType: 'mouse' });
    fireEvent.doubleClick(screen.getByTestId('marker'));
    framed();
  });

  it('takes two fingers for a pinch', async () => {
    const canvas = await opened('view');
    tap(canvas, 1000);
    tap(canvas, 1010, { isPrimary: false });
    tap(canvas, 1100);
    expect(focusOn).not.toHaveBeenCalled();
  });
});

describe('two fingers on the layout', () => {
  /** Presses of fingers 1 and 2 as a phone sends them, and what the canvas (its camera) gets. */
  const fingers = (canvas: HTMLElement) => {
    const got: string[] = [];
    for (const type of ['pointerdown', 'pointercancel'] as const) {
      canvas.addEventListener(type, (e) => got.push(`${type} ${String(e.pointerId)}`));
    }
    const send = (type: string, at: HTMLElement, pointerId: number, x: number) => {
      fireEvent(
        at,
        new PointerEvent(type, {
          pointerId,
          pointerType: 'touch',
          isPrimary: pointerId === 1,
          clientX: x,
          clientY: 50,
          buttons: type === 'pointerup' ? 0 : 1,
          bubbles: true,
          cancelable: true,
        }),
      );
    };
    return { got, send };
  };
  const undo = () => screen.getByRole('button', { name: 'layoutDesigner.ribbon.undo' });
  const selected = () =>
    document.querySelector('[data-canvas-part]') != null ||
    screen.queryByRole('toolbar', { name: 'layoutDesigner.selection.label' }) != null;
  const editor = async () => {
    renderEditor(true);
    await screen.findByRole('button', { name: 'layoutDesigner.ribbon.save' });
    const canvas = await screen.findByTestId('canvas');
    const stage = canvas.closest<HTMLElement>('[data-designer-stage]');
    if (stage == null) throw new Error('no stage');
    stage.setPointerCapture = () => undefined;
    stage.hasPointerCapture = () => false;
    return canvas;
  };

  it('select an item with one finger', async () => {
    const canvas = await editor();
    const { send } = fingers(canvas);
    send('pointerdown', canvas, 1, 50);
    send('pointerup', canvas, 1, 50);
    await waitFor(() => {
      expect(selected()).toBe(true);
    });
  });

  it.each([
    ['at once', false],
    ['after a drag of the item began', true],
  ])('move the view when the first lands on an item: %s', async (_, drags) => {
    const canvas = await editor();
    const { got, send } = fingers(canvas);
    send('pointerdown', canvas, 1, 50);
    // The editor holds the press of the item: the camera has not seen it.
    expect(got).toEqual([]);
    if (drags) send('pointermove', canvas, 1, 90);
    send('pointerdown', canvas, 2, 150);
    // Both fingers reach the camera, the first one no longer the editor's.
    expect(got).toEqual(['pointercancel 1', 'pointerdown 1', 'pointerdown 2']);
    send('pointermove', canvas, 1, 20);
    send('pointermove', canvas, 2, 190);
    send('pointerup', canvas, 1, 20);
    send('pointerup', canvas, 2, 190);
    expect(selected()).toBe(false);
    expect((undo() as HTMLButtonElement).disabled).toBe(true);
  });

  it('move the view from a station marker in View mode, and one finger still taps it', async () => {
    renderEditor(false);
    const canvas = await screen.findByTestId('canvas');
    const { got, send } = fingers(canvas);
    const marker = screen.getByTestId('marker');
    send('pointerdown', marker, 1, 50);
    expect(got).toEqual([]);
    send('pointerdown', marker, 2, 80);
    expect(got).toEqual(['pointerdown 1', 'pointerdown 2']);
    // A finger on a window or bar over the drawing is none of the two.
    got.length = 0;
    send('pointerup', marker, 1, 50);
    send('pointerup', marker, 2, 80);
    send('pointerdown', screen.getByTestId('popup'), 1, 50);
    send('pointerdown', canvas, 2, 80);
    expect(got).toEqual(['pointerdown 2']);
  });
});
