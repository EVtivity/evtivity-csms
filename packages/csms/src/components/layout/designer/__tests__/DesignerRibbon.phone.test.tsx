// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The phone toolbar in Edit mode fits beside the page's padding on a 375 px
// phone, so More Tools (every other tool) stays on the screen.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DesignerRibbon, type DesignerRibbonProps } from '../DesignerRibbon';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

/** The stage of a 375 px phone: the page's 16 px, the card's border and 24 px and the stage's border and 8 px at each side. */
const BAR_WIDTH_PX = 375 - 2 * (16 + 1 + 24 + 1 + 8);
/** The bar's own border and padding, and a button for a finger. */
const BAR_EDGES_PX = 2 * (1 + 2);
const BUTTON_PX = 44;

function renderRibbon(over: Partial<DesignerRibbonProps> = {}) {
  const props: DesignerRibbonProps = {
    mode: 'edit',
    onMode: vi.fn(),
    status: null,
    canUndo: true,
    canRedo: true,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    canEdit: true,
    saving: false,
    dirty: true,
    canSave: true,
    onSave: vi.fn(),
    onExport: vi.fn(),
    onImport: vi.fn(),
    onReset: vi.fn(),
    onRegenerate: vi.fn(),
    siteTypes: () => null,
    palette: () => null,
    selection: { count: 0, grouped: false, pinned: false },
    onTurn: vi.fn(),
    onMirror: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onGroup: vi.fn(),
    onUngroup: vi.fn(),
    onPin: vi.fn(),
    plan: null,
    onPlanFile: vi.fn(),
    onPlanOpacity: vi.fn(),
    onPlanLock: vi.fn(),
    onPlanRemove: vi.fn(),
    showGaps: true,
    onShowGaps: vi.fn(),
    showWarnings: true,
    onShowWarnings: vi.fn(),
    boxTool: false,
    onBoxTool: vi.fn(),
    onSelectAll: vi.fn(),
    onClearSelection: vi.fn(),
    helpOpen: false,
    onHelp: vi.fn(),
    stageTools: vi.fn(),
    fullScreen: false,
    onFullScreen: vi.fn(),
    compact: true,
    captions: false,
    onMore: vi.fn(),
    onHistory: vi.fn(),
    ...over,
  };
  render(<DesignerRibbon {...props} />);
  return props;
}

afterEach(cleanup);

describe('the phone toolbar', () => {
  it('fits a 375 px phone in Edit mode, More Tools included', () => {
    renderRibbon();
    const bar = screen.getByRole('toolbar');
    const buttons = within(bar).getAllByRole('button');
    expect(
      within(bar).getByRole('button', { name: 'layoutDesigner.ribbon.moreTools' }),
    ).toBeTruthy();
    expect(buttons.length * BUTTON_PX + BAR_EDGES_PX).toBeLessThanOrEqual(BAR_WIDTH_PX);
  });

  it('opens History from More Tools and closes the sheet', () => {
    const props = renderRibbon({ moreOpen: true });
    // The sheet starts as the short list of its sections.
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.view' }));
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.history' }));
    expect(props.onHistory).toHaveBeenCalledTimes(1);
    expect(props.onMore).toHaveBeenCalledWith(false);
  });

  it('keeps History in the bar from 640 px, where names show under the icons', () => {
    renderRibbon({ captions: true });
    expect(
      within(screen.getByRole('toolbar')).getByRole('button', {
        name: 'layoutDesigner.ribbon.history',
      }),
    ).toBeTruthy();
  });
});
