// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The longest name of a configuration or charging profile template (`varchar(200)`). */
export const TEMPLATE_NAME_MAX_LENGTH = 200;

/** The longest texts of a variable of a configuration template. */
export const TEMPLATE_VARIABLE_MAX_LENGTHS = {
  component: 100,
  variable: 100,
  variableInstance: 50,
  value: 2500,
} as const;

const COPY_SUFFIX = ' (Copy)';

/** A template name made from another name, which is shortened so that the rest always fits. */
export function templateNameFrom(before: string, name: string, after: string): string {
  const room = TEMPLATE_NAME_MAX_LENGTH - before.length - after.length;
  if (name.length <= room) return `${before}${name}${after}`;
  // Never half of a character that takes two code units (an emoji).
  const base = name.slice(0, room).replace(/[\uD800-\uDBFF]$/, '');
  return `${before}${base.trimEnd()}${after}`;
}

/** The name of a duplicated template. */
export function templateCopyName(name: string): string {
  return templateNameFrom('', name, COPY_SUFFIX);
}

/** The largest value of an OCPP integer and of a Postgres `integer` column. */
export const OCPP_INTEGER_MAX = 2_147_483_647;

/**
 * The largest charging profile ID of a template. The CSMS uses the IDs from 1,000,000,000 on:
 * load management (`LOAD_MANAGEMENT_PROFILE_ID`), the Charging Limit Check and the profile of
 * each transaction.
 */
export const TEMPLATE_PROFILE_ID_MAX = 999_999_999;

/** The most time slots of a charging schedule (OCPP 2.1 `chargingSchedulePeriod`, maxItems). */
export const TEMPLATE_SCHEDULE_PERIODS_MAX = 1024;
