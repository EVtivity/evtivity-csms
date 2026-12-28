// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { MaintenanceImpact } from '@evtivity/services/maintenance.service';

/** The argument of the maintenance writes that the server fills in, never the model. */
export const IMPACT_ARGUMENT = 'expectedImpact';

const writeArgs = z.object({
  siteId: z.string(),
  id: z.string().optional(),
  eventType: z.enum(['immediate', 'one_off']).optional(),
  plannedStartAt: z.coerce.date().optional(),
  plannedEndAt: z.coerce.date().optional(),
  affectedStationIds: z.array(z.string()).nullish(),
  activeSessionPolicy: z.string().optional(),
  stationIds: z.array(z.string()).optional(),
});

const storedEvent = z.object({
  status: z.string(),
  plannedStartAt: z.coerce.date(),
  plannedEndAt: z.coerce.date(),
  affectedStationIds: z.array(z.string()).nullable(),
  activeSessionPolicy: z.string(),
});

const previewRows = z.array(
  z.object({
    id: z.string(),
    activeSessionCount: z.number(),
    upcomingReservationCount: z.number(),
  }),
);

interface Window {
  start: Date;
  end: Date;
  /** Null or empty: every station of the site. */
  stationIds: string[] | null;
  stopsSessionsNow: boolean;
}

const COUNTED = new Set([
  'createSiteMaintenanceEvent',
  'updateSiteMaintenanceEvent',
  'addMaintenanceStations',
]);

/**
 * What a proposed maintenance write meets: the sessions it stops and the reservations it
 * cancels, by the rule of the write (`assertImpactAsShown`), so the confirmation card shows
 * true numbers and the write refuses when there are more by the time of the confirm. Read
 * through the routes of the CSMS form as the caller, so the permission and the site scope
 * apply. Null for every other operation. What cannot be read counts as 0: the write then
 * refuses unless it really meets nothing.
 */
export async function proposedMaintenanceImpact(
  app: FastifyInstance,
  authorization: string,
  operationId: string,
  args: Record<string, unknown>,
): Promise<MaintenanceImpact | null> {
  if (!COUNTED.has(operationId)) return null;
  const nothing: MaintenanceImpact = { sessions: 0, reservations: 0 };
  const parsed = writeArgs.safeParse(args);
  if (!parsed.success) return nothing;
  const input = parsed.data;
  const base = `/v1/sites/${encodeURIComponent(input.siteId)}/maintenance`;
  const read = async (url: string): Promise<unknown> => {
    const response = await app.inject({ method: 'GET', url, headers: { authorization } });
    return response.statusCode === 200 ? response.json() : null;
  };

  let window: Window | null;
  if (operationId === 'createSiteMaintenanceEvent') {
    window = createdWindow(input);
  } else {
    const event = storedEvent.safeParse(
      await read(`${base}/events/${encodeURIComponent(input.id ?? '')}`),
    );
    if (!event.success) return nothing;
    window =
      operationId === 'updateSiteMaintenanceEvent'
        ? editedWindow(event.data, input)
        : addedWindow(event.data, input.stationIds ?? []);
  }
  if (window == null) return nothing;

  const query = new URLSearchParams({
    startAt: window.start.toISOString(),
    endAt: window.end.toISOString(),
  });
  const preview = previewRows.safeParse(await read(`${base}/station-preview?${query.toString()}`));
  if (!preview.success) return nothing;
  const only = window.stationIds;
  const met =
    only == null || only.length === 0
      ? preview.data
      : preview.data.filter((s) => only.includes(s.id));
  return {
    sessions: window.stopsSessionsNow ? met.reduce((n, s) => n + s.activeSessionCount, 0) : 0,
    reservations: met.reduce((n, s) => n + s.upcomingReservationCount, 0),
  };
}

function createdWindow(input: z.infer<typeof writeArgs>): Window | null {
  const now = new Date();
  const start = input.eventType === 'immediate' ? now : input.plannedStartAt;
  if (start == null || input.plannedEndAt == null) return null;
  return {
    start,
    end: input.plannedEndAt,
    stationIds: input.affectedStationIds ?? null,
    stopsSessionsNow: start <= now && input.activeSessionPolicy === 'stop_graceful',
  };
}

function editedWindow(
  event: z.infer<typeof storedEvent>,
  input: z.infer<typeof writeArgs>,
): Window {
  return {
    start: input.plannedStartAt ?? event.plannedStartAt,
    end: input.plannedEndAt ?? event.plannedEndAt,
    stationIds:
      input.affectedStationIds !== undefined ? input.affectedStationIds : event.affectedStationIds,
    // New times stop no session: a running window stopped them when it started.
    stopsSessionsNow: false,
  };
}

/** Null when no station is new: a window without a list has every one already. */
function addedWindow(event: z.infer<typeof storedEvent>, stationIds: string[]): Window | null {
  const held = event.affectedStationIds ?? [];
  const added = held.length === 0 ? [] : stationIds.filter((id) => !held.includes(id));
  if (added.length === 0) return null;
  return {
    start: event.plannedStartAt,
    end: event.plannedEndAt,
    stationIds: added,
    stopsSessionsNow: event.status === 'active' && event.activeSessionPolicy === 'stop_graceful',
  };
}
