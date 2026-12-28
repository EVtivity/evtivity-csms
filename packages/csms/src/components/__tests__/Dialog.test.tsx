// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Alert, AlertDescription } from '../ui/alert';
import { ConfirmDialog } from '../ui/confirm-dialog';

afterEach(() => {
  cleanup();
});

describe('DialogFooter', () => {
  it('spaces its buttons with a gap, stacked on phones and in a row from sm', () => {
    render(
      <DialogFooter data-testid="footer">
        <button type="button">Cancel</button>
        <button type="button">Confirm</button>
      </DialogFooter>,
    );
    const footer = screen.getByTestId('footer');
    expect(footer.className).toContain('gap-2');
    expect(footer.className).not.toMatch(/space-x-/);
  });
});

describe('Dialog', () => {
  it('is a modal dialog named by its title and described by its description', async () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Disable codes</DialogTitle>
          <DialogDescription>Stations stop showing them.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Disable codes' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    await waitFor(() => {
      expect(dialog.getAttribute('aria-describedby')).not.toBeNull();
    });
    const describedBy = dialog.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe('Stations stop showing them.');
  });

  it('has no aria-describedby without a description', () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Only a title</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Only a title' });
    expect(dialog.hasAttribute('aria-describedby')).toBe(false);
  });

  it('gives two open dialogs different title ids', () => {
    render(
      <>
        <Dialog open onOpenChange={() => {}}>
          <DialogContent>
            <DialogTitle>First</DialogTitle>
          </DialogContent>
        </Dialog>
        <Dialog open onOpenChange={() => {}}>
          <DialogContent>
            <DialogTitle>Second</DialogTitle>
          </DialogContent>
        </Dialog>
      </>,
    );
    expect(screen.getByRole('dialog', { name: 'First' })).toBeDefined();
    expect(screen.getByRole('dialog', { name: 'Second' })).toBeDefined();
  });

  it('dims the page with a dark backdrop in every theme, not a foreground tint', () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Backdrop</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const backdrop = screen.getByTestId('dialog-backdrop');
    expect(backdrop.className).toContain('bg-black/80');
    // `foreground` is near white in dark mode (Default, Soft and High Contrast).
    expect(backdrop.className).not.toMatch(/bg-(foreground|background|white)/);
  });

  it('closes on a click beside it, not on a text marked inside and let go outside', () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Beside</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog');
    // What lies under a pointer beside the dialog: the layer that scrolls it.
    const beside = dialog.parentElement as HTMLElement;
    fireEvent.pointerDown(screen.getByText('Beside'));
    fireEvent.click(beside);
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.pointerDown(beside);
    fireEvent.click(beside);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('keeps a dialog with fields open on a click beside it', () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Rate</DialogTitle>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>,
    );
    const beside = screen.getByRole('dialog').parentElement as HTMLElement;
    fireEvent.pointerDown(beside);
    fireEvent.click(beside);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('takes presses beside a sheet opened from a layer that lets them through', () => {
    const at = (modal: boolean) => {
      cleanup();
      render(
        <div className="pointer-events-none">
          <Dialog open onOpenChange={() => {}} variant="sheet" modal={modal}>
            <DialogContent>
              <DialogTitle>Tools</DialogTitle>
            </DialogContent>
          </Dialog>
        </div>,
      );
      return screen.getByRole('dialog').parentElement?.className;
    };
    expect(at(true)).toContain('pointer-events-auto');
    expect(at(false)).toContain('pointer-events-none');
  });

  it('renders nothing while closed', () => {
    render(
      <Dialog open={false} onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Hidden</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ConfirmDialog is named by its title and described by its description', async () => {
    render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="Send invite?"
        description="The link expires in 7 days."
        confirmLabel="Send"
        onConfirm={() => undefined}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Send invite?' });
    await waitFor(() => {
      expect(dialog.getAttribute('aria-describedby')).not.toBeNull();
    });
    expect(
      document.getElementById(dialog.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('The link expires in 7 days.');
  });

  describe('Escape', () => {
    function Harness({
      busy = false,
      onClose,
    }: {
      busy?: boolean;
      onClose?: () => void;
    }): React.JSX.Element {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setOpen(true);
            }}
          >
            Open
          </button>
          <Dialog
            open={open}
            dismissible={!busy}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) onClose?.();
            }}
          >
            <DialogContent>
              <DialogTitle>Edit</DialogTitle>
              <input aria-label="Name" autoFocus />
            </DialogContent>
          </Dialog>
        </>
      );
    }

    it('closes the dialog and returns focus to the trigger', () => {
      const onClose = vi.fn();
      render(<Harness onClose={onClose} />);
      const trigger = screen.getByRole('button', { name: 'Open' });
      trigger.focus();
      fireEvent.click(trigger);
      expect(screen.getByRole('dialog', { name: 'Edit' })).toBeDefined();
      expect(document.activeElement).toBe(screen.getByLabelText('Name'));

      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(trigger);
    });

    it('ignores other keys', () => {
      render(<Harness />);
      fireEvent.click(screen.getByRole('button', { name: 'Open' }));
      fireEvent.keyDown(document.body, { key: 'Enter' });
      expect(screen.getByRole('dialog', { name: 'Edit' })).toBeDefined();
    });

    it('stays open while not dismissible', () => {
      const onClose = vi.fn();
      render(<Harness busy onClose={onClose} />);
      fireEvent.click(screen.getByRole('button', { name: 'Open' }));
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.getByRole('dialog', { name: 'Edit' })).toBeDefined();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('closes only the topmost of two open dialogs', () => {
      const outer = vi.fn();
      const inner = vi.fn();
      render(
        <>
          <Dialog open onOpenChange={outer}>
            <DialogContent>
              <DialogTitle>Outer</DialogTitle>
            </DialogContent>
          </Dialog>
          <Dialog open onOpenChange={inner}>
            <DialogContent>
              <DialogTitle>Inner</DialogTitle>
            </DialogContent>
          </Dialog>
        </>,
      );
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(inner).toHaveBeenCalledWith(false);
      expect(outer).not.toHaveBeenCalled();
    });

    it('leaves Escape to a control that handled it', () => {
      const onOpenChange = vi.fn();
      render(
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>With combobox</DialogTitle>
            <input
              aria-label="Search"
              onKeyDown={(e) => {
                if (e.key === 'Escape') e.preventDefault();
              }}
            />
          </DialogContent>
        </Dialog>,
      );
      fireEvent.keyDown(screen.getByLabelText('Search'), { key: 'Escape' });
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it('ConfirmDialog closes on Escape but not while pending', () => {
      const onOpenChange = vi.fn();
      const props = {
        open: true,
        onOpenChange,
        title: 'Delete?',
        description: 'This cannot be undone.',
        confirmLabel: 'Delete',
        onConfirm: () => undefined,
      };
      const { rerender } = render(<ConfirmDialog {...props} isPending />);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onOpenChange).not.toHaveBeenCalled();

      rerender(<ConfirmDialog {...props} isPending={false} />);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  describe('ConfirmDialog as a form', () => {
    function renderForm(isPending = false) {
      const onConfirm = vi.fn(() => false);
      const onOpenChange = vi.fn();
      render(
        <ConfirmDialog
          open
          onOpenChange={onOpenChange}
          title="Rename"
          description="Pick a name."
          confirmLabel="Save"
          onConfirm={onConfirm}
          isPending={isPending}
          asForm
        >
          <label htmlFor="name">Name</label>
          <input id="name" />
        </ConfirmDialog>,
      );
      return { onConfirm, onOpenChange };
    }

    it('confirms on Enter in a field: the confirm button submits the form', () => {
      const { onConfirm, onOpenChange } = renderForm();
      const save = screen.getByRole('button', { name: 'Save' });
      expect(save.getAttribute('type')).toBe('submit');
      expect(screen.getByRole('button', { name: /common\.cancel/ }).getAttribute('type')).toBe(
        'button',
      );
      const form = screen.getByLabelText('Name').closest('form');
      expect(form).not.toBeNull();
      if (form != null) fireEvent.submit(form);
      expect(onConfirm).toHaveBeenCalledTimes(1);
      // onConfirm answered false: the dialog stays open.
      expect(onOpenChange).not.toHaveBeenCalled();
      fireEvent.click(save);
      expect(onConfirm).toHaveBeenCalledTimes(2);
    });

    it('sends nothing while the action runs', () => {
      const { onConfirm } = renderForm(true);
      const form = screen.getByLabelText('Name').closest('form');
      if (form != null) fireEvent.submit(form);
      expect(onConfirm).not.toHaveBeenCalled();
    });
  });
});

describe('Dialog on phones', () => {
  it('keeps its content to one shrinkable column so long ids wrap', () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogHeader data-testid="header">
            <DialogTitle>EM4-MASTER-01-VERY-LONG-STATION-IDENTIFIER</DialogTitle>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('grid-cols-1');
    expect(dialog.className).toContain('break-words');
    // The title stays clear of the absolute close button.
    expect(screen.getByTestId('header').className).toContain('pr-6');
  });

  it('resets the text styles it would inherit from a nowrap table cell it is opened from', () => {
    render(
      <table>
        <tbody>
          <tr>
            <td className="whitespace-nowrap text-xs">
              <Dialog open onOpenChange={() => {}}>
                <DialogContent>
                  <DialogTitle>Check</DialogTitle>
                </DialogContent>
              </Dialog>
            </td>
          </tr>
        </tbody>
      </table>,
    );
    const root = screen.getByTestId('dialog-backdrop').parentElement;
    expect(root?.className).toContain('whitespace-normal');
    expect(root?.className).toContain('text-base');
    expect(root?.className).toContain('font-normal');
    expect(root?.className).toContain('text-start');
  });

  it('ConfirmDialog scrolls its message and children between a fixed title and footer', () => {
    render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="Remove station"
        description="Remove it from the circuit."
        confirmLabel="Remove"
        onConfirm={() => {}}
      >
        <p>Long error</p>
      </ConfirmDialog>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('max-h-[90dvh]');
    const body = dialog.querySelector('[data-dialog-body]');
    expect(body?.contains(screen.getByText('Long error'))).toBe(true);
    expect(body?.contains(screen.getByText('Remove it from the circuit.'))).toBe(true);
    expect(body?.contains(dialog.querySelector('h2'))).toBe(false);
    expect(body?.contains(screen.getByRole('button', { name: 'Remove' }))).toBe(false);
  });

  it('ConfirmDialog asForm keeps the scrolling body and the footer in its form', () => {
    render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="Rename"
        description="New name."
        confirmLabel="Save"
        onConfirm={() => {}}
        asForm
      >
        <input aria-label="Name" />
      </ConfirmDialog>,
    );
    const form = screen.getByRole('dialog').querySelector('form');
    expect(form?.querySelector('[data-dialog-body]')?.contains(screen.getByLabelText('Name'))).toBe(
      true,
    );
    expect(form?.contains(screen.getByRole('button', { name: 'Save' }))).toBe(true);
  });
});

describe('Alert', () => {
  it('lets its text column shrink so a long message wraps inside the alert', () => {
    render(
      <Alert data-testid="alert">
        <svg />
        <AlertDescription>no-spaces-in-this-very-long-error-message</AlertDescription>
      </Alert>,
    );
    const alert = screen.getByTestId('alert');
    expect(alert.className).toContain('[&>div]:min-w-0');
    expect(alert.className).toContain('break-words');
  });
});

describe('Dialog focus', () => {
  function Page({
    children,
    modal,
  }: {
    children: React.ReactNode;
    modal?: boolean;
  }): React.JSX.Element {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setOpen(true);
          }}
        >
          Open
        </button>
        <button type="button">Behind</button>
        <Dialog
          open={open}
          onOpenChange={setOpen}
          {...(modal === false ? { variant: 'sheet' as const, modal } : {})}
        >
          <DialogContent>
            <DialogTitle>Erase</DialogTitle>
            {children}
          </DialogContent>
        </Dialog>
      </>
    );
  }
  function open(): HTMLElement {
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    return screen.getByRole('dialog');
  }
  /** Presses Tab; returns true when the browser moves focus itself. */
  const tab = (shiftKey = false): boolean =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab', shiftKey });

  it('puts focus into the first field, so typing goes into the dialog', () => {
    render(
      <Page>
        <input aria-label="Driver ID" />
        <button type="button">Erase now</button>
      </Page>,
    );
    open();
    expect(document.activeElement).toBe(screen.getByLabelText('Driver ID'));
  });

  it('focuses the dialog itself without a field, for a field that opens a list and on touch', () => {
    render(<Page>{null}</Page>);
    expect(open()).toBe(document.activeElement);
    cleanup();
    render(
      <Page>
        <input role="combobox" aria-expanded="false" aria-controls="x" aria-label="Station" />
      </Page>,
    );
    expect(open()).toBe(document.activeElement);
    cleanup();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    render(
      <Page>
        <input aria-label="Driver ID" />
      </Page>,
    );
    expect(open()).toBe(document.activeElement);
    vi.unstubAllGlobals();
  });

  it('keeps Tab and Shift+Tab inside, also after a click left the page focused', () => {
    render(
      <Page>
        <input aria-label="Driver ID" />
        <button type="button">Erase now</button>
      </Page>,
    );
    const dialog = open();
    const close = screen.getByRole('button', { name: 'common.close' });
    const last = screen.getByRole('button', { name: 'Erase now' });
    last.focus();
    expect(tab()).toBe(false);
    expect(document.activeElement).toBe(close);
    expect(tab(true)).toBe(false);
    expect(document.activeElement).toBe(last);
    // Between two controls the browser moves focus.
    screen.getByLabelText('Driver ID').focus();
    expect(tab()).toBe(true);
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    expect(tab()).toBe(false);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('leaves the page around a non-modal sheet reachable', () => {
    render(
      <Page modal={false}>
        <input aria-label="Driver ID" />
      </Page>,
    );
    open();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open' }));
    expect(tab()).toBe(true);
  });

  it('returns focus to the opener on close', () => {
    render(
      <Page>
        <input aria-label="Driver ID" />
      </Page>,
    );
    open();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open' }));
  });
});

describe('a dialog taller than the window', () => {
  // Update Firmware on a 700 px window: Send lay below the edge and nothing scrolled.
  it('scrolls as a whole, from its top', () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Tall</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const center = screen.getByRole('dialog').parentElement;
    // min-h-full, not a fixed height: a centered box would grow past the top, out of reach.
    expect(center?.className).toContain('min-h-full');
    expect(center?.parentElement?.className).toContain('overflow-y-auto');
    expect(center?.parentElement?.className).toContain('inset-0');
  });
});
