// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Who gets an operator alert: the one query for alerts about stations and sites.

import type postgres from 'postgres';
import { roleCeilings, withinRoleCeilings } from '@evtivity/lib';
import type { Permission } from '@evtivity/lib';
import { FINANCE_ROLE_NAME } from '@evtivity/lib/user-access-scope';

export interface OperatorRecipient {
  userId: string;
  email: string;
  phone: string | undefined;
  firstName: string | undefined;
  lastName: string | undefined;
  language: string;
  timezone: string;
  /** The sites the user may see; null: all, also stations without a site. */
  siteIds: string[] | null;
}

export const maySeeSite = (user: OperatorRecipient, siteId: string | null): boolean =>
  user.siteIds == null || (siteId != null && user.siteIds.includes(siteId));

/** Every active user with the permission within their role ceilings. */
export async function readOperatorRecipients(
  sql: postgres.Sql,
  permission: Permission,
): Promise<OperatorRecipient[]> {
  const rows = await sql<
    {
      id: string;
      email: string;
      phone: string | null;
      first_name: string | null;
      last_name: string | null;
      language: string;
      timezone: string;
      access_scope: string | null;
      role_name: string | null;
      all_sites: boolean;
      site_ids: string[];
    }[]
  >`
    SELECT u.id, u.email, u.phone, u.first_name, u.last_name, u.language, u.timezone,
      u.access_scope, r.name AS role_name, u.has_all_site_access AS all_sites,
      ARRAY(SELECT a.site_id FROM user_site_assignments a WHERE a.user_id = u.id) AS site_ids
    FROM users u
    LEFT JOIN roles r ON r.id = u.role_id
    WHERE u.is_active
      AND EXISTS (SELECT 1 FROM user_permissions p
        WHERE p.user_id = u.id AND p.permission = ${permission})
    ORDER BY u.id
  `;
  // A stored row outside the user's role ceiling (fleet user list, Finance
  // Manager list) counts for nothing, as in the API (security review AZ-I2).
  return rows
    .filter(
      (user) =>
        withinRoleCeilings(
          [permission],
          roleCeilings({
            fleetUser: user.access_scope === 'fleets',
            financeRole: user.role_name === FINANCE_ROLE_NAME,
          }),
        ).length > 0,
    )
    .map((user) => ({
      userId: user.id,
      email: user.email,
      phone: user.phone ?? undefined,
      firstName: user.first_name ?? undefined,
      lastName: user.last_name ?? undefined,
      language: user.language,
      timezone: user.timezone,
      siteIds: user.all_sites ? null : user.site_ids,
    }));
}
