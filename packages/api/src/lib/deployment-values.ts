// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';

/**
 * The record of the last run of the deployment values apply script (the Helm
 * and CDK settings jobs, scripts/apply-config-settings.mjs): key names only.
 */
export const DEPLOYMENT_VALUES_SETTING_KEY = 'system.deploymentValues';

export interface DeploymentValues {
  appliedAt: string;
  appliedKeys: string[];
  ignoredKeys: string[];
}

export const deploymentValuesSchema = z
  .object({
    appliedAt: z
      .string()
      .describe('When the settings job last applied deployment values (ISO 8601)'),
    appliedKeys: z
      .array(z.string())
      .describe('The deployment settings the values set and the job wrote (key names only)'),
    ignoredKeys: z
      .array(z.string())
      .describe(
        'Settings the values set that the CSMS Settings own: ignored, and refused by deployment values from v0.2.0',
      ),
  })
  .loose();

function isKeyList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((key) => typeof key === 'string');
}

/** The stored record, or null before the first run or for a row of another shape. */
export function parseDeploymentValues(stored: unknown): DeploymentValues | null {
  if (stored == null || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const { appliedAt, appliedKeys, ignoredKeys } = stored as Record<string, unknown>;
  if (typeof appliedAt !== 'string' || Number.isNaN(Date.parse(appliedAt))) return null;
  if (!isKeyList(appliedKeys) || !isKeyList(ignoredKeys)) return null;
  return { appliedAt, appliedKeys, ignoredKeys };
}
