// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { runningText } from '@evtivity/lib/duration-text';
import { uiLocale } from '@/lib/utils';

/** How long a session runs, counted every second while it is active; '-' without a start. */
export function useElapsedTime(startedAt: string | null | undefined, isActive: boolean): string {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!isActive || startedAt == null) return;
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(interval);
    };
  }, [isActive, startedAt]);

  if (startedAt == null) return '-';
  const ms = (isActive ? now : Date.now()) - new Date(startedAt).getTime();
  return ms < 0 ? '-' : runningText(ms / 1000, uiLocale());
}
