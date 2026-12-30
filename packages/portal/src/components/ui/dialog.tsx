// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { CloseIconButton } from '@/components/close-icon-button';
import { useEscapeLayer } from './escape-layer';

type DialogVariant = 'center' | 'sheet';

interface DialogContextValue {
  onClose: () => void;
  variant: DialogVariant;
  /** Id of the DialogTitle, set while one is rendered (aria-labelledby). */
  titleId?: string;
  registerTitle?: () => () => void;
  /** Id of the DialogDescription, set while one is rendered (aria-describedby). */
  descriptionId?: string;
  registerDescription?: () => () => void;
  /** Whether no other dialog is open above this one. */
  isTopmost: () => boolean;
}

const DialogContext = React.createContext<DialogContextValue>({
  onClose: () => {},
  variant: 'center',
  isTopmost: () => true,
});

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
  /**
   * `center` (default): a card in the middle of a blurred page. `sheet`: a panel
   * that rises from the bottom edge over a dimmed page (the notification list).
   */
  variant?: DialogVariant;
  /**
   * False while the dialog must not be dismissed (an action is running): Escape
   * and a click on the backdrop then leave it open. Default true.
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

/**
 * The portal modal: a backdrop, Escape to close, focus back to the opener.
 * The CSMS has its own `Dialog`; the portal keeps its blurred backdrop and its
 * card surface.
 */
function Dialog({
  open,
  onOpenChange,
  children,
  variant = 'center',
  dismissible = true,
}: DialogProps): React.JSX.Element | null {
  if (!open) return null;
  return (
    <OpenDialog onOpenChange={onOpenChange} variant={variant} dismissible={dismissible}>
      {children}
    </OpenDialog>
  );
}

function OpenDialog({
  onOpenChange,
  children,
  variant,
  dismissible,
}: Omit<DialogProps, 'open'> & {
  variant: DialogVariant;
  dismissible: boolean;
}): React.JSX.Element {
  const titleId = React.useId();
  const descriptionId = React.useId();
  const [titleCount, setTitleCount] = React.useState(0);
  const registerTitle = React.useCallback(() => {
    setTitleCount((n) => n + 1);
    return () => {
      setTitleCount((n) => n - 1);
    };
  }, []);
  const [descriptionCount, setDescriptionCount] = React.useState(0);
  const registerDescription = React.useCallback(() => {
    setDescriptionCount((n) => n + 1);
    return () => {
      setDescriptionCount((n) => n - 1);
    };
  }, []);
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
        ...(titleCount > 0 ? { titleId } : {}),
        registerTitle,
        ...(descriptionCount > 0 ? { descriptionId } : {}),
        registerDescription,
        isTopmost,
      }}
    >
      <div className="fixed inset-0 z-50 whitespace-normal text-start text-base font-normal">
        <div
          data-testid="dialog-backdrop"
          role="presentation"
          className={cn(
            'fixed inset-0',
            variant === 'sheet' ? 'bg-black/50' : 'bg-background/80 backdrop-blur-xs',
          )}
          onClick={() => {
            if (dismissible) onOpenChange(false);
          }}
        />
        {variant === 'sheet' ? (
          children
        ) : (
          <div className="pointer-events-none fixed inset-0 flex items-center justify-center p-4">
            {children}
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
 */
function useFocusTrap(ref: React.RefObject<HTMLDivElement | null>, isTopmost: () => boolean): void {
  React.useEffect(() => {
    const root = ref.current;
    if (root == null || root.contains(document.activeElement)) return;
    const target = initialFocus(root);
    target.focus();
    // A hidden field (the file picker behind an upload button) takes no focus.
    if (document.activeElement !== target) root.focus();
  }, [ref]);

  React.useEffect(() => {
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
  }, [ref, isTopmost]);
}

interface DialogContentProps extends React.HTMLAttributes<HTMLDivElement> {
  /** A tall dialog: at most 90 percent of the viewport high, its content scrolls. */
  scrollable?: boolean;
}

function DialogContent({
  className,
  children,
  scrollable = false,
  ...props
}: DialogContentProps): React.JSX.Element {
  const { variant, titleId, descriptionId, isTopmost } = React.useContext(DialogContext);
  const ref = React.useRef<HTMLDivElement>(null);
  useFocusTrap(ref, isTopmost);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className={cn(
        'focus:outline-hidden',
        variant === 'sheet'
          ? // The sheet: full width on the bottom edge, clear of the phone's home bar.
            'fixed bottom-0 left-0 right-0 z-50 max-h-[80dvh] overflow-y-auto rounded-t-lg bg-background pb-[env(safe-area-inset-bottom,0px)]'
          : // One shrinkable column: a long id or word wraps instead of widening the dialog.
            'pointer-events-auto relative z-50 w-full max-w-lg space-y-4 break-words rounded-lg border bg-card p-6 shadow-lg',
        variant === 'center' && scrollable && 'max-h-[90dvh] overflow-y-auto',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

interface DialogHeaderProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Draws a close button beside the title (a sheet, which has no Cancel button). */
  closable?: boolean;
}

function DialogHeader({
  className,
  closable = false,
  children,
  ...props
}: DialogHeaderProps): React.JSX.Element {
  const { t } = useTranslation();
  const { onClose, variant } = React.useContext(DialogContext);
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-2',
        // The sheet header stays in view while its list scrolls.
        variant === 'sheet' && 'sticky top-0 border-b bg-background p-4',
        className,
      )}
      {...props}
    >
      <div className="min-w-0 space-y-1.5">{children}</div>
      {closable && <CloseIconButton title={t('common.close')} onClick={onClose} />}
    </div>
  );
}

function DialogTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>): React.JSX.Element {
  const { titleId, registerTitle } = React.useContext(DialogContext);
  React.useEffect(() => registerTitle?.(), [registerTitle]);
  return <h2 className={cn('text-lg font-semibold', className)} {...props} id={titleId} />;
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

/** The part of a sheet under its header. */
function DialogBody({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  const { variant } = React.useContext(DialogContext);
  return <div className={cn(variant === 'sheet' && 'p-4', className)} {...props} />;
}

/** The buttons: stacked full width on phones (main action on top), one row from `sm`. */
function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      // A list of options keeps clear of it (`popover-listbox.tsx`).
      data-dialog-footer=""
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
};
