// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Lucide has no electrical equipment icons, so these are drawn on its grid:
// 24 px view box, 2 px round stroke, no fill, so they sit with Lucide icons.

export type TreeNodeKind = 'transformer' | 'panel' | 'circuit' | 'station' | 'unit' | 'unmanaged';

const PATHS: Record<TreeNodeKind, React.JSX.Element> = {
  // Two windings, the transformer symbol of IEC 60617 and IEEE 315 single-line diagrams.
  transformer: (
    <>
      <circle cx="9" cy="12" r="5" />
      <circle cx="15" cy="12" r="5" />
      <path d="M2 12h2M20 12h2" />
    </>
  ),
  // A panelboard: an enclosure with two columns of breakers over the main.
  panel: (
    <>
      <rect x="4" y="2" width="16" height="20" rx="2" />
      <path d="M8 6.5h3M13 6.5h3M8 10.5h3M13 10.5h3M8 14.5h3M13 14.5h3M8 18h8" />
    </>
  ),
  // A branch circuit breaker: a breaker module with its toggle and line and load terminals.
  circuit: (
    <>
      <rect x="7" y="4" width="10" height="16" rx="2" />
      <rect x="10" y="9" width="4" height="6" rx="1" />
      <path d="M12 2v2M12 20v2" />
    </>
  ),
  // An EV charger: a pedestal with its screen and bolt, its cable down to the plug.
  station: (
    <>
      <rect x="3" y="2" width="11" height="19" rx="2" />
      <path d="M2 22h13M7 5h3M9.5 9 7.5 12.5h3l-2 3.5M14 11h3a2 2 0 0 1 2 2v4" />
      <path d="M17 17h4v1.5a2 2 0 0 1-4 0z" />
      <path d="M18 22v-1.5M20 22v-1.5" />
    </>
  ),
  // A charger box of a station unit: a wall box with its socket.
  unit: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="3" />
      <circle cx="12" cy="13" r="4" />
      <path d="M10.5 12.5h.01M13.5 12.5h.01M12 15h.01M8 6.5h8" />
    </>
  ),
  // A load, the resistor symbol of a fixed load in a single-line diagram.
  unmanaged: <path d="M2 12h4l2-5 3 10 3-10 3 10 2-5h3" />,
};

/** The icon left of a component name in the electrical infrastructure tree. */
export function TreeNodeIcon({
  kind,
  colorClass = 'text-muted-foreground',
  label,
  Shape,
}: {
  kind: TreeNodeKind;
  /** The icon color (a station's limit status); muted by default. */
  colorClass?: string;
  /** The accessible name when the color carries meaning; without it the icon is hidden. */
  label?: string;
  /** A status shape drawn over the lower right corner in the same color. */
  Shape?: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }> | undefined;
}): React.JSX.Element {
  if (Shape != null) {
    return (
      <span
        className={`relative inline-flex h-4 w-4 shrink-0 ${colorClass}`}
        {...(label != null ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
        data-testid={`tree-node-status-${kind}`}
      >
        <TreeNodeIcon kind={kind} colorClass={colorClass} />
        <span className="absolute -right-1 -bottom-1 rounded-full bg-card">
          <Shape className="h-2.5 w-2.5" aria-hidden={true} />
        </span>
      </span>
    );
  }
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-4 w-4 shrink-0 ${colorClass}`}
      {...(label != null ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      data-testid={`tree-node-icon-${kind}`}
    >
      {PATHS[kind]}
    </svg>
  );
}
