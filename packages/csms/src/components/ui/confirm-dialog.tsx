// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
import { ButtonSpinner } from '@/components/ui/button-spinner';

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
  isPending?: boolean;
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
  isPending = false,
  asForm = false,
  children,
}: ConfirmDialogProps): React.JSX.Element {
  const { t } = useTranslation();

  function confirm(): void {
    const result = onConfirm();
    if (result !== false) {
      onOpenChange(false);
    }
  }

  const body = (
    <>
      <DialogBody className="space-y-4">
        <DialogDescription>{description}</DialogDescription>
        {children}
      </DialogBody>
      <DialogFooter className="flex-col-reverse md:flex-row">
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
        <Button
          type={asForm ? 'submit' : 'button'}
          variant={variant}
          disabled={isPending}
          className="relative gap-1.5 w-full md:w-auto"
          {...(asForm ? {} : { onClick: confirm })}
        >
          {isPending && (
            <div className="absolute inset-0 flex items-center justify-center">
              <ButtonSpinner />
            </div>
          )}
          <span className={`inline-flex items-center gap-1.5 ${isPending ? 'invisible' : ''}`}>
            {confirmIcon}
            {confirmLabel}
          </span>
        </Button>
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
              if (!isPending) confirm();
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
