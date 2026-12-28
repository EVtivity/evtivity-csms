// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger } from 'fastify';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { clearNotificationSettingsCache, clearStationMessageCache } from '@evtivity/lib';
import {
  clearAiSettingsCache,
  clearAutochargeCache,
  clearFreeVendCache,
  clearDriverRfidSelfServiceCache,
  clearSessionsAtOnceCache,
  clearStationUnitsFeatureCache,
  clearLocalControllerSettingCache,
  clearSecuritySettingsCache,
  clearStationMessageSettingsCache,
  clearSystemSettingsCache,
  clearLegalVersionsCache,
} from '@evtivity/database';
import { clearPermissionCacheLocal } from '../middleware/rbac.js';
import { clearSiteAccessCacheLocal } from '../lib/site-access.js';
import { clearUserActiveCacheLocal } from '../lib/user-active.js';
import { closeUserEventStreams } from '../routes/events.js';
import { closeDriverEventStreams } from '../routes/portal/events.js';
import { clearMaintenanceCheckCacheLocal } from '@evtivity/services/maintenance-check';
import { clearSimCaches } from '../lib/sim.js';

interface CacheInvalidateMessage {
  kind:
    | 'permission'
    | 'site'
    | 'active'
    | 'notification_settings'
    | 'security_settings'
    | 'maintenance'
    | 'station_message'
    | 'sim_settings'
    | 'rfid_self_service'
    | 'sessions_at_once'
    | 'station_units'
    | 'local_controller'
    | 'ai_settings'
    | 'free_vend'
    | 'autocharge'
    | 'legal_documents'
    | 'driver_active';
  userId?: string;
  driverId?: string;
}

/**
 * Subscribe to the cache_invalidate channel so peer API pods, the OCPP server,
 * and the worker drop their in-process caches the instant another pod handles
 * a mutation. Without this listener peers serve stale state for up to the
 * cache TTL (60s permissions / site access / notification settings / security
 * settings, 30s user status and session version).
 *
 * Per-user kinds (`permission`, `site`, `active`) come from invalidatePermissionCache,
 * invalidateSiteAccessCache, invalidateUserActiveCache. Each helper clears its
 * own local entry AND publishes; the listener uses the *_Local variants here
 * to avoid a re-publish loop. Every pod, the publishing one included, also
 * ends the user's open SSE streams (`closeUserEventStreams`).
 *
 * Global settings kinds (`notification_settings`, `security_settings`) come
 * from settings.ts and security-settings.ts when an operator rotates SMTP,
 * Twilio, MFA, or reCAPTCHA credentials. The settings clear functions are
 * inherently local-only (no re-publish), so the listener calls them directly.
 *
 * `driver_active` comes from announceDriverSessionChange (a driver
 * deactivation or an ended driver session): every pod ends the driver's
 * portal streams.
 *
 * `sim_settings` comes from the SIM provider settings save: every pod reads the
 * new settings and rebuilds its provider adapters.
 *
 * `rfid_self_service` comes from a save or delete of
 * `portal.rfidSelfServiceEnabled`: every pod drops its cached value, so a
 * switch to off refuses driver card writes everywhere at once.
 *
 * `sessions_at_once` comes from a save of `rfid.sessionsAtOncePerCard`: every
 * pod drops its cached value (the OCPP server reads it at Authorize).
 *
 * `free_vend` comes from a Free Vend switch and `autocharge` from a change of
 * the Autocharge setting or a site's own value; both come when a station moves
 * to another site. Every pod drops the values it cached per station.
 *
 * `station_units` comes from a save of `stationUnits.enabled`: every pod
 * drops its cached value, so the unit controls follow the switch at once.
 *
 * `local_controller` comes from a save of `localController.enabled`: every
 * pod drops its cached value, so the routes follow the switch at once.
 *
 * `ai_settings` comes from a save of an AI setting: every pod drops its cached
 * AI settings, so a surface turned on or off applies at once.
 *
 * `legal_documents` comes from a legal document publish or requirement change:
 * every pod drops its cached current versions, so drivers read the new version
 * at once.
 *
 * `station_message` comes from requestStationMessageRepush after a station
 * message setting, company setting, or state template changes: the listeners
 * here render station screens, so they drop the template and settings caches.
 */
export async function startCacheInvalidateListener(
  logger: FastifyBaseLogger,
): Promise<{ unsubscribe: () => Promise<void> }> {
  return getPubSub().subscribe('cache_invalidate', (raw: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      logger.warn({ err, raw }, 'cache_invalidate: invalid JSON payload');
      return;
    }
    if (typeof parsed !== 'object' || parsed == null) return;
    const msg = parsed as CacheInvalidateMessage;
    if (typeof msg.kind !== 'string') return;
    switch (msg.kind) {
      case 'notification_settings':
        clearNotificationSettingsCache();
        return;
      case 'security_settings':
        clearSecuritySettingsCache();
        return;
      case 'maintenance':
        clearMaintenanceCheckCacheLocal();
        return;
      case 'station_message':
        clearStationMessageCache();
        clearStationMessageSettingsCache();
        clearSystemSettingsCache();
        return;
      case 'sim_settings':
        clearSimCaches();
        return;
      case 'rfid_self_service':
        clearDriverRfidSelfServiceCache();
        return;
      case 'sessions_at_once':
        clearSessionsAtOnceCache();
        return;
      case 'free_vend':
        clearFreeVendCache();
        return;
      case 'autocharge':
        clearAutochargeCache();
        return;
      case 'station_units':
        clearStationUnitsFeatureCache();
        return;
      case 'local_controller':
        clearLocalControllerSettingCache();
        return;
      case 'ai_settings':
        clearAiSettingsCache();
        return;
      case 'legal_documents':
        clearLegalVersionsCache();
        return;
      case 'driver_active':
        // A deactivated driver's or ended session's portal streams end on
        // every pod; a reconnect with an old token is refused.
        if (typeof msg.driverId !== 'string' || msg.driverId === '') return;
        closeDriverEventStreams(msg.driverId);
        return;
      case 'permission':
      case 'site':
      case 'active':
        if (typeof msg.userId !== 'string' || msg.userId === '') return;
        if (msg.kind === 'permission') clearPermissionCacheLocal(msg.userId);
        else if (msg.kind === 'site') clearSiteAccessCacheLocal(msg.userId);
        else clearUserActiveCacheLocal(msg.userId);
        // The user's open event streams captured the old site scope: end them
        // so the browser reconnects under the new scope (or is refused).
        closeUserEventStreams(msg.userId);
        return;
      default:
        // Quietly ignore other kinds (e.g. legacy `{ cache: 'ocppEventSettings' }`
        // payloads aimed at the OCPP server's subscriber).
        return;
    }
  });
}
