// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** One controller of `GET /v1/local-controllers/dashboard`. */
export interface LocalControllerDashboardController {
  id: string;
  stationId: string;
  siteName: string | null;
  isOnline: boolean;
  memberCount: number;
  membersOnline: number;
  membersOfflineViaController: number;
  membersOffline: number;
  delegatedPanel: boolean;
  budgetKw: number | null;
  budgetConfirmed: boolean;
  budgetAt: string | null;
  drawKw: number;
  heldMessages: number;
  heldOldestAt: string | null;
  heldMessagesAt: string | null;
  linkDrops: number;
}

/** `GET /v1/local-controllers/dashboard`: the controllers of the user's sites. */
export interface LocalControllerDashboardData {
  totals: {
    controllers: number;
    controllersOnline: number;
    members: number;
    membersOnline: number;
    membersOfflineViaController: number;
    membersOffline: number;
    heldMessages: number;
    linkDrops: number;
  };
  controllers: LocalControllerDashboardController[];
  truncated: boolean;
  since: string;
  until: string;
}

/** The query key prefix of every Dashboard Local Controller request; the event stream refreshes it. */
export const LOCAL_CONTROLLER_DASHBOARD_KEY = ['dashboard', 'local-controllers'] as const;
