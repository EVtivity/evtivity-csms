// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cloneElement } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ConfirmDialog } from '../ui/confirm-dialog';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ConfirmDialog', () => {
  it('is a modal dialog named by its title and described by its description', () => {
    render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="Cancel reservation?"
        description="The fee is not refunded."
        confirmLabel="Cancel reservation"
        onConfirm={() => undefined}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Cancel reservation?' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const describedBy = dialog.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe('The fee is not refunded.');
  });

  it('renders nothing while closed', () => {
    render(
      <ConfirmDialog
        open={false}
        onOpenChange={() => {}}
        title="Hidden"
        description="Hidden"
        confirmLabel="OK"
        onConfirm={() => undefined}
      />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('confirms on Enter in a field when it is a form, and stays open when confirm answers false', () => {
    const onConfirm = vi.fn(() => false);
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open
        asForm
        onOpenChange={onOpenChange}
        title="Rename"
        description="Pick a name."
        confirmLabel="Save"
        onConfirm={onConfirm}
      >
        <input aria-label="Name" />
      </ConfirmDialog>,
    );
    const form = screen.getByLabelText('Name').closest('form');
    expect(form).not.toBeNull();
    if (form != null) fireEvent.submit(form);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('type')).toBe('submit');
  });

  it('closes at once after a synchronous confirm', () => {
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Regenerate"
        description="Old codes stop working."
        confirmLabel="Regenerate"
        onConfirm={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('confirmed without a connection', () => {
  const open = (result: unknown, isPending = false): React.JSX.Element => (
    <ConfirmDialog
      open
      onOpenChange={() => undefined}
      title="Remove vehicle?"
      description="It leaves your account."
      confirmLabel="Remove"
      isPending={isPending}
      onConfirm={() => result}
    />
  );
  const note = (): HTMLElement | null => screen.queryByTestId('confirm-not-sent');
  const press = async (): Promise<void> => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
      await Promise.resolve();
    });
  };
  const online = (value: boolean): void => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
  };

  it.each([
    ['at once', false],
    ['later', Promise.resolve(false)],
  ])('says in the window that nothing was sent, when it was refused %s', async (_when, result) => {
    online(false);
    render(open(result));
    expect(note()).toBeNull();
    await press();
    expect(note()?.textContent).toBe('common.notSent');
    // It goes when the next confirm has a connection, not before.
    online(true);
    expect(note()).not.toBeNull();
    await press();
    expect(note()).toBeNull();
  });

  it('says nothing with a connection, or while the request runs', async () => {
    online(true);
    const { rerender } = render(open(false));
    await press();
    expect(note()).toBeNull();
    online(false);
    await press();
    rerender(open(false, true));
    expect(note()).toBeNull();
  });

  it('forgets it when the window closes', async () => {
    online(false);
    const { rerender } = render(open(false));
    await press();
    expect(note()).not.toBeNull();
    rerender(cloneElement(open(false), { open: false }));
    rerender(open(false));
    expect(note()).toBeNull();
  });
});
