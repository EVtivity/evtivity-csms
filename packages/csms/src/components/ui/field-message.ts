// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createContext } from 'react';

/**
 * Lets a control tell its `FormField` what is wrong with the typed text (null: nothing).
 * The row shows it in place of the caller's error, so one field never shows two errors.
 * Null outside a `FormField`: the control shows its message itself.
 */
export const FieldMessageContext = createContext<((message: string | null) => void) | null>(null);
