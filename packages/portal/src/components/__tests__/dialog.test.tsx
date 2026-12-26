// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { ConfirmDialog } from '../ui/confirm-dialog';

afterEach(() => {
  cleanup();
});

function Opener({ variant }: { variant?: 'center' | 'sheet' }): React.JSX.Element {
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
      <Dialog open={open} onOpenChange={setOpen} {...(variant != null ? { variant } : {})}>
        <DialogContent>
          <DialogHeader closable={variant === 'sheet'}>
            <DialogTitle>Notifications</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <input aria-label="Field" autoFocus />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}

describe('portal Dialog', () => {
  it('is a modal dialog named by its title and described by its description', async () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Edit Avatar</DialogTitle>
          <DialogDescription>Pick a color.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Edit Avatar' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    await waitFor(() => {
      expect(dialog.getAttribute('aria-describedby')).not.toBeNull();
    });
    const describedBy = dialog.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe('Pick a color.');
  });

  it('closes on Escape and returns focus to the opener', () => {
    render(<Opener />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('moves focus into the dialog, keeps Tab inside it and returns focus on close', async () => {
    function TwoButtons(): React.JSX.Element {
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
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Confirm</DialogTitle>
              <input aria-label="First" />
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                }}
              >
                Last
              </button>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<TwoButtons />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    const first = screen.getByLabelText('First');
    const last = screen.getByRole('button', { name: 'Last' });
    await waitFor(() => {
      expect(document.activeElement).toBe(first);
    });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    // Also after a click beside a control left the page itself focused.
    last.blur();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.click(last);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('raises no keyboard: on a touch screen the dialog itself takes the focus', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Edit</DialogTitle>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    vi.unstubAllGlobals();
  });

  it('focuses the dialog itself when it holds no control, and names it only by a title', async () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <p>Nothing to press.</p>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog');
    await waitFor(() => {
      expect(document.activeElement).toBe(dialog);
    });
    expect(dialog.hasAttribute('aria-labelledby')).toBe(false);
  });

  it('closes on a backdrop click, and neither closes it while not dismissible', () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>T</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    fireEvent.click(screen.getByTestId('dialog-backdrop'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();
    rerender(
      <Dialog open onOpenChange={onOpenChange} dismissible={false}>
        <DialogContent>
          <DialogTitle>T</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    fireEvent.click(screen.getByTestId('dialog-backdrop'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('closes only the topmost of two open dialogs on Escape', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const tree = (innerOpen: boolean): React.JSX.Element => (
      <Dialog open onOpenChange={outer}>
        <DialogContent>
          <DialogTitle>Outer</DialogTitle>
          <Dialog open={innerOpen} onOpenChange={inner}>
            <DialogContent>
              <DialogTitle>Inner</DialogTitle>
            </DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>
    );
    const { rerender } = render(tree(false));
    rerender(tree(true));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(inner).toHaveBeenCalledWith(false);
    expect(outer).not.toHaveBeenCalled();
  });

  it('draws the sheet on the bottom edge with a close button in its header', () => {
    render(<Opener variant="sheet" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = screen.getByRole('dialog', { name: 'Notifications' });
    expect(dialog.className).toContain('bottom-0');
    expect(screen.getByTestId('dialog-backdrop').className).toContain('bg-black/50');
    fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the blurred backdrop and the card surface for a centered dialog', () => {
    render(<Opener />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByTestId('dialog-backdrop').className).toContain('backdrop-blur-xs');
    expect(screen.getByRole('dialog').className).toContain('bg-card');
    expect(screen.queryByRole('button', { name: 'common.close' })).toBeNull();
  });
});

describe('portal ConfirmDialog on Dialog', () => {
  it('closes on Escape, but not while its action runs', () => {
    const onOpenChange = vi.fn();
    const props = {
      open: true,
      onOpenChange,
      title: 'Remove card?',
      description: 'It cannot be used again.',
      confirmLabel: 'Remove',
      onConfirm: () => undefined,
    };
    const { rerender } = render(<ConfirmDialog {...props} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();
    rerender(<ConfirmDialog {...props} isPending />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('cancels through the shared CancelButton and its label override', () => {
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Cancel reservation?"
        description="d"
        confirmLabel="Cancel Reservation"
        cancelLabel="Keep"
        onConfirm={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
