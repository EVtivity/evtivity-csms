// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The customize controls of the Live dashboard. Pointer dragging runs in the
// E2E dashboard spec; the keyboard reorder runs here on stubbed widget boxes.

import { useEffect } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { name?: string }) =>
      opts?.name != null ? `${key}:${opts.name}` : key,
  }),
}));
// The write buttons read the viewer's permissions: this viewer holds them all.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { dragAnnouncements, SortableZone } from '../SortableZone';
import { SortableWidget } from '../SortableWidget';
import { DashboardCustomizeBar, DashboardCustomizeButton } from '../DashboardCustomizeBar';
import dashboardSource from '../../../pages/Dashboard.tsx?raw';
import customizeBarSource from '../DashboardCustomizeBar.tsx?raw';

afterEach(() => {
  cleanup();
});

function zone(editing: boolean, onHide = vi.fn()): void {
  render(
    <SortableZone
      ids={['a', 'b']}
      names={{ a: 'Alpha', b: 'Beta' }}
      editing={editing}
      onMove={vi.fn()}
    >
      {['a', 'b'].map((id) => (
        <SortableWidget
          key={id}
          id={id}
          name={id === 'a' ? 'Alpha' : 'Beta'}
          editing={editing}
          onHide={onHide}
        >
          <p>{`content ${id}`}</p>
        </SortableWidget>
      ))}
    </SortableZone>,
  );
}

function Mounted({ onMount }: { onMount: () => void }): React.JSX.Element {
  useEffect(onMount, [onMount]);
  return <p>widget</p>;
}

describe('dashboard customize controls', () => {
  it('never remounts a widget when edit mode turns on or off', () => {
    const onMount = vi.fn();
    const tree = (editing: boolean): React.JSX.Element => (
      <SortableZone ids={['a']} names={{ a: 'Alpha' }} editing={editing} onMove={vi.fn()}>
        <SortableWidget id="a" name="Alpha" editing={editing} onHide={vi.fn()}>
          <Mounted onMount={onMount} />
        </SortableWidget>
      </SortableZone>
    );
    const { rerender } = render(tree(false));
    rerender(tree(true));
    expect(screen.getByRole('button', { name: 'dashboard.moveWidget:Alpha' })).toBeTruthy();
    rerender(tree(false));
    expect(screen.queryByRole('button')).toBeNull();
    expect(onMount).toHaveBeenCalledTimes(1);
  });

  it('puts the controls above the widget, never over one of its links or fields', () => {
    zone(true);
    const bar = screen.getByRole('button', { name: 'dashboard.hideWidget:Alpha' }).parentElement;
    expect(bar?.className).not.toContain('absolute');
    expect(bar?.className).toContain('self-end');
    expect(bar?.parentElement?.className).toContain('flex-col');
  });

  it('renders the widgets alone outside edit mode', () => {
    zone(false);
    expect(screen.getByText('content a')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('gives each widget a named drag handle and hide button in edit mode', () => {
    const onHide = vi.fn();
    zone(true, onHide);
    const handle = screen.getByRole('button', { name: 'dashboard.moveWidget:Alpha' });
    // The keyboard picks the widget up from the handle.
    expect(handle.getAttribute('tabindex')).toBe('0');
    expect(handle.className).toContain('touch-none');
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.hideWidget:Beta' }));
    expect(onHide).toHaveBeenCalledWith('b');
  });

  it('switches the Customize button to Done', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <DashboardCustomizeButton editing={false} onEditingChange={onChange} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<DashboardCustomizeButton editing onEditingChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.doneCustomizing' }));
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('is a 40 px icon button named by its label', () => {
    render(<DashboardCustomizeButton editing={false} onEditingChange={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'dashboard.customize' });
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button.className).toContain('h-10');
    expect(button.className).toContain('w-10');
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('opens the Customize tooltip on the left of the button', () => {
    expect(customizeBarSource).toContain('<Tooltip content={label} side="left">');
  });

  it('keeps the dashboard mode toggle at the 40 px control height (SegmentedControl)', () => {
    expect(dashboardSource).toContain('<SegmentedControl');
  });

  it('shows hidden widgets back and resets after a confirmation', async () => {
    const onShow = vi.fn();
    const onReset = vi.fn();
    render(
      <DashboardCustomizeBar
        hidden={[{ id: 'chart.freeVend', name: 'Free Vend' }]}
        onShow={onShow}
        onReset={onReset}
        isResetting={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.showWidget:Free Vend' }));
    expect(onShow).toHaveBeenCalledWith('chart.freeVend');
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.resetLayout' }));
    expect(onReset).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'dashboard.resetLayout' }));
    expect(onReset).toHaveBeenCalled();
  });

  it('says when nothing is hidden', () => {
    render(
      <DashboardCustomizeBar hidden={[]} onShow={vi.fn()} onReset={vi.fn()} isResetting={false} />,
    );
    expect(screen.getByText('dashboard.noHiddenWidgets')).toBeTruthy();
  });

  it('moves a widget with Move Up and Move Down below md, the drag handle from md', () => {
    const up = vi.fn();
    const down = vi.fn();
    render(
      <SortableZone ids={['a', 'b']} names={{ a: 'Alpha', b: 'Beta' }} editing onMove={vi.fn()}>
        <SortableWidget id="a" name="Alpha" editing onHide={vi.fn()} onMoveDown={down}>
          <p>a</p>
        </SortableWidget>
        <SortableWidget id="b" name="Beta" editing onHide={vi.fn()} onMoveUp={up}>
          <p>b</p>
        </SortableWidget>
      </SortableZone>,
    );
    // The first widget cannot move up, the last cannot move down.
    const firstUp = screen.getByRole('button', { name: 'dashboard.moveWidgetUp:Alpha' });
    expect((firstUp as HTMLButtonElement).disabled).toBe(true);
    const lastDown = screen.getByRole('button', { name: 'dashboard.moveWidgetDown:Beta' });
    expect((lastDown as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.moveWidgetDown:Alpha' }));
    expect(down).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.moveWidgetUp:Beta' }));
    expect(up).toHaveBeenCalledTimes(1);
    // Phones get the arrow buttons, wider screens the drag handle.
    expect(firstUp.closest('.md\\:hidden')).not.toBeNull();
    const handle = screen.getByRole('button', { name: 'dashboard.moveWidget:Alpha' });
    expect(handle.className).toContain('hidden');
    expect(handle.className).toContain('md:inline-flex');
  });

  it('reorders by keyboard: Space picks up, an arrow moves, Space drops', async () => {
    // jsdom has no layout: stack the widgets 100 px apart, in document order.
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const widget = this.closest('[data-widget]');
        const all = Array.from(document.querySelectorAll('[data-widget]'));
        const top = widget == null ? 0 : all.indexOf(widget) * 100;
        return {
          x: 0,
          y: top,
          top,
          left: 0,
          width: 300,
          height: 90,
          right: 300,
          bottom: top + 90,
          toJSON: () => ({}),
        };
      });
    const onMove = vi.fn();
    render(
      <SortableZone ids={['a', 'b']} names={{ a: 'Alpha', b: 'Beta' }} editing onMove={onMove}>
        {['a', 'b'].map((id) => (
          <SortableWidget key={id} id={id} name={id} editing onHide={vi.fn()}>
            <p>{id}</p>
          </SortableWidget>
        ))}
      </SortableZone>,
    );
    const handle = screen.getByRole('button', { name: 'dashboard.moveWidget:a' });
    handle.focus();
    await act(async () => {
      fireEvent.keyDown(handle, { code: 'Space', key: ' ' });
      // The sensor listens for the next keys from the following task on.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? handle, { code: 'ArrowDown', key: 'ArrowDown' });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? handle, { code: 'Space', key: ' ' });
      await Promise.resolve();
    });
    expect(onMove).toHaveBeenCalledWith('a', 'b');
    rect.mockRestore();
  });
});

describe('dragAnnouncements', () => {
  const heard = () => {
    const say = dragAnnouncements(
      ((key: string, values: { name: string; over?: string }) =>
        `${key} ${values.name}${values.over != null ? ` ${values.over}` : ''}`) as never,
      String,
      { current: false },
    );
    const item = (id: string) => ({ active: { id: 'a' }, over: { id } }) as never;
    return { say, item };
  };

  it('keeps "Picked up" until the widget is over another one', () => {
    const { say, item } = heard();
    expect(say.onDragStart(item('a'))).toBe('dashboard.dnd.pickedUp a');
    // dnd-kit reports the widget over itself at once; a text here would replace the first one.
    expect(say.onDragOver(item('a'))).toBeUndefined();
    expect(say.onDragOver(item('b'))).toBe('dashboard.dnd.movedOver a b');
    expect(say.onDragOver(item('a'))).toBe('dashboard.dnd.movedOver a a');
    expect(say.onDragStart(item('a'))).toBe('dashboard.dnd.pickedUp a');
    expect(say.onDragOver(item('a'))).toBeUndefined();
  });
});
