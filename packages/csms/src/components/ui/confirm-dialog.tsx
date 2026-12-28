// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogForm,
} from './dialog';
import { Button } from './button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  confirmIcon?: React.ReactNode;
  onConfirm: (() => boolean) | (() => void);
  variant?: 'destructive' | 'default';
  cancelLabel?: string;
  /** A second way to answer, between Cancel and the confirm button ("Open Their Version"). */
  alternative?: { label: string; onClick: () => void } | undefined;
  isPending?: boolean;
  /** Why it cannot be confirmed now: disables the confirm button, which tells the reason. */
  confirmDisabledReason?: string | null | undefined;
  /** Puts the children in a form whose submit is the confirm button, so Enter in a field confirms. */
  asForm?: boolean;
  children?: React.ReactNode;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  confirmIcon,
  onConfirm,
  variant = 'destructive',
  cancelLabel,
  alternative,
  isPending = false,
  confirmDisabledReason,
  asForm = false,
  children,
}: ConfirmDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const blocked = confirmDisabledReason != null;

  function confirm(): void {
    if (blocked || isPending) return;
    const result = onConfirm();
    if (result !== false) {
      onOpenChange(false);
    }
  }

  const confirmButton = (
    <Button
      type={asForm ? 'submit' : 'button'}
      variant={variant}
      disabled={isPending || blocked}
      className="relative gap-1.5 w-full md:w-auto"
      {...(asForm ? {} : { onClick: confirm })}
    >
      <ButtonPendingLabel pending={isPending}>
        <span className="inline-flex items-center gap-1.5">
          {confirmIcon}
          {confirmLabel}
        </span>
      </ButtonPendingLabel>
    </Button>
  );

  const body = (
    <>
      <DialogBody className="space-y-4">
        <DialogDescription>{description}</DialogDescription>
        {children}
      </DialogBody>
      <DialogFooter
        // Three long answers do not fit in one row: they wrap instead of leaving the dialog.
        className="flex-col-reverse md:flex-row md:flex-wrap"
      >
        <Button
          type="button"
          variant="outline"
          className="gap-1.5 w-full md:w-auto"
          onClick={() => {
            onOpenChange(false);
          }}
        >
          <X className="h-4 w-4" />
          {cancelLabel ?? t('common.cancel')}
        </Button>
        {alternative != null && (
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            className="w-full md:w-auto"
            onClick={() => {
              alternative.onClick();
              onOpenChange(false);
            }}
          >
            {alternative.label}
          </Button>
        )}
        <DisabledWithReason
          reason={confirmDisabledReason ?? ''}
          active={blocked}
          className="w-full md:w-auto"
        >
          {confirmButton}
        </DisabledWithReason>
      </DialogFooter>
    </>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange} dismissible={!isPending}>
      <DialogContent scrollable className="max-w-[95vw] md:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {asForm ? (
          <DialogForm
            noValidate
            className="gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              confirm();
            }}
          >
            {body}
          </DialogForm>
        ) : (
          body
        )}
      </DialogContent>
    </Dialog>
  );
}
