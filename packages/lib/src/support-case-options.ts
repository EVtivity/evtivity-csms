// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The choices of a support case, in the order the forms offer them. Equal to the enums of the
// database schema (a database test compares them).

export const SUPPORT_CASE_CATEGORIES = [
  'billing_dispute',
  'charging_failure',
  'connector_damage',
  'account_issue',
  'payment_problem',
  'reservation_issue',
  'general_inquiry',
] as const;
export type SupportCaseCategory = (typeof SUPPORT_CASE_CATEGORIES)[number];

export const SUPPORT_CASE_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

/** The statuses an operator sets. A case the driver AI still handles is `ai_assist`. */
export const SUPPORT_CASE_STATUSES = [
  'open',
  'in_progress',
  'waiting_on_driver',
  'resolved',
  'closed',
] as const;

/** Of a longer text file only this many bytes are stored: the message form says so. */
export const SUPPORT_TEXT_FILE_KEPT_BYTES = 2 * 1024 * 1024;
