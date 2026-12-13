// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Hides a toolbar button label between `sm` and 85rem, where the labels do not fit beside a
 * search field with the sidebar open. The label stays for screen readers and as the `title`.
 */
export const COMPACT_BUTTON_LABEL = 'sm:max-[85rem]:sr-only';

/**
 * Hides a button label below `sm`, where it does not fit beside a field in a card header on a
 * phone (the Unbilled Sessions month and Generate Invoice). The label stays for screen readers
 * and as the `title`.
 */
export const PHONE_COMPACT_BUTTON_LABEL = 'max-sm:sr-only';
