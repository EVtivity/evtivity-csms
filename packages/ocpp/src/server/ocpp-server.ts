// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { endedSessions, takeProofs } from './connection-proofs.js';
import { X509Certificate } from 'node:crypto';
import { createServer as createHttpsServer } from 'node:https';
import type { Server as HttpsServer } from 'node:https';
import { rootCertificates } from 'node:tls';
import type { SecureContextOptions } from 'node:tls';
import { WebSocketServer } from 'ws';
import type WebSocket from 'ws';
import type { IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import type postgres from 'postgres';
import {
  CACHE_INVALIDATE_CHANNEL,
  DATA_PLANS,
  DATA_PLAN_DEFAULTS,
  createLogger,
  InMemoryEventBus,
  OcppError,
  isChargerTrustMessage,
  parseStationAuthInvalidation,
  parseStationDataPlanInvalidation,
  parseStationDisconnect,
  tryParseJson,
} from '@evtivity/lib';
import type { DataPlan, DataPlanValues } from '@evtivity/lib';
import { getDataPlanValues } from '@evtivity/database';
import type { OcppProcessConfig } from '@evtivity/database';
import { refreshSessionDataPlan } from './session-data-plan.js';
import { LINK_WATCH_INTERVAL_MS, LinkWatch } from './link-watch.js';
import type { Logger, EventBus, EventPersistence, PubSubClient, Subscription } from '@evtivity/lib';
import { ConnectionManager } from './connection-manager.js';
import { createSessionState } from './session-state.js';
import { offeredSubprotocols, selectOcppSubprotocol, subprotocolsForLog } from './subprotocol.js';
import type { SessionState } from './session-state.js';
import { MessageCorrelator } from './message-correlator.js';
import { MessageRouter } from './message-router.js';
import { GracefulShutdown, SERVER_SHUTDOWN_DISCONNECT_REASON } from './graceful-shutdown.js';
import { PingMonitor } from './ping-monitor.js';
import { clientAddressKey } from '@evtivity/lib/ip-address';
import { throughLocalController } from '@evtivity/lib/local-controller';
import {
  isTlsConnection,
  parseTrustedProxies,
  resolveClientIp,
  stationEndpointUrl,
} from './client-ip.js';
import { MiddlewarePipeline } from './middleware/pipeline.js';
import { flushConnectionFailureLogs } from './middleware/connection-log.js';
import type { HandlerContext } from './middleware/pipeline.js';
import { logMiddleware } from './middleware/log.js';
import { validateMiddleware } from './middleware/validate.js';
import { consumeStationMessage } from './middleware/rate-limit.js';
import { createDedupMiddleware } from './middleware/dedup.js';
import { createBootGuardMiddleware } from './middleware/boot-guard.js';
import { controllerOwnConnectionGuard } from './middleware/controller-own-connection.js';
import {
  authenticateConnection,
  extractStationId,
  parseBasicCredentials,
  rejectionFor,
  serviceUnavailable,
} from './middleware/authenticate.js';
import type { AuthResult } from './middleware/authenticate.js';
import {
  StationAuthCache,
  StationPasswordVerifier,
} from './middleware/station-password-verifier.js';
import type {
  KnownGoodStore,
  StationAttemptStore,
  StationPasswordVerifierStats,
} from './middleware/station-password-verifier.js';
import {
  ConnectionAuthBusyError,
  ConnectionAuthLimiter,
  DEFAULT_CONNECTION_AUTH_MAX_QUEUED,
  DEFAULT_CONNECTION_AUTH_MAX_WAIT_MS,
  defaultConnectionAuthConcurrency,
} from './connection-auth-limiter.js';
import type { ConnectionAuthLimits, ConnectionAuthStats } from './connection-auth-limiter.js';
import { MessageLifecycle } from './message-lifecycle.js';
import { CommandDispatcher } from './command-dispatcher.js';
import { RootWatch } from './root-watch.js';
import { MESSAGE_LOG_EVENT, publishMessageLog } from './message-log.js';
import { InboundFrameStats, parseInboundFrame } from './inbound-frame.js';
import { registerHandlers } from '../handlers/handler-registry.js';
import {
  isCallResult,
  createCallResult,
  createCallError,
  MESSAGE_TYPE_CALL,
  MESSAGE_TYPE_CALLRESULT,
  MESSAGE_TYPE_CALLERROR,
  MESSAGE_TYPE_SEND,
} from '@evtivity/ocpp-protocol/protocol/message-types';
import type { CallError, CallResult } from '@evtivity/ocpp-protocol/protocol/message-types';
import { OcppErrorCode, errorCodeForProtocol } from '@evtivity/ocpp-protocol/protocol/error-codes';

import { config } from '../lib/config.js';
import { OCPP_TLS_CIPHERS, OCPP_TLS_MIN_VERSION } from './tls-policy.js';
import {
  buildTrustedAuthorities,
  certificateFingerprints,
  describeServerCertificate,
  serverCertificateHosts,
  readStoredAuthorities,
} from './charger-trust.js';
import type { StoredAuthorities } from './charger-trust.js';

const MAX_CONNECTIONS_PER_IP = config.OCPP_MAX_CONNECTIONS_PER_IP;
const MAX_PENDING_AUTH_PER_IP = config.OCPP_MAX_PENDING_AUTH_PER_IP;
const MAX_MESSAGES_PER_IP_PER_SECOND = config.OCPP_MAX_MESSAGES_PER_IP_PER_SECOND;
const IP_MESSAGE_WINDOW_MS = 1000;

const ipConnectionCounts = new Map<string, number>();
// Upgrade requests per client address key (an IPv4 address or an IPv6 /64,
// clientAddressKey) whose authentication is still running. At most
// OCPP_MAX_PENDING_AUTH_PER_IP each, far below the authentication queue, so
// one client cannot fill the queue and hold out every other station.
const ipPendingAuthCounts = new Map<string, number>();
const ipMessageCounters = new Map<string, { count: number; windowStart: number }>();

// ipMessageCounters entries are only refreshed when the same IP sends
// another message; an IP that sends once and goes silent leaves its
// counter in the Map forever. On a public-facing server that fields
// random internet probes the Map drifts upward indefinitely. Sweep stale
// entries on a 60s cadence the same way rate-limit.ts does for its
// per-station counters.
const IP_COUNTER_STALE_MS = 5 * 60 * 1000;
const IP_COUNTER_CLEANUP_MS = 60 * 1000;
let ipMessageCleanupTimer: NodeJS.Timeout | null = null;
function ensureIpMessageCleanup(): void {
  if (ipMessageCleanupTimer != null) return;
  ipMessageCleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [ip, counter] of ipMessageCounters) {
      if (now - counter.windowStart > IP_COUNTER_STALE_MS) {
        ipMessageCounters.delete(ip);
      }
    }
  }, IP_COUNTER_CLEANUP_MS);
  // Don't keep the event loop alive solely for cleanup; the OCPP server's
  // own listeners are what should hold it.
  ipMessageCleanupTimer.unref();
}

export interface TlsOptions {
  // PEM content (not file paths). The caller is responsible for reading the
  // material from disk or env var before passing it in.
  cert: string;
  key: string;
  ca?: string | undefined;
  port?: number | undefined;
}

/** How long a reconnected station may stay silent before it counts as ready. */
const SILENT_RECONNECT_READY_MS = 30_000;

export interface OcppServerOptions {
  port: number;
  host?: string | undefined;
  eventPersistence?: EventPersistence | undefined;
  eventBus?: EventBus | undefined;
  // Shared pool owned by the caller; the server never closes it.
  sql?: postgres.Sql | undefined;
  // Comma-separated CIDRs of load balancers whose X-Forwarded-For is trusted.
  trustedProxyCidrs?: string | undefined;
  tls?: TlsOptions | undefined;
  // Fixed idle timeout (tests). By default it follows the heartbeat of each
  // station's data plan.
  idleTimeoutMs?: number | undefined;
  /** When a reconnected station that sends nothing counts as ready (tests shorten it). */
  silentReconnectReadyMs?: number | undefined;
  // Link watch ping interval of Local Controller and member connections (tests).
  linkWatchIntervalMs?: number | undefined;
  // WebSocket permessage-deflate (RFC 7692) on both listeners
  // (OCPP_WS_COMPRESSION). Default on.
  wsCompression?: boolean | undefined;
  // Bounds on concurrent connection authentications. By default half the
  // database pool, 1000 queued, 10 s wait (see connection-auth-limiter.ts).
  connectionAuthLimits?: Partial<ConnectionAuthLimits> | undefined;
  // This process's instance ID (the connection registry ID). Keys its
  // ocpp_server_health row. Without one the ping monitor generates an ID.
  instanceId?: string | undefined;
  // Station password checks. By default a cache of successful checks and an
  // argon2 concurrency gate (see station-password-verifier.ts).
  passwordVerifier?: StationPasswordVerifier | undefined;
  // Pending authentications per client address (OCPP_MAX_PENDING_AUTH_PER_IP).
  maxPendingAuthPerIp?: number | undefined;
  // The settings this process runs with, reported in its ocpp_server_health
  // row for System Information (no secrets).
  processConfig?: OcppProcessConfig | undefined;
}

// Refused connection authentications are logged at most this often.
/** No sign-in runs longer: so long is it remembered that a station had to be closed. */
const SIGN_IN_MAX_MS = 120_000;
const AUTH_BUSY_LOG_INTERVAL_MS = 5_000;

// A connection with no OCPP message and no WebSocket ping or pong for this long
// is closed. The default is twice the heartbeat interval handed out at boot,
// never less than 5 minutes, so a station that heartbeats exactly on schedule
// and does not answer pings is not closed as its heartbeat arrives.
const MIN_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
// How often the values of both data plans are read again (the readers cache 60 s).
const PLAN_VALUES_REFRESH_MS = 60_000;
// How often the charger certificate authorities are read again, beside the charger_trust message.
const CHARGER_TRUST_REFRESH_MS = 60_000;
// Until the first read succeeds: every charger with a stored authority is refused meanwhile.
const CHARGER_TRUST_FIRST_READ_MS = 3_000;

/**
 * The permessage-deflate options of both listeners. Stations send most bytes,
 * so the station keeps its compression context (clientNoContextTakeover
 * false); CSMS replies under 1024 B stay uncompressed and the server resets
 * its deflate context after each message. No window bit limits: ws refuses an
 * offer below a set limit. concurrencyLimit bounds zlib work per process.
 */
export function ocppPerMessageDeflate(enabled: boolean) {
  return enabled
    ? {
        threshold: 1024,
        serverNoContextTakeover: true,
        clientNoContextTakeover: false,
        zlibDeflateOptions: { memLevel: 5 },
        concurrencyLimit: 10,
      }
    : false;
}

// How long stop() waits, after the station sockets close, for event-bus
// handlers to finish (station.Disconnected projections, notifications). The
// caller closes pub/sub, Redis and the database after stop() returns. Socket
// close (10 s) plus this stays inside the 30 s ECS stop timeout and the
// Kubernetes termination grace period.
export const EVENT_DRAIN_TIMEOUT_MS = 10_000;

export function idleTimeoutForHeartbeat(heartbeatSeconds: number): number {
  return Math.max(MIN_IDLE_TIMEOUT_MS, heartbeatSeconds * 2 * 1000);
}

export class OcppServer {
  private readonly logger = createLogger('ocpp-server');
  private readonly connectionManager: ConnectionManager;
  private readonly correlator: MessageCorrelator;
  private readonly router: MessageRouter;
  private readonly pipeline: MiddlewarePipeline;
  private readonly eventBus: EventBus;
  private readonly lifecycle: MessageLifecycle;
  private readonly dispatcher: CommandDispatcher;
  private readonly pingMonitor: PingMonitor;
  private readonly linkWatch: LinkWatch;
  private readonly sql: postgres.Sql | null;
  private readonly trustedProxies: ReturnType<typeof parseTrustedProxies>;
  private readonly fixedIdleTimeoutMs: number | null;
  private readonly silentReconnectReadyMs: number;
  private readonly authLimiter: ConnectionAuthLimiter;
  private readonly passwordVerifier: StationPasswordVerifier;
  private readonly maxPendingAuthPerIp: number;
  // The TLS listener trusts a certificate authority for client certificates (OCPP_TLS_CA or a
  // stored one); profile 3 needs it.
  private clientCaConfigured = false;
  private tlsOptions: TlsOptions | null = null;
  // The fingerprints of the authorities the TLS listener trusts now.
  private trustedAuthorities: string[] = [];
  private chargerTrustTimer: ReturnType<typeof setTimeout> | null = null;
  // The stored authorities were read at least once.
  private chargerTrustRead = false;
  private chargerTrustReload: Promise<void> = Promise.resolve();
  private readonly frameStats: InboundFrameStats;
  private authBusyLoggedAt = 0;
  // Peers already warned about as untrusted proxies (bounded).
  private readonly untrustedProxyWarned = new Set<string>();
  private authBusySinceLog = 0;
  // The values of both data plans; each connection follows its station's plan.
  private planValues: Record<DataPlan, DataPlanValues> = { ...DATA_PLAN_DEFAULTS };
  private planValuesRefreshTimer: ReturnType<typeof setInterval> | null = null;
  private readonly wsCompression: boolean;
  private wss: WebSocketServer | null = null;
  private wssSecure: WebSocketServer | null = null;
  private httpsServer: HttpsServer | null = null;
  /** SHA-256 of the root of this process's server certificate. */
  private serverRoot: string | null = null;
  // Auth results from verifyClient, handed to handleConnection for the same
  // upgrade request.
  private readonly verifiedRequests = new WeakMap<
    IncomingMessage,
    AuthResult & { startedAt: number }
  >();
  /** When a station lost its right to connect, for the sign-ins that ran at that moment. */
  private readonly closedAt = new Map<string, number>();
  private shutdown: GracefulShutdown | null = null;

  constructor(options?: Partial<OcppServerOptions>) {
    this.connectionManager = new ConnectionManager(this.logger);
    this.correlator = new MessageCorrelator(this.logger);
    this.router = new MessageRouter(this.logger);
    this.eventBus =
      options?.eventBus ??
      new InMemoryEventBus(this.logger, options?.eventPersistence, {
        // Per-frame telemetry already lands in its own queryable table
        // (ocpp_message_logs, meter_values, charging_stations.last_heartbeat)
        // via projections; archiving it again in domain_events accounted for
        // ~87% of that table's rows with no readers.
        persistDenylist: [MESSAGE_LOG_EVENT, 'ocpp.MeterValues', 'ocpp.Heartbeat'],
      });
    this.lifecycle = new MessageLifecycle(this.logger);
    this.dispatcher = new CommandDispatcher(
      this.connectionManager,
      this.correlator,
      this.logger,
      options?.sql == null ? null : new RootWatch(options.sql, this.logger),
    );
    // Each ping cycle also keeps the known-good records of the stations this
    // process holds fresh, so a connected station never ages out of them.
    this.pingMonitor = new PingMonitor(this.connectionManager, this.logger, () => {
      void this.passwordVerifier.refreshKnownGood(this.connectionManager.connectedStationDbIds());
    });
    this.linkWatch = new LinkWatch(
      this.connectionManager,
      this.logger,
      options?.linkWatchIntervalMs ?? LINK_WATCH_INTERVAL_MS,
    );
    this.sql = options?.sql ?? null;
    this.trustedProxies = parseTrustedProxies(options?.trustedProxyCidrs ?? '');
    this.fixedIdleTimeoutMs = options?.idleTimeoutMs ?? null;
    this.silentReconnectReadyMs = options?.silentReconnectReadyMs ?? SILENT_RECONNECT_READY_MS;
    this.wsCompression = options?.wsCompression ?? true;
    const limits = options?.connectionAuthLimits;
    this.authLimiter = new ConnectionAuthLimiter({
      maxConcurrent:
        limits?.maxConcurrent ?? defaultConnectionAuthConcurrency(this.sql?.options.max ?? 10),
      maxQueued: limits?.maxQueued ?? DEFAULT_CONNECTION_AUTH_MAX_QUEUED,
      maxWaitMs: limits?.maxWaitMs ?? DEFAULT_CONNECTION_AUTH_MAX_WAIT_MS,
    });
    this.passwordVerifier =
      options?.passwordVerifier ??
      new StationPasswordVerifier({ cache: new StationAuthCache(), logger: this.logger });
    this.maxPendingAuthPerIp = options?.maxPendingAuthPerIp ?? MAX_PENDING_AUTH_PER_IP;
    this.frameStats = new InboundFrameStats(this.logger);

    // Set up middleware pipeline. The per-station rate limit runs in
    // handleMessage, before any frame is logged.
    this.pipeline = new MiddlewarePipeline();
    this.pipeline.use(createDedupMiddleware());
    this.pipeline.use(logMiddleware);
    // Boot guard precedes validate: a non-booted (Pending/Rejected) station must get
    // SecurityError for any non-BootNotification CALL, even one whose payload is malformed
    // (OCPP 2.1 B01.FR.10, and the Pending-specific B02.FR.09).
    this.pipeline.use(createBootGuardMiddleware());
    this.pipeline.use(controllerOwnConnectionGuard);
    this.pipeline.use(validateMiddleware);
    this.pipeline.use(this.router.asMiddleware());

    // Register handlers
    registerHandlers(this.router);
  }

  async start(options: OcppServerOptions): Promise<void> {
    ensureIpMessageCleanup();
    // Read before the port opens: nothing waits between the first connection
    // and a started server.
    if (this.sql != null) await this.refreshPlanValues();
    const storedAuthorities = options.tls == null ? null : await this.readChargerAuthorities();
    this.wss = new WebSocketServer({
      port: options.port,
      host: options.host,
      maxPayload: 1 * 1024 * 1024,
      perMessageDeflate: ocppPerMessageDeflate(this.wsCompression),
      verifyClient: (info, callback) => {
        this.verifyClient(info.req, callback);
      },
      handleProtocols: (protocols) => selectOcppSubprotocol(protocols) ?? false,
    });

    // Wait for the WebSocket server to bind the port
    const wss = this.wss;
    await new Promise<void>((resolve, reject) => {
      wss.once('listening', resolve);
      wss.once('error', reject);
    });

    this.shutdown = new GracefulShutdown(
      this.wss,
      this.connectionManager,
      this.correlator,
      this.logger,
    );

    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });

    this.wss.on('error', (err: Error) => {
      this.logger.error({ error: err.message }, 'WebSocket server error');
    });

    // TLS server for SP2 (wss://)
    if (options.tls != null) {
      this.tlsOptions = options.tls;
      const trusted = buildTrustedAuthorities(
        options.tls.ca,
        storedAuthorities?.certificates ?? [],
      );
      this.clientCaConfigured = trusted != null;
      this.trustedAuthorities = certificateFingerprints(trusted);
      if (trusted == null) {
        this.logger.error(
          'No charger certificate authority is trusted: security profile 3 connections are refused. Create one in the CSMS, or set OCPP_TLS_CA to the authority that issues station certificates',
        );
      }
      const tlsPort = options.tls.port ?? 8443;
      const httpsServer = createHttpsServer({
        ...this.secureContextOptions(options.tls, trusted),
        requestCert: true,
        // Must be false: SP2 stations connect without a client certificate on the
        // same port, and true would drop them during the handshake. Node still
        // verifies any client certificate against `ca` and records the result in
        // socket.authorized; the auth middleware (authenticate.ts) rejects an SP3
        // station whose certificate is missing or not authorized.
        rejectUnauthorized: false,
      });
      this.httpsServer = httpsServer;

      this.wssSecure = new WebSocketServer({
        server: httpsServer,
        maxPayload: 1 * 1024 * 1024,
        perMessageDeflate: ocppPerMessageDeflate(this.wsCompression),
        verifyClient: (info, callback) => {
          this.verifyClient(info.req, callback);
        },
        handleProtocols: (protocols) => selectOcppSubprotocol(protocols) ?? false,
      });

      this.wssSecure.on('connection', (ws: WebSocket, req: IncomingMessage) => {
        this.handleConnection(ws, req);
      });

      this.wssSecure.on('error', (err: Error) => {
        this.logger.error({ error: err.message }, 'Secure WebSocket server error');
      });

      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error): void => {
          httpsServer.removeListener('error', onError);
          reject(err);
        };
        httpsServer.once('error', onError);
        httpsServer.listen(tlsPort, options.host ?? '0.0.0.0', () => {
          httpsServer.removeListener('error', onError);
          resolve();
        });
      });
      this.logger.info(
        { port: tlsPort, host: options.host ?? '0.0.0.0' },
        'OCPP TLS server started (wss://)',
      );
    }

    const serverCertificate =
      options.tls == null
        ? null
        : describeServerCertificate(options.tls.cert, options.tls.ca, rootCertificates);
    this.serverRoot =
      serverCertificate?.root == null
        ? null
        : new X509Certificate(serverCertificate.root).fingerprint256;
    this.pingMonitor.start(
      this.sql,
      null,
      options.instanceId,
      options.processConfig == null
        ? null
        : {
            ...options.processConfig,
            trustedAuthorities: this.trustedAuthorities,
            chargerAuthorities: storedAuthorities?.names ?? [],
            serverCertificate,
            servedHosts: [
              ...new Set([
                ...(options.processConfig.servedHosts ?? []),
                ...(options.tls == null ? [] : serverCertificateHosts(options.tls.cert)),
              ]),
            ],
          },
    );
    this.linkWatch.start();

    if (this.sql != null) {
      this.planValuesRefreshTimer = setInterval(() => {
        void this.refreshPlanValues();
      }, PLAN_VALUES_REFRESH_MS);
      this.planValuesRefreshTimer.unref();
    }
    if (this.sql != null) {
      this.scheduleChargerTrustReload();
    }

    this.logger.info(
      { port: options.port, host: options.host ?? '0.0.0.0' },
      'OCPP server started',
    );
  }

  /** The TLS settings of the listener with these authorities trusted for client certificates. */
  private secureContextOptions(tls: TlsOptions, trusted: string[] | null): SecureContextOptions {
    return {
      cert: tls.cert,
      key: tls.key,
      ...(trusted != null ? { ca: trusted } : {}),
      // OCPP TLS policy (tls-policy.ts): TLS 1.2 or above and the OCPP cipher suites
      // plus modern AEAD suites, the server's order first.
      minVersion: OCPP_TLS_MIN_VERSION,
      ciphers: OCPP_TLS_CIPHERS,
      honorCipherOrder: true,
    };
  }

  /** The stored charger certificate authorities; null when the database did not answer. */
  private async readChargerAuthorities(): Promise<StoredAuthorities | null> {
    if (this.sql == null) return null;
    try {
      const stored = await readStoredAuthorities(this.sql);
      this.chargerTrustRead = true;
      return stored;
    } catch (err) {
      // Recoverable: the listener keeps what it trusts, and the next minute reads again.
      this.logger.error({ err }, 'Charger certificate authorities not read');
      return null;
    }
  }

  /**
   * Reads the charger certificate authorities again and trusts them on the running TLS listener:
   * new connections use them at once, open connections stay. Then closes the open connections
   * whose certificate was revoked or whose authority is no longer trusted (safety rule S6). Runs
   * one after another; never rejects.
   */
  reloadChargerTrust(): Promise<void> {
    this.chargerTrustReload = this.chargerTrustReload
      .then(async () => {
        try {
          await this.applyChargerTrust();
        } finally {
          // Whatever the listener trusts, a proof that ended keeps no connection.
          await this.closeEndedConnections();
        }
      })
      .catch((err: unknown) => {
        this.logger.error({ err }, 'Charger certificate authorities not reloaded');
      });
    return this.chargerTrustReload;
  }

  /** The next reload: every minute, and every few seconds until the first read succeeded. */
  private scheduleChargerTrustReload(): void {
    this.chargerTrustTimer = setTimeout(
      () => {
        void this.reloadChargerTrust().then(() => {
          if (this.chargerTrustTimer != null) this.scheduleChargerTrustReload();
        });
      },
      // Without TLS there is nothing to read, only connections to look at.
      this.chargerTrustRead || this.httpsServer == null
        ? CHARGER_TRUST_REFRESH_MS
        : CHARGER_TRUST_FIRST_READ_MS,
    );
    this.chargerTrustTimer.unref();
  }

  private async applyChargerTrust(): Promise<void> {
    if (this.tlsOptions == null || this.httpsServer == null) return;
    const stored = await this.readChargerAuthorities();
    if (stored == null) return;
    const trusted = buildTrustedAuthorities(this.tlsOptions.ca, stored.certificates);
    const fingerprints = certificateFingerprints(trusted);
    if (fingerprints.join() === this.trustedAuthorities.join()) return;
    // Without an authority Node falls back to its public ones: profile 3 is refused before that.
    if (trusted == null) this.clientCaConfigured = false;
    this.httpsServer.setSecureContext(this.secureContextOptions(this.tlsOptions, trusted));
    this.clientCaConfigured = trusted != null;
    this.trustedAuthorities = fingerprints;
    this.pingMonitor.updateProcessConfig({
      trustedAuthorities: fingerprints,
      chargerAuthorities: stored.names,
    });
    this.logger.info(
      { trustedAuthorities: fingerprints },
      'Charger certificate authorities changed',
    );
  }

  /**
   * Closes the connections this process holds of which a proof has ended (`endedSessions`). The
   * sign-in refuses it from the moment that is stored; this ends what was open before, also after a
   * lost message.
   */
  private async closeEndedConnections(): Promise<void> {
    if (this.sql == null) return;
    const sessions = this.connectionManager
      .allStationIds()
      .flatMap((stationId) => this.connectionManager.get(stationId)?.session ?? []);
    for (const session of await endedSessions(this.sql, sessions)) {
      // It may have connected anew meanwhile, with proofs that count.
      if (this.connectionManager.get(session.stationId)?.session === session) {
        this.closeBlockedStation(session.stationId);
      }
    }
  }

  // Authenticate before the WebSocket upgrade so a rejected station gets an
  // HTTP status instead of an accepted upgrade followed by a close frame.
  // Stations that send Basic auth only in response to a 401 challenge could
  // not connect otherwise.
  private verifyClient(
    req: IncomingMessage,
    callback: (
      result: boolean,
      code?: number,
      message?: string,
      headers?: OutgoingHttpHeaders,
    ) => void,
  ): void {
    const remoteIp = resolveClientIp(req, this.trustedProxies) ?? 'unknown';

    // A station that offers subprotocols but none the server supports is
    // refused before any authentication work (OCTT TC_B_58 step 2: the CSMS
    // does not upgrade the connection). A request without the header still
    // connects and is treated as OCPP 2.1.
    const offered = offeredSubprotocols(req.headers['sec-websocket-protocol']);
    if (offered.size > 0 && selectOcppSubprotocol(offered) == null) {
      this.logger.warn(
        { stationId: extractStationId(req.url), remoteIp, offered: subprotocolsForLog(offered) },
        'Connection rejected: no supported OCPP subprotocol offered',
      );
      callback(false, 400, 'Unsupported Sec-WebSocket-Protocol');
      return;
    }

    // Connections over the per-IP limit are closed right after the upgrade
    // in handleConnection; skip the station lookup for them.
    if ((ipConnectionCounts.get(remoteIp) ?? 0) >= MAX_CONNECTIONS_PER_IP) {
      callback(true);
      return;
    }

    // A station whose password succeeded on this process within the cache TTL
    // is decided first: it skips the per-IP pending cap and the queue. The
    // queue protects the database pool from a reconnect wave, and other
    // traffic from a shared address (NAT, proxy) or an attack that fills the
    // queue must not hold out the stations that hold their password. The full
    // check (lookup, stored hash) still runs.
    const stationIdFromUrl = extractStationId(req.url);
    const presented = parseBasicCredentials(req.headers['authorization']);
    const knownGood =
      stationIdFromUrl != null &&
      presented?.username === stationIdFromUrl &&
      this.passwordVerifier.hasCachedSuccess(stationIdFromUrl, presented.password);

    // X-Forwarded-For counts only from a trusted proxy. Without one the
    // socket peer is the client for every limit, even when it is a proxy:
    // a header is never trust. A warning names the setting to configure.
    if (this.trustedProxies == null && req.headers['x-forwarded-for'] != null) {
      this.warnUntrustedProxy(remoteIp);
    }

    const pendingKey = clientAddressKey(remoteIp);
    const counted = !knownGood;
    const pendingCount = ipPendingAuthCounts.get(pendingKey) ?? 0;
    if (
      (counted && pendingCount >= this.maxPendingAuthPerIp) ||
      (!knownGood &&
        (ipConnectionCounts.get(remoteIp) ?? 0) + pendingCount >= MAX_CONNECTIONS_PER_IP)
    ) {
      this.logger.warn(
        { remoteIp, pending: pendingCount },
        'Per-IP pending authentication limit exceeded',
      );
      callback(false, 429, 'Too Many Requests');
      return;
    }
    if (counted) ipPendingAuthCounts.set(pendingKey, pendingCount + 1);
    const releasePending = (): void => {
      if (!counted) return;
      const count = ipPendingAuthCounts.get(pendingKey) ?? 1;
      if (count <= 1) {
        ipPendingAuthCounts.delete(pendingKey);
      } else {
        ipPendingAuthCounts.set(pendingKey, count - 1);
      }
    };

    const startedAt = Date.now();
    // A reconnect wave queues here instead of filling the database pool.
    const admit = <T>(task: () => Promise<T>): Promise<T> =>
      knownGood ? task() : this.authLimiter.run(task);
    admit(() => {
      // The station gave up while the request waited: skip the lookup.
      if (req.socket.destroyed) {
        return Promise.resolve<AuthResult>({
          authenticated: false,
          stationId: null,
          stationDbId: null,
          error: 'Connection closed while waiting for authentication',
          failure: 'unavailable',
        });
      }
      return authenticateConnection(
        req,
        this.logger,
        this.sql,
        remoteIp === 'unknown' ? null : remoteIp,
        isTlsConnection(req, this.trustedProxies),
        this.passwordVerifier,
        this.clientCaConfigured,
      );
    })
      .then((auth) => {
        releasePending();
        if (auth.authenticated && auth.stationId != null) {
          this.verifiedRequests.set(req, { ...auth, startedAt });
          callback(true);
          return;
        }
        const rejection = rejectionFor(auth);
        this.logger.warn(
          { stationId: auth.stationId, error: auth.error, status: rejection.status },
          'Connection rejected',
        );
        callback(false, rejection.status, rejection.message, rejection.headers);
      })
      .catch((err: unknown) => {
        releasePending();
        const unavailable = serviceUnavailable();
        if (err instanceof ConnectionAuthBusyError) {
          this.logAuthBusy(err);
        } else {
          this.logger.error(
            { error: err instanceof Error ? err.message : String(err) },
            'Connection authentication failed',
          );
        }
        callback(false, unavailable.status, unavailable.message, unavailable.headers);
      });
  }

  // One warning per interval with the number refused since the last one, so a
  // reconnect wave does not log a line per station.
  private logAuthBusy(err: ConnectionAuthBusyError): void {
    this.authBusySinceLog++;
    const now = Date.now();
    if (now - this.authBusyLoggedAt < AUTH_BUSY_LOG_INTERVAL_MS) return;
    this.logger.warn(
      { ...this.authLimiter.stats(), reason: err.reason, refused: this.authBusySinceLog },
      'Connection authentication busy: refused station connections with 503',
    );
    this.authBusyLoggedAt = now;
    this.authBusySinceLog = 0;
  }

  /** Connection authentications running, queued, and refused (health endpoint). */
  getConnectionAuthStats(): ConnectionAuthStats {
    return this.authLimiter.stats();
  }

  /** Inbound frames dropped, refused or not logged since start, by reason. */
  private warnUntrustedProxy(peer: string): void {
    if (this.untrustedProxyWarned.has(peer)) return;
    if (this.untrustedProxyWarned.size >= 1000) this.untrustedProxyWarned.clear();
    this.untrustedProxyWarned.add(peer);
    this.logger.error(
      { peer },
      'Connection carries X-Forwarded-For but OCPP_TRUSTED_PROXY_CIDRS is empty: the peer address counts for every station behind it; set OCPP_TRUSTED_PROXY_CIDRS to the proxy addresses',
    );
  }

  getInboundFrameStats(): Record<string, number> {
    return this.frameStats.snapshot();
  }

  /** Shares known-good station credentials across processes (start.ts). */
  useKnownGoodStore(store: KnownGoodStore, key: Buffer): void {
    this.passwordVerifier.useKnownGoodStore(store, key);
  }

  /** Shares the station check budget and slow check across processes (start.ts). */
  useStationAttemptStore(store: StationAttemptStore): void {
    this.passwordVerifier.useStationAttemptStore(store);
  }

  /** Cached station password checks and argon2 computations running and queued. */
  getStationPasswordStats(): StationPasswordVerifierStats {
    return this.passwordVerifier.stats();
  }

  /**
   * Evicts a station's cached password check in this process when the API
   * publishes a station auth invalidation (password or security profile
   * changed). The cache entry also binds the stored hash, so a lost message
   * never lets an old password through; this evicts the entry at once.
   * A station disconnect (the station was blocked) closes the connection this
   * process holds; the connection authentication refuses its reconnect.
   */
  subscribeStationAuthInvalidation(pubsub: PubSubClient): Promise<Subscription> {
    return pubsub.subscribe(CACHE_INVALIDATE_CHANNEL, (payload: string) => {
      const message = tryParseJson(payload);
      const stationDbId = parseStationAuthInvalidation(message);
      if (stationDbId != null) {
        this.passwordVerifier.invalidate(stationDbId);
        this.logger.debug({ stationDbId }, 'Station auth cache entry invalidated');
        return;
      }
      const blockedStationId = parseStationDisconnect(message);
      if (blockedStationId != null) {
        this.closeBlockedStation(blockedStationId);
        return;
      }
      if (isChargerTrustMessage(message)) {
        void this.reloadChargerTrust();
        return;
      }
      const planStationId = parseStationDataPlanInvalidation(message);
      if (planStationId != null) void this.reloadStationDataPlan(planStationId);
    });
  }

  /**
   * Closes the connection of a station that may no longer hold it (blocked, deleted or no member
   * of its Local Controller now) when this process has it (1008, policy violation).
   */
  closeBlockedStation(stationId: string): void {
    const now = Date.now();
    for (const [id, at] of this.closedAt) {
      if (now - at <= SIGN_IN_MAX_MS) break;
      this.closedAt.delete(id);
    }
    this.closedAt.delete(stationId);
    this.closedAt.set(stationId, now);
    const connection = this.connectionManager.get(stationId);
    if (connection == null) return;
    this.logger.info({ stationId }, 'Closing the connection of a station that may not hold it now');
    connection.ws.close(1008, 'Connection no longer allowed');
  }

  // The CSMS sends a station queued commands and screen messages only once it
  // may: after a BootNotification it answered Accepted, or, for a station that
  // reconnected without rebooting (no BootNotification), after its first other
  // message, or after a short silence (watchSilentReconnect). Before that the
  // station answers every CSMS call with SecurityError.
  private announceReady(session: SessionState, action: string | null): void {
    if (session.readyAnnounced) return;
    const bootAccepted = session.bootStatus === 'Accepted';
    const reconnectedWithoutBoot = session.bootStatus === null && action !== 'BootNotification';
    if (!bootAccepted && !reconnectedWithoutBoot) return;
    session.readyAnnounced = true;
    void this.eventBus.publish({
      eventType: 'station.Ready',
      aggregateType: 'ChargingStation',
      aggregateId: session.stationId,
      payload: {
        stationId: session.stationId,
        stationDbId: session.stationDbId,
        ocppProtocol: session.ocppProtocol,
        // The station booted (it may have lost its display messages), not a
        // reconnect without a reboot.
        afterBoot: bootAccepted,
        connectedAt: session.connectedAt.toISOString(),
      },
    });
  }

  // Every boot the CSMS answered Accepted, also a second one or one after other
  // messages of the connection (station.Ready comes once per connection): from
  // here on the station takes commands, and it may have lost its configuration.
  private announceBootAccepted(session: SessionState): void {
    if (session.bootStatus !== 'Accepted') return;
    void this.eventBus.publish({
      eventType: 'station.BootAccepted',
      aggregateType: 'ChargingStation',
      aggregateId: session.stationId,
      payload: {
        stationId: session.stationId,
        stationDbId: session.stationDbId,
        connectedAt: session.connectedAt.toISOString(),
      },
    });
  }

  /**
   * A station that reconnects without a reboot need not send anything (OCPP 2.1 B04) until its
   * next heartbeat, up to 15 minutes later. A station that rebooted sends its BootNotification at
   * once, so one that stays silent for a moment did not: it gets what waits for it.
   */
  private watchSilentReconnect(ws: WebSocket, session: SessionState): void {
    const timer = setTimeout(() => {
      this.announceReady(session, null);
    }, this.silentReconnectReadyMs);
    timer.unref();
    ws.on('close', () => {
      clearTimeout(timer);
    });
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const remoteIp = resolveClientIp(req, this.trustedProxies) ?? 'unknown';

    // Per-IP connection limit
    const currentCount = ipConnectionCounts.get(remoteIp) ?? 0;
    if (currentCount >= MAX_CONNECTIONS_PER_IP) {
      this.logger.warn({ remoteIp, count: currentCount }, 'Per-IP connection limit exceeded');
      ws.close(1008, 'Too many connections from this IP');
      return;
    }
    ipConnectionCounts.set(remoteIp, currentCount + 1);
    let socketClosed = false;
    ws.on('close', () => {
      socketClosed = true;
      clearTimeout(idleTimer);
      if (connectionSession != null) this.rearmIdle.delete(connectionSession);
      const count = ipConnectionCounts.get(remoteIp) ?? 1;
      if (count <= 1) {
        ipConnectionCounts.delete(remoteIp);
      } else {
        ipConnectionCounts.set(remoteIp, count - 1);
      }
    });

    // Any OCPP message or WebSocket ping/pong restarts the idle timer, whose
    // length follows the heartbeat of the station's data plan. The ping
    // monitor pings a station once its plan's CSMS ping interval passes
    // without a frame, so live connections answer.
    const closeIdle = (): void => {
      this.logger.info({ remoteIp }, 'Closing idle WebSocket connection');
      ws.close(1000, 'Idle timeout');
    };
    let connectionSession: SessionState | null = null;
    const idleMsNow = (): number => this.idleTimeoutFor(connectionSession);
    let armedIdleMs = idleMsNow();
    let idleTimer = setTimeout(closeIdle, armedIdleMs);
    // Re-arms the idle timer at the plan's timeout, counting from now.
    const rearmIdleTimer = (): void => {
      // A plan read that resolves after the close must not start a timer.
      if (socketClosed) return;
      const wanted = idleMsNow();
      if (armedIdleMs === wanted) {
        idleTimer.refresh();
        return;
      }
      clearTimeout(idleTimer);
      armedIdleMs = wanted;
      idleTimer = setTimeout(closeIdle, armedIdleMs);
    };
    // Every frame from the station.
    const restartIdleTimer = (): void => {
      if (connectionSession != null) connectionSession.lastInboundAt = new Date();
      rearmIdleTimer();
    };
    ws.on('ping', restartIdleTimer);
    ws.on('pong', restartIdleTimer);

    const auth = this.verifiedRequests.get(req);
    this.verifiedRequests.delete(req);
    if (auth?.stationId == null) {
      // verifyClient stores a result for every accepted upgrade under the limit.
      this.logger.error({ remoteIp }, 'Upgraded connection without authentication result');
      ws.close(1011, 'Authentication failed');
      return;
    }

    const stationId = auth.stationId;
    const session = createSessionState(stationId, ws.protocol || 'ocpp2.1');
    session.authenticated = true;
    connectionSession = session;
    // Re-arm the plan's idle timer whenever the session's plan is (re)read.
    this.rearmIdle.set(session, rearmIdleTimer);
    // A station awaiting operator approval gets SecurityError for every CALL
    // but BootNotification until a BootNotification is Accepted, even when it
    // never sends one (boot-guard.ts).
    // So does one with an ended certificate that an operator allowed (A00.FR.429): it may renew it,
    // nothing else.
    if (auth.awaitingApproval === true || auth.clientCertificate?.expired === true) {
      session.bootStatus = 'Pending';
    }
    if (auth.queue != null) session.queue = auth.queue;
    if (auth.securityProfile != null) session.securityProfile = auth.securityProfile;
    takeProofs(session, auth);
    if (auth.localController === true) session.localController = true;
    if (auth.localController === true || auth.localControllerMember === true) {
      session.linkWatch = true;
    }
    if (auth.stationDbId != null) {
      session.stationDbId = auth.stationDbId;
    }
    this.connectionManager.add(stationId, ws, session);
    // Closed while this sign-in ran, before there was a connection to close.
    if ((this.closedAt.get(stationId) ?? 0) >= auth.startedAt) this.closeBlockedStation(stationId);
    this.watchSilentReconnect(ws, session);

    // The station's data plan sets its ping, idle and heartbeat timeouts.
    // Fallback for when auth did not resolve DB ID (e.g. no sql connection).
    void this.loadSessionPlan(stationId, session);

    void this.eventBus.publish({
      eventType: 'station.Connected',
      aggregateType: 'ChargingStation',
      aggregateId: stationId,
      payload: {
        stationId,
        stationDbId: session.stationDbId,
        ocppProtocol: ws.protocol || null,
        remoteAddress: remoteIp,
        endpointUrl: stationEndpointUrl(req, isTlsConnection(req, this.trustedProxies)),
        securityProfile: auth.securityProfile ?? null,
        clientCertificateId: auth.clientCertificate?.id ?? null,
        // TLS that a load balancer ended is not this process's: the station checked another
        // certificate, and its client certificate never arrives here.
        directTls: 'encrypted' in req.socket && req.socket.encrypted === true,
        // The root by which the station trusted that certificate.
        serverRoot: this.serverRoot,
        throughController: throughLocalController(req.headers.via),
        // LC.083: a member opened with its Local Controller's certificate.
        ...(auth.viaLocalControllerId != null
          ? { viaLocalControllerId: auth.viaLocalControllerId }
          : {}),
      },
    });

    // Proof that the certificate works: the run that installed it waits for this.
    const certificate = auth.clientCertificate;
    if (certificate?.use != null) {
      void this.eventBus.publish({
        eventType: 'certificate.Used',
        aggregateType: 'ChargingStation',
        aggregateId: stationId,
        payload: {
          stationDbId: session.stationDbId,
          certificateId: certificate.id,
          firstUse: certificate.use === 'first',
        },
      });
    }

    this.pingMonitor.writeNow();

    ws.on('message', (data: Buffer) => {
      restartIdleTimer();
      // Per-IP message rate limit
      const now = Date.now();
      let ipCounter = ipMessageCounters.get(remoteIp);
      if (ipCounter == null || now - ipCounter.windowStart >= IP_MESSAGE_WINDOW_MS) {
        ipCounter = { count: 0, windowStart: now };
        ipMessageCounters.set(remoteIp, ipCounter);
      }
      ipCounter.count++;
      if (ipCounter.count > MAX_MESSAGES_PER_IP_PER_SECOND) {
        this.logger.warn(
          { remoteIp, count: ipCounter.count },
          'Per-IP message rate limit exceeded',
        );
        ws.close(1008, 'Message rate limit exceeded');
        return;
      }

      this.handleMessage(ws, session, data.toString('utf-8')).catch((err: unknown) => {
        this.logger.error(
          { stationId, error: err instanceof Error ? err.message : String(err) },
          'Inbound message handling failed',
        );
      });
    });

    ws.on('close', () => {
      this.correlator.clearPending(session);
      // A connection replaced by a newer one is not a disconnect.
      if (!this.connectionManager.remove(stationId, ws)) return;
      // A socket closed by stop() is not a station failure: the projection
      // still records the disconnect but sends no fault notices.
      const serverShutdown = this.shutdown?.isShuttingDown() === true;
      void this.eventBus.publish({
        eventType: 'station.Disconnected',
        aggregateType: 'ChargingStation',
        aggregateId: stationId,
        payload: {
          stationId,
          remoteAddress: remoteIp,
          ...(serverShutdown ? { reason: SERVER_SHUTDOWN_DISCONNECT_REASON } : {}),
        },
      });

      this.pingMonitor.writeNow();
    });

    ws.on('pong', () => {
      this.pingMonitor.recordPong(stationId, ws);
    });

    ws.on('error', (err: Error) => {
      this.logger.error({ stationId, error: err.message }, 'WebSocket error');
      ws.close(1011, 'WebSocket error');
    });
  }

  /** The idle timeout of a connection: fixed (tests), else from its plan's heartbeat. */
  private idleTimeoutFor(session: SessionState | null): number {
    if (this.fixedIdleTimeoutMs != null) return this.fixedIdleTimeoutMs;
    const plan = session?.dataPlan ?? 'wifi_or_wired';
    return idleTimeoutForHeartbeat(this.planValues[plan].heartbeatInterval);
  }

  // The idle timer re-arm of each held connection, so a plan change applies at once.
  private readonly rearmIdle = new WeakMap<SessionState, () => void>();

  private async refreshPlanValues(): Promise<void> {
    const next = { ...this.planValues };
    for (const plan of DATA_PLANS) next[plan] = await getDataPlanValues(plan);
    this.planValues = next;
    this.pingMonitor.setPlanValues(next);
  }

  /** Values of both data plans in use (tests and diagnostics). */
  getPlanValues(): Readonly<Record<DataPlan, DataPlanValues>> {
    return this.planValues;
  }

  private async loadSessionPlan(stationId: string, session: SessionState): Promise<void> {
    if (session.stationDbId == null) await this.resolveStationDbId(stationId, session);
    if (session.stationDbId == null) return;
    await refreshSessionDataPlan(session);
    this.rearmIdle.get(session)?.();
  }

  /**
   * A station's data plan changed (API publish on cache_invalidate): the pod
   * holding its connection reads the plan again and re-arms the idle timer.
   * The ping and heartbeat checks read the session's plan at each cycle.
   */
  async reloadStationDataPlan(stationId: string): Promise<void> {
    const connection = this.connectionManager.get(stationId);
    if (connection == null) return;
    await refreshSessionDataPlan(connection.session);
    this.rearmIdle.get(connection.session)?.();
    this.logger.debug(
      { stationId, dataPlan: connection.session.dataPlan },
      'Station data plan reloaded',
    );
  }

  private async resolveStationDbId(stationId: string, session: SessionState): Promise<void> {
    if (this.sql == null) return;
    try {
      const rows = await this.sql`SELECT id FROM charging_stations WHERE station_id = ${stationId}`;
      const row = rows[0];
      if (row != null) {
        session.stationDbId = row.id as string;
      }
    } catch (err: unknown) {
      this.logger.warn(
        { stationId, error: err instanceof Error ? err.message : String(err) },
        'Failed to resolve station DB ID',
      );
    }
  }

  private async handleMessage(ws: WebSocket, session: SessionState, raw: string): Promise<void> {
    // Every frame counts against the station's rate limit before it is logged.
    const rate = consumeStationMessage(session.stationId, undefined, Buffer.byteLength(raw));
    const frame = parseInboundFrame(raw, session.ocppProtocol);

    if (frame.kind === 'drop') {
      this.frameStats.record(session.stationId, frame.reason);
      return;
    }

    if (frame.kind === 'refuse') {
      this.frameStats.record(session.stationId, frame.reason);
      this.sendCallError(ws, session, {
        messageId: frame.messageId,
        action: null,
        errorCode: frame.errorCode,
        errorDescription: frame.description,
        tracked: false,
        log: rate.allowed,
      });
      return;
    }

    if (frame.kind === 'response') {
      this.handleResponse(session, frame.message, rate.allowed);
      return;
    }

    const { messageId, action, payload } = frame;
    // An OCPP 2.1 SEND runs like a CALL and is never answered.
    const answered = frame.kind === 'call';

    if (!rate.allowed) {
      // Answered but not logged, so a flooding station cannot fill the log.
      this.frameStats.record(session.stationId, 'rate_limited');
      if (!answered) return;
      this.sendCallError(ws, session, {
        messageId,
        action,
        errorCode: OcppErrorCode.GenericError,
        errorDescription: 'Rate limit exceeded',
        tracked: false,
        log: false,
      });
      return;
    }

    this.lifecycle.received(messageId, session.stationId, action);

    // OCPP 2.1 G02.FR.04 and OCPP 1.6 section 4.6 both require the CSMS to
    // assume availability of a station whenever any message has been received
    // from it: a station MAY skip the Heartbeat if another PDU was sent in
    // the interval. Reset the liveness clock on every inbound CALL so
    // PingMonitor.checkHeartbeats() doesn't close connections on stations
    // that are actively sending MeterValues, StatusNotifications, etc.
    session.lastHeartbeat = new Date();

    // Log inbound CALL from station (bounded, message-log.ts)
    const logged = publishMessageLog(this.eventBus, {
      stationId: session.stationId,
      stationDbId: session.stationDbId,
      direction: 'inbound',
      messageType: answered ? MESSAGE_TYPE_CALL : MESSAGE_TYPE_SEND,
      messageId,
      action,
      payload,
    });
    if (!logged) this.frameStats.record(session.stationId, 'log_dropped');

    const ctx: HandlerContext = {
      stationId: session.stationId,
      stationDbId: session.stationDbId,
      session,
      protocolVersion: session.ocppProtocol,
      messageId,
      action,
      payload,
      logger: this.logger,
      eventBus: this.eventBus,
      correlator: this.correlator,
      dispatcher: this.dispatcher,
    };

    try {
      this.lifecycle.processing(messageId);
      await this.pipeline.execute(ctx);
    } catch (err: unknown) {
      if (!answered) {
        this.frameStats.record(session.stationId, 'send_failed');
        this.lifecycle.errored(messageId, OcppErrorCode.InternalError);
        this.logger.warn(
          { stationId: session.stationId, action, err },
          'Station SEND message not processed; it is never answered',
        );
        return;
      }
      if (err instanceof OcppError) {
        this.sendCallError(ws, session, {
          messageId,
          action,
          errorCode: err.errorCode,
          errorDescription: err.errorDescription,
          errorDetails: err.errorDetails,
          tracked: true,
          log: true,
        });
      } else {
        this.logger.error(
          { messageId, action, error: err instanceof Error ? err.message : String(err) },
          'Unhandled error in message processing',
        );
        this.sendCallError(ws, session, {
          messageId,
          action,
          errorCode: OcppErrorCode.InternalError,
          errorDescription: 'Internal server error',
          tracked: true,
          log: true,
        });
      }
      return;
    }

    if (!answered) {
      this.lifecycle.responded(messageId);
      return;
    }

    if (ctx.response != null) {
      const result = createCallResult(messageId, ctx.response);
      ws.send(JSON.stringify(result));
      this.lifecycle.responded(messageId);
      this.announceReady(session, action);
      if (action === 'BootNotification') this.announceBootAccepted(session);

      // Log outbound CALLRESULT to station
      publishMessageLog(this.eventBus, {
        stationId: session.stationId,
        stationDbId: session.stationDbId,
        direction: 'outbound',
        messageType: MESSAGE_TYPE_CALLRESULT,
        messageId,
        action,
        payload: ctx.response,
      });
    }
  }

  // A CALLRESULT or CALLERROR answering one of this server's CALLs. Only a
  // response to a pending CALL is logged. One for an unknown or timed-out
  // message id is counted instead, so a station cannot fill the log with them.
  private handleResponse(
    session: SessionState,
    message: CallResult | CallError,
    withinRateLimit: boolean,
  ): void {
    // The station is alive: it responded. Update the liveness clock so
    // PingMonitor.checkHeartbeats() doesn't disconnect stations that
    // are actively responding to CSMS-initiated commands.
    session.lastHeartbeat = new Date();
    const messageId = message[1];
    const pending = session.pendingMessages.get(messageId);
    if (pending == null) {
      this.frameStats.record(session.stationId, 'unknown_response');
      return;
    }
    if (!withinRateLimit) {
      // Still delivered to the waiting command, only not logged.
      this.frameStats.record(session.stationId, 'rate_limited');
    } else if (isCallResult(message)) {
      // The one log row of the reply, under the action of its CALL (a
      // CALLRESULT names none).
      const logged = publishMessageLog(this.eventBus, {
        stationId: session.stationId,
        stationDbId: session.stationDbId,
        direction: 'inbound',
        messageType: MESSAGE_TYPE_CALLRESULT,
        messageId,
        action: pending.action,
        payload: message[2],
      });
      if (!logged) this.frameStats.record(session.stationId, 'log_dropped');
    } else {
      const logged = publishMessageLog(this.eventBus, {
        stationId: session.stationId,
        stationDbId: session.stationDbId,
        direction: 'inbound',
        messageType: MESSAGE_TYPE_CALLERROR,
        messageId,
        action: pending.action,
        errorCode: message[2],
        errorDescription: message[3],
      });
      if (!logged) this.frameStats.record(session.stationId, 'log_dropped');
    }
    this.correlator.handleResponse(session, message);
  }

  // Sends a CALLERROR with the error code of the connection's OCPP version
  // (OCPP-J 1.6 names some codes differently) and logs it when asked.
  private sendCallError(
    ws: WebSocket,
    session: SessionState,
    error: {
      messageId: string;
      action: string | null;
      errorCode: string;
      errorDescription: string;
      errorDetails?: Record<string, unknown>;
      /** The CALL went through MessageLifecycle.received. */
      tracked: boolean;
      log: boolean;
    },
  ): void {
    const errorCode = errorCodeForProtocol(error.errorCode, session.ocppProtocol);
    ws.send(
      JSON.stringify(
        createCallError(error.messageId, errorCode, error.errorDescription, error.errorDetails),
      ),
    );
    if (error.tracked) this.lifecycle.errored(error.messageId, errorCode);
    if (!error.log) return;
    publishMessageLog(this.eventBus, {
      stationId: session.stationId,
      stationDbId: session.stationDbId,
      direction: 'outbound',
      messageType: MESSAGE_TYPE_CALLERROR,
      messageId: error.messageId,
      action: error.action,
      errorCode,
      errorDescription: error.errorDescription,
    });
  }

  getEventBus(): EventBus {
    return this.eventBus;
  }

  getConnectionManager(): ConnectionManager {
    return this.connectionManager;
  }

  getCorrelator(): MessageCorrelator {
    return this.correlator;
  }

  getRouter(): MessageRouter {
    return this.router;
  }

  getDispatcher(): CommandDispatcher {
    return this.dispatcher;
  }

  getLifecycle(): MessageLifecycle {
    return this.lifecycle;
  }

  getPingMonitor(): PingMonitor {
    return this.pingMonitor;
  }

  getLogger(): Logger {
    return this.logger;
  }

  async stop(): Promise<void> {
    if (ipMessageCleanupTimer != null) {
      clearInterval(ipMessageCleanupTimer);
      ipMessageCleanupTimer = null;
    }
    if (this.planValuesRefreshTimer != null) {
      clearInterval(this.planValuesRefreshTimer);
      this.planValuesRefreshTimer = null;
    }
    if (this.chargerTrustTimer != null) {
      clearTimeout(this.chargerTrustTimer);
      this.chargerTrustTimer = null;
    }
    await this.chargerTrustReload;
    this.linkWatch.stop();
    await this.pingMonitor.stop();
    // The counts of the aggregated failed-connection rows.
    await flushConnectionFailureLogs();
    // Stop accepting TLS connections now, but await the close only after the
    // station sockets are closed: ws emits 'close' for a server built on an
    // external HTTPS server only once its last client is gone, so awaiting it
    // first waited for as long as any TLS station stayed connected.
    const secure = this.wssSecure;
    const https = this.httpsServer;
    const secureClosed =
      secure == null
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            secure.close(() => {
              resolve();
            });
          });
    const httpsClosed =
      https == null
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            https.close(() => {
              resolve();
            });
          });
    if (this.shutdown != null) {
      await this.shutdown.shutdown();
    }
    // GracefulShutdown closed (or terminated) every station socket. A TLS
    // socket never registered as a station, and plain HTTPS connections, would
    // still hold the servers open.
    if (secure != null) {
      for (const client of secure.clients) {
        client.terminate();
      }
    }
    https?.closeAllConnections();
    await Promise.all([secureClosed, httpsClosed]);
    // Closing the sockets published station.Disconnected for each station.
    // Wait for those projections (and anything still queued) before the
    // caller ends the database client they write through.
    const drained = await this.eventBus.drain(EVENT_DRAIN_TIMEOUT_MS);
    if (!drained) {
      this.logger.warn(
        { timeoutMs: EVENT_DRAIN_TIMEOUT_MS },
        'Event handlers still running at shutdown; closing anyway',
      );
    }
  }
}
