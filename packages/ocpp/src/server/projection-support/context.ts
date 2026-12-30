// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import type { EventBus, Logger, PubSubClient } from '@evtivity/lib';
import type { PaymentContext } from '@evtivity/payments';
import type { ProjectionLookups } from './lookups.js';
import type { ProjectionNotifier } from './notify.js';
import type { SiteRowQueue } from '../site-row-queue.js';

/** The dependencies registerProjections builds once and hands to extracted handlers. */
export interface ProjectionDeps {
  sql: postgres.Sql;
  eventBus: EventBus;
  pubsub: PubSubClient;
  logger: Logger;
  payments: PaymentContext;
  lookups: ProjectionLookups;
  notify: ProjectionNotifier;
  /** Every write of a site's load management row goes through it. */
  siteRows: SiteRowQueue;
}
