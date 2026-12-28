// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * `useLoadedValues` is the same file in the CSMS and the portal and reports
 * the edits of its form here. The CSMS asks before a page with edits is left;
 * the portal has no such question, so nothing listens.
 */
export const useUnsavedChanges: (unsaved: boolean) => void = () => undefined;
