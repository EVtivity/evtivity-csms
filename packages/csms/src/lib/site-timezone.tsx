// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createContext } from 'react';

/**
 * The time zone of the site whose station, session or reservation a page
 * shows, or null outside such a page. `useUserTimezone` reads it, so every
 * time and every date-time field on the page is in the zone of the site.
 */
export const SiteTimeZoneContext = createContext<string | null>(null);

/** Shows the page inside it in the time zone of its site (null: the user's own). */
export function SiteTimeZone({
  timezone,
  children,
}: {
  timezone: string | null;
  children: React.ReactNode;
}): React.JSX.Element {
  return <SiteTimeZoneContext.Provider value={timezone}>{children}</SiteTimeZoneContext.Provider>;
}
