// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The header of a Dashboard section (Finance, Fleets): the title, an optional
 * help line, and the section controls on the right. The controls carry no
 * visible labels (each has its accessible name), so they share one row and
 * their bottom edge lines up with the title block. On phones the controls stack
 * under the title, full width.
 */
export function DashboardSectionHeader({
  headingId,
  title,
  subtitle,
  actions,
}: {
  /** The id the section's `aria-labelledby` names. */
  headingId: string;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div
      className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between"
      data-testid="dashboard-section-header"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={headingId} className="text-xl font-semibold">
          {title}
        </h2>
        {subtitle != null && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {actions != null && (
        <div
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
          data-testid="dashboard-section-controls"
        >
          {actions}
        </div>
      )}
    </div>
  );
}
