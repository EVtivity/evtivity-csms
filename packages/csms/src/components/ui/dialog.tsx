// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { useEscapeLayer } from './escape-layer';

interface DialogContextValue {
  onClose: () => void;
  /** Id of the DialogTitle, which names the dialog (aria-labelledby). */
  titleId?: string;
  /** Id of the DialogDescription, set while one is rendered (aria-describedby). */
  descriptionId?: string;
  registerDescription?: () => () => void;
}

const DialogContext = React.createContext<DialogContextValue>({ onClose: () => {} });

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
  /**
   * False while the dialog must not be dismissed (an action is running): Escape
   * and a click on the backdrop then leave it open. Default true.
   */
  dismissible?: boolean;
}

// Escape dismisses the topmost dialog (`useEscapeLayer`), and focus returns to
// the element that had it when the dialog opened. Mounted only while the
// dialog is open.
function useDialogDismiss(onDismiss: () => void, dismissible: boolean): void {
  // Read during the first render, before an autoFocus child takes focus.
  const [returnFocusTo] = React.useState<Element | null>(() =>
    typeof document === 'undefined' ? null : document.activeElement,
  );
  // The topmost dialog consumes Escape even while busy, so the dialog below it
  // does not close instead.
  useEscapeLayer(() => {
    if (dismissible) onDismiss();
  });

  React.useEffect(
    () => () => {
      if (returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected) {
        returnFocusTo.focus();
      }
    },
    [returnFocusTo],
  );
}

function Dialog({
  open,
  onOpenChange,
  children,
  dismissible = true,
}: DialogProps): React.JSX.Element | null {
  if (!open) return null;
  return (
    <OpenDialog onOpenChange={onOpenChange} dismissible={dismissible}>
      {children}
    </OpenDialog>
  );
}

function OpenDialog({
  onOpenChange,
  children,
  dismissible,
}: Omit<DialogProps, 'open'> & { dismissible: boolean }): React.JSX.Element {
  const titleId = React.useId();
  const descriptionId = React.useId();
  const [descriptionCount, setDescriptionCount] = React.useState(0);
  const registerDescription = React.useCallback(() => {
    setDescriptionCount((n) => n + 1);
    return () => {
      setDescriptionCount((n) => n - 1);
    };
  }, []);
  useDialogDismiss(() => {
    onOpenChange(false);
  }, dismissible);

  return (
    <DialogContext.Provider
      value={{
        onClose: () => {
          onOpenChange(false);
        },
        titleId,
        ...(descriptionCount > 0 ? { descriptionId } : {}),
        registerDescription,
      }}
    >
      {/* The dialog renders where it is opened (a nowrap `text-xs` table cell, say): reset
          the text styles it would inherit from there. */}
      <div className="fixed inset-0 z-50 whitespace-normal text-start text-base font-normal">
        {/* Black in every theme: a `foreground` tint is near white in dark mode. */}
        <div
          data-testid="dialog-backdrop"
          className="fixed inset-0 bg-black/80"
          onClick={() => {
            if (dismissible) onOpenChange(false);
          }}
        />
        <div className="fixed inset-0 flex items-center justify-center p-4">{children}</div>
      </div>
    </DialogContext.Provider>
  );
}

interface DialogContentProps extends React.HTMLAttributes<HTMLDivElement> {
  /**
   * A tall dialog: at most 90 percent of the viewport high, its header and
   * footer stay in view and only the `DialogBody` between them scrolls. Put
   * the fields in a `DialogBody` (inside a `DialogForm` when the footer is
   * part of a form).
   */
  scrollable?: boolean;
}

function DialogContent({
  className,
  children,
  scrollable = false,
  ...props
}: DialogContentProps): React.JSX.Element {
  const { t } = useTranslation();
  const { onClose, titleId, descriptionId } = React.useContext(DialogContext);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className={cn(
        // One shrinkable column: a long id or word wraps instead of widening the dialog.
        'relative z-50 grid w-full max-w-lg grid-cols-1 gap-4 break-words rounded-lg border bg-background p-6 shadow-lg',
        scrollable && 'flex max-h-[90dvh] flex-col',
        className,
      )}
      onClick={(e) => {
        e.stopPropagation();
      }}
      {...props}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-hidden focus:ring-2 focus:ring-ring focus:ring-offset-2"
      >
        <X className="h-4 w-4" />
        <span className="sr-only">{t('common.close')}</span>
      </button>
      {children}
    </div>
  );
}

function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      // Right padding keeps a long title clear of the close button.
      className={cn('flex flex-col space-y-1.5 pr-6 text-center sm:text-left', className)}
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>): React.JSX.Element {
  const { titleId } = React.useContext(DialogContext);
  return (
    <h2
      className={cn('text-lg font-semibold leading-tight tracking-tight', className)}
      {...props}
      id={titleId}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>): React.JSX.Element {
  const { descriptionId, registerDescription } = React.useContext(DialogContext);
  React.useEffect(() => registerDescription?.(), [registerDescription]);
  return (
    <p className={cn('text-sm text-muted-foreground', className)} {...props} id={descriptionId} />
  );
}

/** The part of a `scrollable` dialog that scrolls, between its header and footer. */
function DialogBody({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      data-dialog-body=""
      // The negative margins give focus rings room inside the scroll box.
      className={cn('-mx-6 -my-1 min-h-0 flex-1 overflow-y-auto px-6 py-1', className)}
      {...props}
    />
  );
}

/** A form that fills a `scrollable` dialog: a `DialogBody`, then its `DialogFooter`. */
function DialogForm({
  className,
  ...props
}: React.FormHTMLAttributes<HTMLFormElement>): React.JSX.Element {
  return <form className={cn('flex min-h-0 flex-1 flex-col gap-6', className)} {...props} />;
}

function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      className={cn(
        // gap, not space-x: stacked buttons on a phone need the space too.
        'flex flex-col-reverse gap-2 sm:flex-row sm:justify-end [&>button]:w-full sm:[&>button]:w-auto',
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogForm,
  DialogHeader,
  DialogTitle,
  DialogFooter,
};
