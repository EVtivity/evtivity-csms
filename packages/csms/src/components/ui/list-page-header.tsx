// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type * as React from 'react';

export interface ListPageHeaderProps {
  /** The page title, drawn as the page `h1`. */
  title: React.ReactNode;
  /** One muted line under the title. */
  subtitle?: React.ReactNode;
  /** Icon-only buttons: at the right end of the title row on phones, before `actions` from `sm`. */
  iconActions?: React.ReactNode;
  /** Header buttons: one row from `sm`, stacked full width under the title on phones. */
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
  iconActions,
  actions,
}: ListPageHeaderProps): React.JSX.Element {
  return (
    <div
      className="flex flex-wrap items-start gap-x-2 gap-y-4 sm:flex-nowrap sm:justify-between"
      data-testid="list-page-header"
    >
      <div className="min-w-0 flex-1 sm:mr-2 sm:flex-initial">
        <h1 className="text-2xl font-bold wrap-anywhere md:text-3xl">{title}</h1>
        {subtitle != null && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {iconActions != null && (
        <div
          className="flex shrink-0 items-center gap-2 sm:ml-auto"
          data-testid="list-page-icon-actions"
        >
          {iconActions}
        </div>
      )}
      {actions != null && (
        <div
          className="flex w-full flex-col gap-2 *:w-full sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:*:w-auto"
          data-testid="list-page-actions"
        >
          {actions}
        </div>
      )}
    </div>
  );
}
