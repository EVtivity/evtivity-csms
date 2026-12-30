// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';

/**
 * Tells the open dashboards that a site was created, changed or deleted: `site.changed` with the
 * site ID only, for users who may read sites and reach this one. At most one notice per site at
 * once and one more at the end of the window; inside a transaction it waits for the commit.
 */
export function announceSiteChanged(siteId: string): void {
  announceCsmsEvent(`site.changed:${siteId}`, {
    eventType: 'site.changed',
    siteId,
    stationId: null,
    sessionId: null,
  });
}

/**
 * One notice for all the sites an import created, however many: nobody has a page of a new site
 * open, so it names none and refreshes the site lists of users with access to every site, the
 * only ones who see a new site.
 */
export function announceSitesCreated(): void {
  announceCsmsEvent('site.changed', {
    eventType: 'site.changed',
    siteId: null,
    stationId: null,
    sessionId: null,
  });
}
