// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type * as React from 'react';
import { BackButton } from '@/components/back-button';

/** Where Back leads. Every page names its parent, so none opened by its address leads nowhere. */
export type DetailPageBack =
  /** The page before, or this one when the page was opened by its address (`BackButton` `to`). */
  | { backTo: string; backForceTo?: never }
  /** Always this page (`BackButton` `forceTo`). */
  | { backForceTo: string; backTo?: never };

export type DetailPageProps = DetailPageBack & {
  /** Before the title, after Back: an avatar or an entity image. */
  leading?: React.ReactNode;
  /** The page title, drawn as the page `h1`. */
  title: React.ReactNode;
  /** Under the title: the copyable id, a key or a short line of text. */
  subtitle?: React.ReactNode;
  /** Badges after the title block (status, Default, Archived). */
  badges?: React.ReactNode;
  /** `EntityNavButtons` of a top-level detail page, right-aligned in the title row. */
  nav?: React.ReactNode;
  /** Header action buttons (`size="header"`), right-aligned from `sm`, full width on phones. */
  actions?: React.ReactNode;
  children?: React.ReactNode;
};

/**
 * The shell of a detail, create or edit page: no padding of its own (the
 * layout's `main` pads every page, like Settings), the header row (Back, title,
 * subtitle, badges, Prev and Next or actions) and the page body below it.
 */
export function DetailPage({
  backTo,
  backForceTo,
  leading,
  title,
  subtitle,
  badges,
  nav,
  actions,
  children,
}: DetailPageProps): React.JSX.Element {
  const titleRow = (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2"
      data-testid="detail-page-header"
    >
      <BackButton
        {...(backTo != null ? { to: backTo } : {})}
        {...(backForceTo != null ? { forceTo: backForceTo } : {})}
      />
      {leading}
      <div className="min-w-0">
        <h1 className="text-2xl font-bold wrap-anywhere md:text-3xl">{title}</h1>
        {subtitle}
      </div>
      {badges}
      {actions == null && nav}
    </div>
  );

  return (
    <div className="space-y-6" data-testid="detail-page">
      {actions == null ? (
        titleRow
      ) : (
        <div className="flex flex-col gap-4 *:w-full sm:flex-row sm:items-start sm:justify-between sm:*:w-auto">
          {titleRow}
          <div className="flex flex-wrap items-start gap-2" data-testid="detail-page-actions">
            {actions}
            {nav}
          </div>
        </div>
      )}
      {children}
    </div>
  );
}
