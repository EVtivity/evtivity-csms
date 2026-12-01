// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PowerBar } from './PowerBar';

/** The allocation of a node or station, full width, bar only. */
export function AllocationBar({
  currentKw,
  limitKw,
}: {
  currentKw: number;
  limitKw: number;
}): React.JSX.Element {
  return <PowerBar currentKw={currentKw} limitKw={limitKw} maxKw={limitKw} />;
}
