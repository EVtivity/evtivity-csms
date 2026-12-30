// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useId, useRef, useState } from 'react';
import { MoreHorizontal, type LucideIcon } from 'lucide-react';
import { useEscapeLayer } from '@/components/ui/escape-layer';
import { IconActionButton } from '@/components/ui/icon-action-button';
import { usePlacedBeside } from '@/hooks/use-placed-beside';
import { cn } from '@/lib/utils';

export interface ActionMenuItem {
  key: string;
  label: string;
  icon: LucideIcon;
  /** Opens this URL in a new tab instead of calling `onSelect`. */
  href?: string | undefined;
  onSelect?: (() => void) | undefined;
  disabled?: boolean | undefined;
  /** Why the item is off, under its label. */
  reason?: string | undefined;
  tone?: 'default' | 'destructive' | undefined;
}

/**
 * The menu of rare actions beside the icon buttons of a row or card (an EVSE):
 * the frequent actions stay icon buttons, the others are here with their name.
 * The button opens it, the arrow keys, Home and End move inside, Escape and a
 * click outside close it, and the focus goes back to the button. Without items
 * nothing shows, so a caller passes only what the viewer may do.
 */
export function ActionMenu({
  label,
  items,
  testId,
}: {
  /** The name of the button, such as "More actions for EVSE 1". */
  label: string;
  items: readonly ActionMenuItem[];
  testId?: string | undefined;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  if (items.length === 0) return null;
  const close = (): void => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  return (
    <div className="relative inline-flex">
      <IconActionButton
        ref={triggerRef}
        icon={MoreHorizontal}
        title={label}
        pressed={open}
        testId={testId}
        onClick={() => {
          setOpen((was) => !was);
        }}
      />
      {open && (
        <OpenMenu
          id={menuId}
          label={label}
          items={items}
          trigger={triggerRef}
          onClose={close}
          onDismiss={() => {
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

function OpenMenu({
  id,
  label,
  items,
  trigger,
  onClose,
  onDismiss,
}: {
  id: string;
  label: string;
  items: readonly ActionMenuItem[];
  trigger: React.RefObject<HTMLButtonElement | null>;
  /** Closes and gives the focus back to the button. */
  onClose: () => void;
  /** Closes and leaves the focus where the click put it. */
  onDismiss: () => void;
}): React.JSX.Element {
  const menuRef = usePlacedBeside<HTMLDivElement>(true, trigger, 'end');
  useEscapeLayer(onClose);
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  });
  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    function handleClick(event: MouseEvent): void {
      const target = event.target as Node;
      // A click on the button toggles the menu itself.
      if (menuRef.current?.contains(target) !== true && !trigger.current?.contains(target)) {
        dismiss.current();
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => {
      document.removeEventListener('mousedown', handleClick);
    };
  }, [trigger, menuRef]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Tab') {
      onDismiss();
      return;
    }
    const all = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    ];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: all.length - 1 }[event.key];
    if (to == null) return;
    event.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  }

  return (
    <div
      ref={menuRef}
      id={id}
      role="menu"
      tabIndex={-1}
      aria-label={label}
      onKeyDown={handleKeyDown}
      className="fixed z-20 w-64 max-w-[calc(100vw-1rem)] rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
    >
      {items.map(({ key, label: text, icon: Icon, href, onSelect, disabled, reason, tone }) => (
        <button
          key={key}
          type="button"
          role="menuitem"
          tabIndex={-1}
          aria-disabled={disabled === true}
          className={cn(
            'flex w-full items-start gap-2 rounded-sm px-2 py-2 text-left text-sm focus-visible:bg-accent focus-visible:outline-hidden',
            disabled === true ? 'cursor-not-allowed opacity-60' : 'hover:bg-accent',
            tone === 'destructive' && 'text-destructive',
          )}
          onClick={() => {
            // An item that is off stays reachable, so its reason can be read.
            if (disabled === true) return;
            onClose();
            if (href != null) window.open(href, '_blank', 'noopener,noreferrer');
            else onSelect?.();
          }}
        >
          <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            {text}
            {disabled === true && reason != null && (
              <span className="block text-xs text-muted-foreground">{reason}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
