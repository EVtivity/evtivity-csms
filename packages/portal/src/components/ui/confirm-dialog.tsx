// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from './dialog';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { CancelButton } from '@/components/cancel-button';
import { FieldError } from './field-error';

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  /**
   * Override the cancel button label. Defaults to `t('common.cancel')`.
   * Useful when the dialog is itself confirming a "Cancel X" action and
   * the standard "Cancel" label would be ambiguous (e.g. cancel-reservation
   * dialog uses "Keep" so it's clear which way each button goes).
   */
  cancelLabel?: string;
  // Returning false (or a Promise resolving to false) prevents the dialog
  // from auto-closing -- useful when the caller wants to keep the dialog
  // open with `isPending` until an async side effect completes. Returning
  // anything else (including no return value) auto-closes the dialog.
  onConfirm: () => unknown;
  variant?: 'destructive' | 'default';
  isPending?: boolean;
  hideCancel?: boolean;
  /** The children and buttons sit in a form whose submit is the confirm button, so Enter confirms. */
  asForm?: boolean;
  children?: React.ReactNode;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  variant = 'default',
  isPending = false,
  hideCancel = false,
  asForm = false,
  children,
}: ConfirmDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  // Confirmed without a connection: the notice of the caller goes away, the window says it itself.
  const [notSent, setNotSent] = useState(false);
  if (!open && notSent) setNotSent(false);

  function settle(result: unknown): void {
    if (result !== false) onOpenChange(false);
    setNotSent(result === false && !navigator.onLine);
  }

  function confirm(): void {
    const result = onConfirm();
    // A synchronous confirm closes at once; an async one closes when it settles.
    if (!(result instanceof Promise)) {
      settle(result);
      return;
    }
    void result.then(settle);
  }

  const body = (
    <>
      {children}
      <DialogDescription>{description}</DialogDescription>
      {notSent && !isPending && (
        // A window that shows the failed request itself says it once.
        <div
          role="alert"
          data-testid="confirm-not-sent"
          className="group-has-[[data-slot=save-error]]/confirm:hidden"
        >
          <FieldError>{t('common.notSent')}</FieldError>
        </div>
      )}
      <DialogFooter>
        {!hideCancel && (
          <CancelButton
            disabled={isPending}
            onClick={() => {
              onOpenChange(false);
            }}
            {...(cancelLabel != null ? { label: cancelLabel } : {})}
          />
        )}
        <Button
          type={asForm ? 'submit' : 'button'}
          variant={variant}
          disabled={isPending}
          className="relative"
          onClick={(e) => {
            // The second click of a double click comes before `isPending` disables the button.
            if (e.detail > 1) e.preventDefault();
            else if (!asForm) confirm();
          }}
        >
          <ButtonPendingLabel pending={isPending}>{confirmLabel}</ButtonPendingLabel>
        </Button>
      </DialogFooter>
    </>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange} dismissible={!isPending}>
      <DialogContent className="group/confirm max-w-sm">
        <DialogTitle>{title}</DialogTitle>
        {asForm ? (
          <form
            noValidate
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!isPending) confirm();
            }}
          >
            {body}
          </form>
        ) : (
          body
        )}
      </DialogContent>
    </Dialog>
  );
}
