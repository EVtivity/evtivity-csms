// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One group of the designer's top toolbar, laid out like a CAD toolbar: its
// main tools as icons, and under them the group name with a menu of all its
// tools. The menu closes on a press outside it, on Escape, or when a tool in
// it asks to. In the phone layout's More Tools sheet (`RibbonCompact`) the
// same group renders as a section that opens under its name.

import { createContext, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DisclosureButton } from '@/components/ui/disclosure-button';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { cn } from '@/lib/utils';
import { freeBoxRound } from './use-free-area';
import { useMenuDismiss } from './use-menu-dismiss';
import { ON_CLASS, ToolCaptions } from './ToolButton';

/**
 * Set inside the phone layout's More Tools sheet: each group renders as a
 * section with its menu, and `close` closes the sheet after a tool ran.
 */
export const RibbonCompact = createContext<{ close: () => void } | null>(null);

/**
 * One section of the More Tools sheet: its name, which opens its tools by
 * name. The sheet starts as the short list of names, one section open
 * (`startOpen`).
 */
export function RibbonSection({
  label,
  startOpen = false,
  children,
}: {
  label: string;
  startOpen?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const id = useId();
  const [open, setOpen] = useState(startOpen);
  return (
    <section aria-label={label} className="flex flex-col gap-0.5">
      <h3>
        <DisclosureButton
          open={open}
          onOpenChange={setOpen}
          controls={id}
          size="touch"
          className="w-full justify-start"
        >
          {label}
        </DisclosureButton>
      </h3>
      {/* Hidden, not gone: the scene draws its own buttons into one of the sections. */}
      <div id={id} hidden={!open} className="pl-2">
        <ToolCaptions.Provider value={false}>{children}</ToolCaptions.Provider>
      </div>
    </section>
  );
}

export function RibbonGroup(props: {
  label: string;
  /** The group's main tools, shown as icons; a function gets the menu's toggle (an icon that opens it). */
  children?: React.ReactNode | ((toggle: () => void) => React.ReactNode);
  /** The menu's content; `close` closes it (after a tool ran). */
  menu: (close: () => void) => React.ReactNode;
  menuClassName?: string;
  /** The More Tools sheet opens with this section open. */
  startOpen?: boolean;
  /** The tools alone, as wide as with the group's name and menu (the small View menu). */
  bare?: boolean;
}): React.JSX.Element {
  const compact = useContext(RibbonCompact);
  if (compact != null) {
    return (
      <RibbonSection label={props.label} startOpen={props.startOpen === true}>
        {props.menu(compact.close)}
      </RibbonSection>
    );
  }
  return <RibbonBarGroup {...props} />;
}

function RibbonBarGroup({
  label,
  children,
  menu,
  menuClassName,
  bare = false,
}: {
  label: string;
  /** The group's main tools, shown as icons; a function gets the menu's toggle (an icon that opens it). */
  children?: React.ReactNode | ((toggle: () => void) => React.ReactNode);
  /** The menu's content; `close` closes it (after a tool ran). */
  menu: (close: () => void) => React.ReactNode;
  menuClassName?: string;
  bare?: boolean;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // The menu ends over the bars at the bottom of the stage, and scrolls.
  const menuRef = useRef<HTMLDivElement>(null);
  const [maxHeight, setMaxHeight] = useState<number>();
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!open || el == null) return undefined;
    const measure = () => {
      const now = freeBoxRound(el);
      if (now != null) setMaxHeight(Math.max(0, now.bottom - el.getBoundingClientRect().top));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
    };
  }, [open]);
  useMenuDismiss(open, ref, () => {
    setOpen(false);
  });
  return (
    <div ref={ref} className="relative flex shrink-0 flex-col items-center px-1">
      {children != null && (
        <div className="flex items-center gap-1">
          {typeof children === 'function'
            ? children(() => {
                setOpen((o) => !o);
              })
            : children}
        </div>
      )}
      {bare ? (
        <span
          aria-hidden="true"
          className="invisible flex h-0 items-center gap-0.5 overflow-hidden px-1 text-xs font-semibold tracking-wide uppercase"
        >
          {label}
          <ChevronDown className="h-3 w-3" />
        </span>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={menuId}
          className="mt-1.5 flex items-center gap-0.5 rounded-sm px-1 text-xs pointer-coarse:min-h-11 font-semibold tracking-wide text-muted-foreground uppercase hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          onClick={() => {
            setOpen((o) => !o);
          }}
        >
          {label}
          <ChevronDown className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
      {open && !bare && (
        <div
          id={menuId}
          ref={menuRef}
          data-designer-menu
          style={{ maxHeight }}
          className={cn(
            'absolute top-full left-0 z-20 mt-1 w-max max-w-sm min-w-56 overflow-y-auto rounded-lg border bg-card p-1 shadow-lg',
            menuClassName,
          )}
        >
          {/* Menus list their tools by name already: icons inside keep the compact look. */}
          <ToolCaptions.Provider value={false}>
            {menu(() => {
              setOpen(false);
            })}
          </ToolCaptions.Provider>
        </div>
      )}
    </div>
  );
}

/** One tool in a group's menu: its icon and name. */
export function RibbonMenuItem({
  icon: Icon,
  label,
  onClick,
  disabled = false,
  pressed,
  reason,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  /** Why the tool is off now. */
  reason?: string | null | undefined;
}): React.JSX.Element {
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="touch"
      disabled={disabled || reason != null}
      {...(pressed != null ? { 'aria-pressed': pressed } : {})}
      className={cn('w-full justify-start', pressed === true && ON_CLASS)}
      onClick={onClick}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
  return reason == null ? (
    button
  ) : (
    <DisabledWithReason reason={reason} className="w-full">
      {button}
    </DisabledWithReason>
  );
}

/** A thin line between the groups of the toolbar. */
export function RibbonDivider(): React.JSX.Element | null {
  // The More Tools sheet heads each section instead.
  if (useContext(RibbonCompact) != null) return null;
  return <span className="mx-1.5 h-10 w-px shrink-0 bg-border" aria-hidden="true" />;
}
