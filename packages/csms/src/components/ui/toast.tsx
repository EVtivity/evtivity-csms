// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { cva, type VariantProps } from 'class-variance-authority';
import { Check, AlertCircle, AlertTriangle, Info, X } from 'lucide-react';
import { toastDurationMs } from '@evtivity/lib/toast-durations';
import { cn } from '@/lib/utils';

const toastVariants = cva(
  'rounded-lg border border-l-4 bg-background p-4 shadow-lg flex items-start gap-3 animate-slide-in-from-bottom motion-reduce:animate-none',
  {
    variants: {
      variant: {
        default: 'border-l-border',
        success: 'border-l-success',
        warning: 'border-l-warning',
        destructive: 'border-l-destructive',
        info: 'border-l-info',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

type ToastVariant = NonNullable<VariantProps<typeof toastVariants>['variant']>;

const VARIANT_ICONS: Record<string, React.ReactNode> = {
  success: <Check className="h-5 w-5 text-success shrink-0 mt-0.5" />,
  warning: <AlertTriangle className="h-5 w-5 text-warning-text shrink-0 mt-0.5" />,
  destructive: <AlertCircle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />,
  info: <Info className="h-5 w-5 text-info shrink-0 mt-0.5" />,
};

interface ToastAction {
  label: string;
  href?: string;
  onClick?: () => void;
}

interface ToastData {
  id: string;
  title?: string;
  description?: string;
  variant?: ToastVariant;
  action?: ToastAction;
  // Runs only when the user closes the toast, not when it times out.
  onClose?: () => void;
}

interface ToastContextValue {
  toast: (opts: Omit<ToastData, 'id'>) => void;
  dismiss: (id: string) => void;
}

const ToastContext = React.createContext<ToastContextValue>({
  toast: () => {},
  dismiss: () => {},
});

let toastCounter = 0;

const MAX_VISIBLE = 3;

// Hover and keyboard focus each pause the timer; it runs again when both end.
type PauseReason = 'hover' | 'focus';

interface ToastTimer {
  handle: ReturnType<typeof setTimeout> | null;
  startedAt: number;
  remainingMs: number;
  paused: Set<PauseReason>;
}

function ToastProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [toasts, setToasts] = React.useState<ToastData[]>([]);
  const timersRef = React.useRef<Map<string, ToastTimer>>(new Map());

  const clearTimer = React.useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer?.handle != null) clearTimeout(timer.handle);
    timersRef.current.delete(id);
  }, []);

  const remove = React.useCallback(
    (id: string) => {
      clearTimer(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    },
    [clearTimer],
  );

  const run = React.useCallback(
    (id: string, timer: ToastTimer) => {
      timer.startedAt = Date.now();
      timer.handle = setTimeout(() => {
        remove(id);
      }, timer.remainingMs);
    },
    [remove],
  );

  const pause = React.useCallback((id: string, reason: PauseReason) => {
    const timer = timersRef.current.get(id);
    if (timer == null) return;
    timer.paused.add(reason);
    if (timer.handle == null) return;
    clearTimeout(timer.handle);
    timer.handle = null;
    timer.remainingMs = Math.max(0, timer.remainingMs - (Date.now() - timer.startedAt));
  }, []);

  const resume = React.useCallback(
    (id: string, reason: PauseReason) => {
      const timer = timersRef.current.get(id);
      if (timer == null) return;
      timer.paused.delete(reason);
      if (timer.paused.size > 0 || timer.handle != null) return;
      run(id, timer);
    },
    [run],
  );

  const toast = React.useCallback(
    (opts: Omit<ToastData, 'id'>) => {
      toastCounter += 1;
      const id = `toast-${String(toastCounter)}`;
      const newToast: ToastData = { ...opts, id };
      setToasts((prev) => {
        const next = [newToast, ...prev];
        if (next.length > MAX_VISIBLE) {
          for (const r of next.slice(MAX_VISIBLE)) clearTimer(r.id);
          return next.slice(0, MAX_VISIBLE);
        }
        return next;
      });
      const timer: ToastTimer = {
        handle: null,
        startedAt: Date.now(),
        remainingMs: toastDurationMs(opts.variant ?? 'default', opts.action != null),
        paused: new Set(),
      };
      timersRef.current.set(id, timer);
      run(id, timer);
    },
    [clearTimer, run],
  );

  const toastsRef = React.useRef<ToastData[]>([]);
  React.useEffect(() => {
    toastsRef.current = toasts;
  }, [toasts]);

  // The close button: the only path that runs the toast's onClose, so a
  // toast that times out is not recorded as closed by the user.
  const dismiss = React.useCallback(
    (id: string) => {
      const target = toastsRef.current.find((t) => t.id === id);
      remove(id);
      target?.onClose?.();
    },
    [remove],
  );

  React.useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        if (timer.handle != null) clearTimeout(timer.handle);
      }
      timers.clear();
    };
  }, []);

  const value = React.useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastContainer toasts={toasts} onDismiss={dismiss} onPause={pause} onResume={resume} />
    </ToastContext.Provider>
  );
}

function useToast(): ToastContextValue {
  return React.useContext(ToastContext);
}

interface ToastContainerProps {
  toasts: ToastData[];
  onDismiss: (id: string) => void;
  onPause: (id: string, reason: PauseReason) => void;
  onResume: (id: string, reason: PauseReason) => void;
}

function onFullScreenChange(onChange: () => void): () => void {
  document.addEventListener('fullscreenchange', onChange);
  return () => {
    document.removeEventListener('fullscreenchange', onChange);
  };
}

function ToastContainer({
  toasts,
  onDismiss,
  onPause,
  onResume,
}: ToastContainerProps): React.JSX.Element {
  // An element in full screen (the site layout) hides all the page outside it.
  const fullScreen = React.useSyncExternalStore(
    onFullScreenChange,
    () => document.fullscreenElement ?? null,
  );
  // The live region stays mounted so screen readers announce each new toast. It sits at
  // the top center: the page actions and Prev and Next are at the top right, the AI
  // assistant at the bottom right.
  const region = (
    <div
      aria-live="polite"
      aria-relevant="additions"
      className="pointer-events-none fixed inset-x-4 top-4 z-[9990] mx-auto flex max-w-sm flex-col gap-2 *:pointer-events-auto"
    >
      {toasts.map((t) => (
        <Toast
          key={t.id}
          {...t}
          onDismiss={() => {
            onDismiss(t.id);
          }}
          onPause={(reason) => {
            onPause(t.id, reason);
          }}
          onResume={(reason) => {
            onResume(t.id, reason);
          }}
        />
      ))}
    </div>
  );
  return fullScreen != null ? createPortal(region, fullScreen) : region;
}

interface ToastProps extends ToastData {
  onDismiss: () => void;
  onPause: (reason: PauseReason) => void;
  onResume: (reason: PauseReason) => void;
}

function Toast({
  title,
  description,
  variant = 'default',
  action,
  onDismiss,
  onPause,
  onResume,
}: ToastProps): React.JSX.Element {
  const { t } = useTranslation();
  const icon = VARIANT_ICONS[variant];

  return (
    <div
      role={variant === 'destructive' ? 'alert' : 'status'}
      className={cn(toastVariants({ variant }))}
      onMouseEnter={() => {
        onPause('hover');
      }}
      onMouseLeave={() => {
        onResume('hover');
      }}
      onFocus={() => {
        onPause('focus');
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onResume('focus');
      }}
    >
      {icon}
      <div className="flex-1 grid gap-1">
        {title != null && <p className="text-sm font-semibold">{title}</p>}
        {description != null && <p className="text-sm text-muted-foreground">{description}</p>}
        {action != null &&
          (action.href != null ? (
            <a
              href={action.href}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-block text-sm font-medium text-link hover:underline"
            >
              {action.label}
            </a>
          ) : (
            <button
              type="button"
              onClick={action.onClick}
              className="mt-1 inline-block text-left text-sm font-medium text-link hover:underline"
            >
              {action.label}
            </button>
          ))}
      </div>
      <button
        type="button"
        className="shrink-0 text-muted-foreground hover:text-foreground transition-colors"
        onClick={onDismiss}
        aria-label={t('common.dismiss')}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

export { ToastProvider, useToast, Toast, toastVariants };
