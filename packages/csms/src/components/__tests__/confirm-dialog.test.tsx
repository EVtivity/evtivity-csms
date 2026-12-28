// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ConfirmDialog } from '@/components/ui/confirm-dialog';

afterEach(cleanup);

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
