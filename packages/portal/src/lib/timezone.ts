// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useAuth } from './auth';

export function useDriverTimezone(): string {
  const driver = useAuth((s) => s.driver);
  return driver?.timezone ?? 'America/New_York';
}
