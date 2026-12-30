// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';

const FieldLockContext = React.createContext(false);

interface FieldLockProps {
  /** Whether the person may not change the fields inside. */
  locked: boolean;
  children: React.ReactNode;
}

/**
 * Turns off every shared form field inside it for a person who may only read the form: `Input`,
 * `Textarea`, `Select`, `Checkbox`, `Radio`, `Toggle`, the pickers, upload buttons and the text
 * editor. Buttons, tabs and copy fields (`readOnly`) keep working. The nearest one counts, so a
 * part with a write permission of its own, and a field that only chooses what is shown, sits in
 * its own `FieldLock`. The search field, the list filters and every dialog do that themselves.
 */
export function FieldLock({ locked, children }: FieldLockProps): React.JSX.Element {
  return <FieldLockContext.Provider value={locked}>{children}</FieldLockContext.Provider>;
}

/** Whether the fields at this place are locked by a `FieldLock`. */
export function useFieldLocked(): boolean {
  return React.useContext(FieldLockContext);
}

/** The `disabled` state of a shared field: its own, or that of the `FieldLock` around it. */
export function useFieldDisabled(disabled: boolean | undefined): boolean | undefined {
  return useFieldLocked() ? true : disabled;
}
