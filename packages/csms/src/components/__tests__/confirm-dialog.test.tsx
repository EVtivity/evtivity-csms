// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { cloneElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ConfirmDialog } from '@/components/ui/confirm-dialog';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('does not confirm while it has a reason not to, by the button or by Enter', () => {
  const onConfirm = vi.fn();
  const dialog = (reason: string | null) => (
    <ConfirmDialog
      open
      onOpenChange={() => undefined}
      title="Replace?"
      description="Replaces it"
      confirmLabel="Replace"
      confirmDisabledReason={reason}
      onConfirm={onConfirm}
      asForm
    >
      <input aria-label="field" />
    </ConfirmDialog>
  );
  const { rerender } = render(dialog('Not known yet'));
  const button = (): HTMLButtonElement => screen.getByRole('button', { name: 'Replace' });
  const form = (): HTMLFormElement =>
    screen.getByLabelText('field').closest('form') as HTMLFormElement;
  expect(button().disabled).toBe(true);
  fireEvent.submit(form());
  expect(onConfirm).not.toHaveBeenCalled();
  rerender(dialog(null));
  expect(button().disabled).toBe(false);
  fireEvent.submit(form());
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

describe('confirmed without a connection', () => {
  const open = (result: boolean, isPending = false) => (
    <ConfirmDialog
      open
      onOpenChange={() => undefined}
      title="Void Payment"
      description="Releases the hold"
      confirmLabel="Void"
      isPending={isPending}
      onConfirm={() => result}
    />
  );
  const note = () => screen.queryByTestId('confirm-not-sent');
  const press = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
  };

  it('says in the window that nothing was sent, until it goes out', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { rerender } = render(open(false));
    expect(note()).toBeNull();
    press();
    expect(note()?.textContent).toBe('common.notSent');
    // Still true when the connection is back: the person has to confirm again.
    online.mockReturnValue(true);
    rerender(open(false));
    expect(note()).not.toBeNull();
    press();
    expect(note()).toBeNull();
  });

  it('says nothing with a connection, or while the request runs', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { rerender } = render(open(false));
    press();
    expect(note()).toBeNull();
    online.mockReturnValue(false);
    press();
    rerender(open(false, true));
    expect(note()).toBeNull();
  });

  it('forgets it when the window closes', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { rerender } = render(open(false));
    press();
    rerender(cloneElement(open(false), { open: false }));
    rerender(open(false));
    expect(note()).toBeNull();
  });
});
