// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useState, useEffect, useCallback } from 'react';
import { cn } from '@/lib/utils';
import { ScrollFade } from './scroll-fade';

interface TabsContextValue {
  /** The start of the ids that name each panel by its tab. */
  baseId: string;
  value: string;
  onValueChange: (value: string) => void;
  /** How many tabs the row holds: one that appears later pushes the open tab aside. */
  tabCount: number;
  /** Registers a trigger's value while it is rendered; returns the unregister call. */
  register: (value: string) => () => void;
  /** The values whose panel is on the page: a tab points at nothing else. */
  panels: readonly string[];
  registerPanel: (value: string) => () => void;
}

const TabsContext = React.createContext<TabsContextValue | null>(null);

const tabId = (baseId: string, value: string): string => `${baseId}-tab-${value}`;
const panelId = (baseId: string, value: string): string => `${baseId}-panel-${value}`;

function useTabsContext(): TabsContextValue {
  const ctx = React.useContext(TabsContext);
  if (ctx == null) throw new Error('Tabs compound components must be used within <Tabs>');
  return ctx;
}

interface TabsProps extends React.HTMLAttributes<HTMLDivElement> {
  value: string;
  onValueChange: (value: string) => void;
}

/**
 * The tab shown: the requested one while a trigger offers it (or before any
 * trigger has rendered), else the first trigger. A tab kept in the URL can be
 * missing on another record (a protocol or permission tab, after Prev or Next):
 * the first tab shows instead and the URL keeps the request, so the tab comes
 * back on a record that has it.
 */
function shownTab(value: string, triggers: readonly string[]): string {
  if (triggers.length === 0 || triggers.includes(value)) return value;
  return triggers[0] ?? value;
}

/**
 * The values of the triggers among the children. They are known in the first render, before the
 * triggers register, so the panel of a tab that is not offered (no permission) never mounts and
 * never asks for its data. A trigger inside a component of its own registers a moment later.
 */
function offeredValues(children: React.ReactNode): string[] {
  return React.Children.toArray(children).flatMap((child) => {
    if (!React.isValidElement<{ value?: string; children?: React.ReactNode }>(child)) return [];
    if (child.type === TabsContent) return [];
    if (child.type === TabsTrigger) return child.props.value != null ? [child.props.value] : [];
    return offeredValues(child.props.children);
  });
}

const Tabs = React.forwardRef<HTMLDivElement, TabsProps>(
  ({ value, onValueChange, className, ...props }, ref) => {
    const baseId = React.useId();
    const [triggers, setTriggers] = useState<string[]>([]);
    const [panels, setPanels] = useState<string[]>([]);
    const registerPanel = useCallback((panel: string) => {
      setPanels((prev) => (prev.includes(panel) ? prev : [...prev, panel]));
      return () => {
        setPanels((prev) => prev.filter((v) => v !== panel));
      };
    }, []);
    const register = useCallback((trigger: string) => {
      setTriggers((prev) => (prev.includes(trigger) ? prev : [...prev, trigger]));
      return () => {
        setTriggers((prev) => prev.filter((v) => v !== trigger));
      };
    }, []);
    const shown = shownTab(value, triggers.length > 0 ? triggers : offeredValues(props.children));
    const ctx = React.useMemo(
      () => ({
        baseId,
        value: shown,
        onValueChange,
        tabCount: triggers.length,
        register,
        panels,
        registerPanel,
      }),
      [baseId, shown, onValueChange, triggers.length, register, panels, registerPanel],
    );
    return (
      <TabsContext.Provider value={ctx}>
        <div ref={ref} className={cn('w-full', className)} {...props} />
      </TabsContext.Provider>
    );
  },
);
Tabs.displayName = 'Tabs';

const TabsList = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, children, ...props }, ref) => (
    <ScrollFade
      ref={ref}
      surface="muted"
      className={cn(className)}
      innerProps={{ role: 'tablist' }}
      innerClassName="inline-flex h-10 items-center rounded-md bg-muted p-1 text-muted-foreground"
      {...props}
    >
      {children}
    </ScrollFade>
  ),
);
TabsList.displayName = 'TabsList';

/** The width of the scroll button (`ScrollFade`, `w-12`) that lies over an edge of the strip. */
const SCROLL_BUTTON_WIDTH = 48;

/**
 * Scrolls the strip a tab sits in, and only the strip, so no part of the tab is past an edge or
 * under a scroll button. At the start and the end of the strip there is no button to clear.
 */
function revealIn(tab: HTMLElement | null, stripSelector: string): void {
  const strip = tab?.closest(stripSelector);
  if (tab == null || !(strip instanceof HTMLElement)) return;
  const end = strip.scrollWidth - strip.clientWidth;
  if (end <= 0) return;
  const stripBox = strip.getBoundingClientRect();
  const tabBox = tab.getBoundingClientRect();
  const overLeft = stripBox.left + SCROLL_BUTTON_WIDTH - tabBox.left;
  const overRight = tabBox.right - (stripBox.right - SCROLL_BUTTON_WIDTH);
  // A tab wider than the free part of the strip shows its start.
  const move = overLeft > 0 ? -overLeft : overRight > 0 ? Math.min(overRight, -overLeft) : 0;
  if (move !== 0) strip.scrollLeft = Math.min(end, Math.max(0, strip.scrollLeft + move));
}

interface TabsTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  value: string;
}

const TabsTrigger = React.forwardRef<HTMLButtonElement, TabsTriggerProps>(
  ({ value, className, ...props }, ref) => {
    const ctx = useTabsContext();
    const { register, tabCount } = ctx;
    useEffect(() => register(value), [register, value]);
    const isActive = ctx.value === value;
    const ownRef = React.useRef<HTMLButtonElement | null>(null);
    const setRefs = useCallback(
      (node: HTMLButtonElement | null) => {
        ownRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref != null) ref.current = node;
      },
      [ref],
    );
    // On a phone the tab strip scrolls sideways: bring the active tab into view (a tab
    // opened from a link, such as ?tab=conformance, sits past the right edge otherwise).
    useEffect(() => {
      const tab = ownRef.current;
      if (!isActive || tab == null) return undefined;
      const reveal = (): void => {
        revealIn(tab, '[role="tablist"]');
      };
      reveal();
      // The labels change width when the font arrives after a reload, the strip with the window.
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal);
      observer?.observe(tab);
      const strip = tab.closest('[role="tablist"]');
      if (strip != null) observer?.observe(strip);
      return () => {
        observer?.disconnect();
      };
    }, [isActive, tabCount]);
    return (
      <button
        ref={setRefs}
        type="button"
        role="tab"
        id={tabId(ctx.baseId, value)}
        aria-selected={isActive}
        aria-controls={
          isActive && ctx.panels.includes(value) ? panelId(ctx.baseId, value) : undefined
        }
        className={cn(
          'inline-flex items-center justify-center whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium ring-offset-background transition-all focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50',
          isActive
            ? 'bg-primary text-primary-foreground shadow-xs'
            : 'hover:bg-background/50 hover:text-foreground',
          className,
        )}
        onClick={() => {
          ctx.onValueChange(value);
        }}
        {...props}
      />
    );
  },
);
TabsTrigger.displayName = 'TabsTrigger';

interface TabsContentProps extends React.HTMLAttributes<HTMLDivElement> {
  value: string;
  /**
   * Keeps the panel mounted (hidden) while another tab is active, so form
   * edits in it survive a tab switch. Pass it once the tab was opened, so
   * unvisited tabs still load nothing.
   */
  keepMounted?: boolean;
}

const TabsContent = React.forwardRef<HTMLDivElement, TabsContentProps>(
  ({ value, className, keepMounted = false, ...props }, ref) => {
    const ctx = useTabsContext();
    const isActive = ctx.value === value;
    const { registerPanel } = ctx;
    const rendered = isActive || keepMounted;
    useEffect(
      () => (rendered ? registerPanel(value) : undefined),
      [registerPanel, rendered, value],
    );
    if (!rendered) return null;
    return (
      <div
        ref={ref}
        role="tabpanel"
        id={panelId(ctx.baseId, value)}
        aria-labelledby={tabId(ctx.baseId, value)}
        hidden={!isActive}
        // Its forms keep their edits when another inner tab opens (unsaved-changes.ts).
        {...(keepMounted ? { 'data-keep-mounted': '' } : {})}
        className={cn(
          'mt-4 space-y-6 ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          className,
        )}
        {...props}
      />
    );
  },
);
TabsContent.displayName = 'TabsContent';

export { Tabs, TabsList, TabsTrigger, TabsContent };
export type { TabsProps };
