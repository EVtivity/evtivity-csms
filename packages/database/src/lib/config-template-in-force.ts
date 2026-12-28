// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type SQL } from 'drizzle-orm';
import { configTemplates } from '../schema/config-templates.js';
import { sites } from '../schema/assets.js';

/**
 * The config templates a station's values are compared with. A Free Vend site
 * has two sets that set the same variables to opposite values: only the Free
 * Vend templates apply while it is on, only the restore templates while it is
 * off. Every other template applies always.
 */
export function configTemplateInForce(): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM ${sites}
    WHERE CASE WHEN ${sites.freeVendEnabled}
      THEN ${configTemplates.id} IN (${sites.freeVendRestoreTemplateId21}, ${sites.freeVendRestoreTemplateId16})
      ELSE ${configTemplates.id} IN (${sites.freeVendTemplateId21}, ${sites.freeVendTemplateId16})
    END)`;
}
