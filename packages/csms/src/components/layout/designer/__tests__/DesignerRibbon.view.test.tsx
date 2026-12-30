// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// View mode shows a small menu; Edit opens it out into the full toolbar and
// back, the same button in place.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { DesignerNavBar } from '../DesignerNavBar';
import { DesignerRibbon, type DesignerMode, type DesignerRibbonProps } from '../DesignerRibbon';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const R = 'layoutDesigner.ribbon.';
const STATIONS = 'sites.layoutView.showList';

function Ribbon(over: Partial<DesignerRibbonProps>): React.JSX.Element {
  const [mode, setMode] = useState<DesignerMode>('view');
  const noop = (): void => undefined;
  return (
    <DesignerRibbon
      mode={mode}
      onMode={setMode}
      status={null}
      canUndo={false}
      canRedo={false}
      onUndo={noop}
      onRedo={noop}
      canEdit
      saving={false}
      dirty={false}
      canSave={false}
      onSave={noop}
      onExport={noop}
      onImport={noop}
      onReset={noop}
      onRegenerate={noop}
      siteTypes={() => null}
      palette={() => null}
      selection={{ count: 0, grouped: false, pinned: false }}
      onTurn={noop}
      onMirror={noop}
      onDuplicate={noop}
      onDelete={noop}
      onGroup={noop}
      onUngroup={noop}
      onPin={noop}
      plan={null}
      onPlanFile={noop}
      onPlanOpacity={noop}
      onPlanLock={noop}
      onPlanRemove={noop}
      showGaps
      onShowGaps={noop}
      showWarnings
      onShowWarnings={noop}
      boxTool={false}
      onBoxTool={noop}
      onSelectAll={noop}
      onClearSelection={noop}
      helpOpen={false}
      onHelp={noop}
      stageTools={noop}
      fullScreen={false}
      onFullScreen={noop}
      {...over}
    />
  );
}

const bar = () => screen.getByRole('toolbar');
const names = () =>
  within(bar())
    .getAllByRole('button')
    .map((b) => b.getAttribute('aria-label') ?? b.textContent);
const button = (name: string) => within(bar()).getByRole('button', { name });

const animate = vi.fn();
let reduced = false;
beforeEach(() => {
  reduced = false;
  animate.mockClear();
  // jsdom has neither the Web Animations API nor matchMedia.
  Object.assign(HTMLElement.prototype, { animate });
  window.matchMedia = (query: string) =>
    ({ matches: reduced && query.includes('reduce') }) as unknown as MediaQueryList;
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, 'animate');
});

describe('the View menu on a desktop', () => {
  it('holds Stations, Full Screen and Edit only, as wide as its content', () => {
    render(<Ribbon />);
    expect(names()).toEqual([STATIONS, `${R}fullScreen`, `${R}editMode`]);
    expect(bar().className).toContain('w-fit');
    expect(bar().className.split(' ')).not.toContain('w-full');
  });

  it('shows Save and the Not Saved mark while there is something to save', () => {
    const onSave = vi.fn();
    render(<Ribbon dirty canSave onSave={onSave} />);
    expect(within(bar()).getByText('layoutDesigner.notSaved')).toBeTruthy();
    fireEvent.click(button(`${R}save`));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('has no Edit button without the write permission', () => {
    render(<Ribbon canEdit={false} onSave={undefined} />);
    expect(names()).toEqual([STATIONS, `${R}fullScreen`]);
  });

  it('opens into the full toolbar and back with the same button, which keeps the focus', () => {
    render(<Ribbon />);
    const mode = button(`${R}editMode`);
    mode.focus();
    fireEvent.click(mode);
    expect(button(`${R}viewMode`)).toBe(mode);
    expect(document.activeElement).toBe(mode);
    expect(names()).toContain(`${R}undo`);
    expect(names()).toContain(`${R}help`);
    expect(bar().className).toContain('w-full');
    expect(screen.getByTestId('designer-mode').textContent).toBe(`${R}editNow`);
    fireEvent.click(mode);
    expect(button(`${R}editMode`)).toBe(mode);
    expect(document.activeElement).toBe(mode);
    expect(names()).toHaveLength(3);
    expect(screen.getByTestId('designer-mode').textContent).toBe(`${R}viewNow`);
    expect(screen.getByTestId('designer-mode').getAttribute('aria-live')).toBe('polite');
  });

  it('keeps the room before the button the same in both modes', () => {
    // Both groups stand in one grid cell, so the wider one sets the width in each mode.
    render(<Ribbon />);
    const groups = () => bar().firstElementChild?.textContent ?? '';
    for (const click of [`${R}editMode`, `${R}viewMode`]) {
      expect(groups()).toContain(`${R}undo`);
      expect(groups()).toContain(`${R}short.list`);
      fireEvent.click(button(click));
    }
  });

  it('animates the change, and changes at once with reduced motion', () => {
    render(<Ribbon />);
    expect(animate).not.toHaveBeenCalled();
    fireEvent.click(button(`${R}editMode`));
    expect(animate).toHaveBeenCalledTimes(1);
    fireEvent.click(button(`${R}viewMode`));
    expect(animate).toHaveBeenCalledTimes(2);
    reduced = true;
    fireEvent.click(button(`${R}editMode`));
    expect(animate).toHaveBeenCalledTimes(2);
  });
});

describe('the View menu on a phone', () => {
  const place = (name: string): number => {
    const all = names();
    return all.length - all.indexOf(name);
  };

  it.each([
    ['a phone', false],
    ['a tablet', true],
  ])(
    'is a small bar with the mode button at the same place from the right on %s',
    (_, captions) => {
      render(<Ribbon compact captions={captions} />);
      expect([...names()].sort()).toEqual(
        [STATIONS, `${R}fullScreen`, `${R}editMode`, `${R}moreTools`].sort(),
      );
      const at = place(`${R}editMode`);
      // The share of the full bar's width the small one takes.
      const share = () => bar().style.width;
      // As the browser writes it: calc(66.6667% + 2px).
      expect(share()).toContain(`${(400 / (captions ? 7 : 6)).toFixed(4)}%`);
      const mode = button(`${R}editMode`);
      mode.focus();
      fireEvent.click(mode);
      expect(place(`${R}viewMode`)).toBe(at);
      expect(document.activeElement).toBe(button(`${R}viewMode`));
      expect(share()).toContain('100%');
    },
  );

  it('adds Save while there is something to save, the mode button in place', () => {
    render(<Ribbon compact canSave dirty />);
    expect(names()).toContain(`${R}save`);
    expect(place(`${R}editMode`)).toBe(2);
  });
});

describe('the navigation bar', () => {
  const nav = (edit: boolean, compact: boolean) => {
    const noop = (): void => undefined;
    render(
      <DesignerNavBar
        edit={edit}
        compact={compact}
        drag="orbit"
        onDrag={noop}
        onZoom={noop}
        onFit={noop}
        onLookAt={noop}
        canLookAt
        camera="orbit"
        onCamera={noop}
        snapMode="grid"
        onNextSnap={noop}
        pivotPicking={false}
        onSetPivot={noop}
        onCenterPivot={noop}
      />,
    );
    return names().map((n) => n.replace('layoutDesigner.', ''));
  };

  it('keeps only what helps looking in View mode', () => {
    expect(nav(false, false)).toEqual([
      'nav.orbit',
      'nav.pan',
      'nav.zoomIn',
      'nav.zoomOut',
      'nav.fit',
      'tools.orbit',
      'tools.planView',
    ]);
    cleanup();
    expect(nav(false, true)).toEqual(['nav.orbit', 'nav.pan', 'nav.fit', 'tools.planView']);
  });

  it('adds Look at Selection, the pivot and Snap in Edit mode', () => {
    expect(nav(true, false)).toEqual(
      expect.arrayContaining(['nav.lookAt', 'nav.setPivot', 'nav.centerPivot', 'snap.grid']),
    );
  });
});

describe('the notes on the drawing in a narrow window', () => {
  const openEdit = (status: React.ReactNode): HTMLElement => {
    render(<Ribbon status={status} />);
    fireEvent.click(button(`${R}editMode`));
    return screen.getByTestId('note').parentElement as HTMLElement;
  };

  it('are never cut off or squeezed away', () => {
    const slot = openEdit(<span data-testid="note">!</span>);
    // It takes what is left of the row, and at least what is in it.
    expect(slot.className.split(' ')).toContain('basis-0');
    expect(slot.className).not.toMatch(/overflow-hidden|min-w-0/);
  });
});
