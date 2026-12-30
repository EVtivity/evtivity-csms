// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { useEscapeLayer } from './escape-layer';
import { FieldLock } from './field-lock';

type DialogVariant = 'center' | 'sheet';

interface DialogContextValue {
  onClose: () => void;
  variant: DialogVariant;
  /** False for a non-modal sheet. */
  modal?: boolean;
  /** Id of the DialogTitle, which names the dialog (aria-labelledby). */
  titleId?: string;
  /** Id of the DialogDescription, set while one is rendered (aria-describedby). */
  descriptionId?: string;
  registerDescription?: () => () => void;
  /** Whether no other dialog or panel is open above this one. */
  isTopmost: () => boolean;
}

const DialogContext = React.createContext<DialogContextValue>({
  onClose: () => {},
  variant: 'center',
  isTopmost: () => true,
});

/** What a person fills in; a search field of a picker counts too. */
const FIELDS = '[role="dialog"] :is(input, textarea, select)';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
  /**
   * `center` (default): a card in the middle of the page. `sheet`: a panel on
   * the bottom edge, full width (the layout designer's phone menus).
   */
  variant?: DialogVariant;
  /**
   * A `sheet` only: false leaves the page usable around it (no backdrop, a
   * press outside does not close it), for a picker whose result shows above
   * it. Default true.
   */
  modal?: boolean;
  /**
   * False while the dialog must not be dismissed (an action is running): Escape
   * and a click on the backdrop then leave it open. Default true. A click on the backdrop
   * never closes a centered dialog with fields.
   */
  dismissible?: boolean;
}

// Escape dismisses the topmost dialog (`useEscapeLayer`), and focus returns to
// the element that had it when the dialog opened. Mounted only while the
// dialog is open.
function useDialogDismiss(onDismiss: () => void, dismissible: boolean): () => boolean {
  // Read during the first render, before an autoFocus child takes focus.
  const [returnFocusTo] = React.useState<Element | null>(() =>
    typeof document === 'undefined' ? null : document.activeElement,
  );
  // The topmost dialog consumes Escape even while busy, so the dialog below it
  // does not close instead.
  const isTopmost = useEscapeLayer(() => {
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
  return isTopmost;
}

function Dialog({
  open,
  onOpenChange,
  children,
  variant = 'center',
  modal = true,
  dismissible = true,
}: DialogProps): React.JSX.Element | null {
  if (!open) return null;
  return (
    <OpenDialog
      onOpenChange={onOpenChange}
      variant={variant}
      modal={variant === 'center' || modal}
      dismissible={dismissible}
    >
      {children}
    </OpenDialog>
  );
}

function OpenDialog({
  onOpenChange,
  children,
  variant,
  modal,
  dismissible,
}: Omit<DialogProps, 'open'> & {
  variant: DialogVariant;
  modal: boolean;
  dismissible: boolean;
}): React.JSX.Element {
  const titleId = React.useId();
  const descriptionId = React.useId();
  const [descriptionCount, setDescriptionCount] = React.useState(0);
  const registerDescription = React.useCallback(() => {
    setDescriptionCount((n) => n + 1);
    return () => {
      setDescriptionCount((n) => n - 1);
    };
  }, []);
  const pressedBeside = React.useRef(false);
  const isTopmost = useDialogDismiss(() => {
    onOpenChange(false);
  }, dismissible);

  return (
    <DialogContext.Provider
      value={{
        onClose: () => {
          onOpenChange(false);
        },
        variant,
        modal,
        titleId,
        ...(descriptionCount > 0 ? { descriptionId } : {}),
        registerDescription,
        isTopmost,
      }}
    >
      {/* The dialog renders where it is opened (a nowrap `text-xs` table cell, say): reset
          the text styles it would inherit from there. */}
      <div
        className={cn(
          'fixed inset-0 z-50 whitespace-normal text-start text-base font-normal',
          // A non-modal sheet lets presses through to the page around it; every other dialog
          // takes them, also one opened from a layer that lets them through itself.
          modal ? 'pointer-events-auto' : 'pointer-events-none',
        )}
      >
        {/* Black in every theme: a `foreground` tint is near white in dark mode. */}
        {modal && (
          <div
            data-testid="dialog-backdrop"
            className={cn('fixed inset-0', variant === 'sheet' ? 'bg-black/50' : 'bg-black/80')}
            onClick={() => {
              if (dismissible) onOpenChange(false);
            }}
          />
        )}
        {variant === 'sheet' ? (
          children
        ) : (
          // A dialog taller than the window scrolls as a whole, so its title and buttons
          // stay in reach.
          // It lies over the backdrop, so a click beside the dialog lands here.
          <div
            className="fixed inset-0 overflow-y-auto overscroll-contain"
            onPointerDown={(e) => {
              pressedBeside.current = (e.target as HTMLElement).closest('[role="dialog"]') == null;
            }}
            onClick={(e) => {
              // A text marked in the dialog and let go beside it is no click beside it, and a
              // stray click never throws away what was typed in a dialog with fields.
              const holdsFields = e.currentTarget.querySelector(FIELDS) != null;
              if (dismissible && pressedBeside.current && !holdsFields) onOpenChange(false);
              pressedBeside.current = false;
            }}
          >
            <div className="flex min-h-full items-center justify-center p-4">{children}</div>
          </div>
        )}
      </div>
    </DialogContext.Provider>
  );
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
}

/**
 * Where focus goes when a dialog opens: its first field, so typing goes there
 * at once. The dialog itself (the reading start for a screen reader) when it
 * has no field, when the first field opens a list or calendar on focus, and on
 * a touch screen, where a focused field raises the keyboard.
 */
function initialFocus(root: HTMLElement): HTMLElement {
  if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) {
    return root;
  }
  const field = focusables(root).find((el) => el.matches('input, select, textarea'));
  return field == null || field.matches('[role="combobox"], [aria-haspopup]') ? root : field;
}

/**
 * Moves focus into the dialog when it opens and keeps Tab and Shift+Tab
 * inside it, also after a click beside a control left the page itself focused.
 * A non-modal sheet leaves the page around it reachable.
 */
function useFocusTrap(
  ref: React.RefObject<HTMLDivElement | null>,
  modal: boolean,
  isTopmost: () => boolean,
): void {
  React.useEffect(() => {
    const root = ref.current;
    if (!modal || root == null || root.contains(document.activeElement)) return;
    const target = initialFocus(root);
    target.focus();
    // A hidden field (the file picker behind an upload button) takes no focus.
    if (document.activeElement !== target) root.focus();
  }, [ref, modal]);

  React.useEffect(() => {
    if (!modal) return;
    function onKeyDown(e: KeyboardEvent): void {
      const root = ref.current;
      if (e.key !== 'Tab' || e.defaultPrevented || root == null || !isTopmost()) return;
      const active = document.activeElement;
      // A list or calendar the dialog opened renders outside it and moves focus itself.
      if (active !== document.body && !root.contains(active)) return;
      const items = focusables(root);
      const target = e.shiftKey ? items[items.length - 1] : items[0];
      const edge = e.shiftKey ? items[0] : items[items.length - 1];
      if (target == null) {
        e.preventDefault();
        return;
      }
      if (active === document.body || active === edge || (e.shiftKey && active === root)) {
        e.preventDefault();
        target.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [ref, modal, isTopmost]);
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
  const { onClose, titleId, descriptionId, variant, modal, isTopmost } =
    React.useContext(DialogContext);
  const ref = React.useRef<HTMLDivElement>(null);
  useFocusTrap(ref, modal !== false, isTopmost);
  const sheet = variant === 'sheet';

  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal={modal !== false}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className={cn(
        'focus:outline-hidden',
        sheet
          ? // The sheet: full width on the bottom edge, clear of the phone's home bar and
            // its rounded corners; its `DialogBody` scrolls.
            'pointer-events-auto fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col gap-3 break-words rounded-t-xl border-t bg-background px-[max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))] pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-lg'
          : // One shrinkable column: a long id or word wraps instead of widening the dialog.
            'relative z-50 grid w-full max-w-lg grid-cols-1 gap-4 break-words rounded-lg border bg-background p-6 shadow-lg',
        !sheet && scrollable && 'flex max-h-[90dvh] flex-col',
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
        className={cn(
          'absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-hidden focus:ring-2 focus:ring-ring focus:ring-offset-2',
          // A finger needs a 44 px target; the X stays where it was drawn.
          'pointer-coarse:-m-3.5 pointer-coarse:p-3.5',
        )}
      >
        <X className="h-4 w-4" />
        <span className="sr-only">{t('common.close')}</span>
      </button>
      {/* A dialog has its own rights: the lock of the form that opens it ends here. */}
      <FieldLock locked={false}>{children}</FieldLock>
    </div>
  );
}

function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  const { variant } = React.useContext(DialogContext);
  return (
    <div
      // Right padding keeps a long title clear of the close button.
      className={cn(
        'flex flex-col space-y-1.5 pr-6 text-center sm:text-left',
        variant === 'sheet' && 'pr-10 text-left',
        className,
      )}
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

/** The part of a `scrollable` dialog or a sheet that scrolls, between its header and footer. */
function DialogBody({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  const { variant } = React.useContext(DialogContext);
  return (
    <div
      data-dialog-body=""
      // The negative margins give focus rings room inside the scroll box.
      className={cn(
        '-my-1 min-h-0 flex-1 overflow-y-auto py-1',
        variant === 'sheet' ? '-mx-4 px-4' : '-mx-6 px-6',
        className,
      )}
      {...props}
    />
  );
}

/** Brings the first field with an error into view: it may sit outside the scrolled part. */
function showFirstInvalid(form: HTMLFormElement): void {
  const field = form.querySelector('[aria-invalid="true"]');
  if (typeof field?.scrollIntoView === 'function') field.scrollIntoView({ block: 'center' });
}

/**
 * A form that fills a `scrollable` dialog: a `DialogBody`, then its `DialogFooter`. After a
 * submit the form refuses itself, its first field with an error scrolls into view.
 */
function DialogForm({
  className,
  onSubmit,
  ...props
}: React.FormHTMLAttributes<HTMLFormElement>): React.JSX.Element {
  return (
    <form
      noValidate
      className={cn('flex min-h-0 flex-1 flex-col gap-6', className)}
      onSubmit={(e) => {
        const form = e.currentTarget;
        onSubmit?.(e);
        // The errors show with the render this submit causes.
        requestAnimationFrame(() => {
          showFirstInvalid(form);
        });
      }}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      // A list of options keeps clear of it (`popover-listbox.tsx`).
      data-dialog-footer=""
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
