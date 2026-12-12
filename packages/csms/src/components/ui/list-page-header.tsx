// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type * as React from 'react';

export interface ListPageHeaderProps {
  /** The page title, drawn as the page `h1`. */
  title: React.ReactNode;
  /** One muted line under the title. */
  subtitle?: React.ReactNode;
  /** Header buttons: one row from `sm`, stacked full width on phones. */
  actions?: React.ReactNode;
}

/**
 * The header of a list or overview page (no Back button): title, optional
 * subtitle and the page actions (Create, Import, Export). Detail, create and
 * edit pages use `DetailPage` instead.
 */
export function ListPageHeader({
  title,
  subtitle,
  actions,
}: ListPageHeaderProps): React.JSX.Element {
  return (
    <div
      className="flex flex-col gap-4 *:w-full sm:flex-row sm:items-start sm:justify-between sm:*:w-auto"
      data-testid="list-page-header"
    >
      <div className="min-w-0">
        <h1 className="text-2xl font-bold wrap-anywhere md:text-3xl">{title}</h1>
        {subtitle != null && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {actions != null && (
        <div
          className="flex flex-col gap-2 *:w-full sm:flex-row sm:flex-wrap sm:items-center sm:*:w-auto"
          data-testid="list-page-actions"
        >
          {actions}
        </div>
      )}
    </div>
  );
}
