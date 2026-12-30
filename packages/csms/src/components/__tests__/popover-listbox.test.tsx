// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The floating list of the search and suggestion pickers: rendered in a portal
// outside the dialog body or card that holds the field, so nothing clips it.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { SearchCombobox } from '../ui/search-combobox';
import { Combobox } from '../ui/combobox';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogTitle } from '../ui/dialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

Element.prototype.scrollIntoView = vi.fn();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ITEMS = [
  { id: 'a', name: 'Alpha' },
  { id: 'b', name: 'Bravo' },
];

function Search({
  onSelect,
}: {
  onSelect?: ((id: string) => void) | undefined;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  return (
    <SearchCombobox
      aria-label="Find"
      query={query}
      onQueryChange={setQuery}
      items={ITEMS}
      getKey={(i) => i.id}
      renderItem={(i) => i.name}
      onSelect={(i) => {
        onSelect?.(i.id);
      }}
    />
  );
}

function InDialog({
  onOpenChange,
  onSelect,
}: {
  onOpenChange: (open: boolean) => void;
  onSelect?: (id: string) => void;
}): React.JSX.Element {
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent scrollable>
        <DialogTitle>Assign</DialogTitle>
        <DialogBody data-testid="dialog-body" className="overflow-hidden">
          <Search onSelect={onSelect} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

describe('PopoverListbox', () => {
  it('renders the list of a picker in a dialog outside the dialog body, fixed to the viewport', () => {
    render(<InDialog onOpenChange={vi.fn()} />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    const list = screen.getByRole('listbox');
    expect(screen.getByTestId('dialog-body').contains(list)).toBe(false);
    // Still inside the modal, so screen readers and the focus checks keep it.
    expect(list.parentElement).toBe(screen.getByRole('dialog'));
    expect(list.className).toContain('fixed');
    expect(list.className).toContain('bg-popover');
    expect(list.className).toContain('shadow-lg');
  });

  it('lies above the layer its field is in', () => {
    render(
      <div style={{ zIndex: 1000 }}>
        <section style={{ zIndex: 890 }}>
          <Search />
        </section>
      </div>,
    );
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    const list = screen.getByRole('listbox');
    expect(list.parentElement).toBe(document.body);
    // After the page in the same layer, so on top of it.
    expect(Number(list.style.zIndex)).toBeGreaterThanOrEqual(1000);
    cleanup();
    render(<Search />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    expect(screen.getByRole('listbox').style.zIndex).toBe('50');
  });

  it('goes into the element in full screen with its field', () => {
    render(
      <div data-testid="stage">
        <Search />
      </div>,
    );
    const stage = screen.getByTestId('stage');
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: stage });
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    expect(stage.contains(screen.getByRole('listbox'))).toBe(true);
    Reflect.deleteProperty(document, 'fullscreenElement');
  });

  it('renders the list into the page body outside a dialog', () => {
    render(
      <div data-testid="card" className="overflow-hidden">
        <Search />
      </div>,
    );
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    const list = screen.getByRole('listbox');
    expect(screen.getByTestId('card').contains(list)).toBe(false);
    expect(list.parentElement).toBe(document.body);
  });

  it('closes the list on Escape and leaves the dialog open, then a second Escape closes the dialog', () => {
    const onOpenChange = vi.fn();
    render(<InDialog onOpenChange={onOpenChange} />);
    const input = screen.getByRole('combobox', { name: 'Find' });
    fireEvent.focus(input);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('picks with a click in the portal list (the outside-click check counts the list as inside)', () => {
    const onSelect = vi.fn();
    render(<InDialog onOpenChange={vi.fn()} onSelect={onSelect} />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    const option = screen.getByRole('option', { name: 'Bravo' });
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('closes on a click outside the field and the list', () => {
    render(<Search />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens under the field, as wide as it', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 100, y: 200, width: 300, height: 40 }),
    );
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(80);
    render(<Search />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    const list = screen.getByRole('listbox');
    expect(list.style.top).toBe('244px');
    expect(list.style.left).toBe('100px');
    expect(list.style.width).toBe('300px');
    expect(list.style.bottom).toBe('');
    expect(list.style.maxHeight).toBe('240px');
    expect(list.style.visibility).toBe('');
  });

  it('flips above the field when there is no room below', () => {
    const height = window.innerHeight;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: height - 60, width: 300, height: 40 }),
    );
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
    render(<Search />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    const list = screen.getByRole('listbox');
    expect(list.style.top).toBe('');
    expect(list.style.bottom).toBe('64px');
    expect(list.style.maxHeight).toBe('240px');
  });

  /** The dialog of `InDialog` with buttons: the field at `field`, the buttons from `buttons` on. */
  function openWithButtons(field: number, buttons: number, listHeight: number): HTMLElement {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const y = this.hasAttribute('data-dialog-footer') ? buttons : field;
      return DOMRect.fromRect({ x: 0, y, width: 300, height: 40 });
    });
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(listHeight);
    render(
      <Dialog open onOpenChange={vi.fn()}>
        <DialogContent>
          <DialogTitle>Pair</DialogTitle>
          <Search />
          <DialogFooter>
            <button type="button">Cancel</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    return screen.getByRole('listbox');
  }

  it('ends above the buttons of its dialog, so Cancel keeps its click', () => {
    // 200 px between the field (100 to 140) and the buttons, less 12 px of space.
    const list = openWithButtons(100, 340, 400);
    expect(list.style.top).toBe('144px');
    expect(list.style.maxHeight).toBe('188px');
  });

  it('opens above the field when the buttons leave too little room, and stays there', () => {
    const list = openWithButtons(300, 400, 400);
    expect(list.style.top).toBe('');
    expect(list.style.maxHeight).toBe('240px');
    // Typing leaves one result: it would fit under the field, but the list does not jump.
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(36);
    fireEvent.change(screen.getByRole('combobox', { name: 'Find' }), { target: { value: 'Al' } });
    expect(screen.getByRole('listbox').style.top).toBe('');
  });

  it('stays readable over the buttons when neither side has room beside them', () => {
    const list = openWithButtons(60, 130, 400);
    expect(list.style.top).toBe('104px');
    expect(list.style.maxHeight).toBe('240px');
  });

  it('moves with the field when an ancestor scrolls', () => {
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(DOMRect.fromRect({ x: 0, y: 100, width: 300, height: 40 }));
    render(<Search />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find' }));
    expect(screen.getByRole('listbox').style.top).toBe('144px');
    rect.mockReturnValue(DOMRect.fromRect({ x: 0, y: 50, width: 300, height: 40 }));
    fireEvent.scroll(document.body);
    expect(screen.getByRole('listbox').style.top).toBe('94px');
  });

  it('closes the list of the suggestion Combobox when Enter sends the form', () => {
    render(<Combobox aria-label="Make" value="" onChange={vi.fn()} options={['Audi', 'BMW']} />);
    const input = screen.getByRole('combobox', { name: 'Make' });
    fireEvent.focus(input);
    expect(screen.getByRole('listbox')).toBeTruthy();
    // Not prevented, so the browser sends the form.
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('gives the suggestion Combobox the same floating list', () => {
    render(
      <div data-testid="card" className="overflow-hidden">
        <Combobox aria-label="Make" value="" onChange={vi.fn()} options={['Audi', 'BMW']} />
      </div>,
    );
    fireEvent.focus(screen.getByRole('combobox', { name: 'Make' }));
    const list = screen.getByRole('listbox');
    expect(list.parentElement).toBe(document.body);
    expect(list.className).toContain('fixed');
    fireEvent.click(screen.getByRole('option', { name: 'BMW' }));
  });
});
