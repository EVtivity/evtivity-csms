// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The template fields that decide who may change or delete it. */
export interface ConfigTemplateScope {
  stationId: string | null;
  targetFilter: { siteId?: string | null; stationId?: string | null } | null;
}

/**
 * A template without a site or station target applies to every site: only
 * an all-site user changes or deletes it (the API answers others 404).
 */
export function configTemplateManageable(
  template: ConfigTemplateScope,
  hasAllSiteAccess: boolean,
): boolean {
  return (
    hasAllSiteAccess ||
    template.stationId != null ||
    template.targetFilter?.siteId != null ||
    template.targetFilter?.stationId != null
  );
}
