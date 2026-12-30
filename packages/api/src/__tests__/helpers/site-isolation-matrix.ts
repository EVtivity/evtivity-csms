// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Site isolation matrix: every operator route (`/v1`, not `/v1/portal`) is
 * either an entry of SITE_ISOLATION_MATRIX, tested against the real database
 * by `__integration__/99-site-isolation-matrix.integration.test.ts`, or an
 * entry of SITE_ISOLATION_ALLOWLIST with the reason it holds no site data.
 * The coverage guard (`site-isolation-coverage.test.ts`) fails when a route
 * is in neither, so a new route must be classified.
 *
 * Kinds:
 * - scoped: a request on another site's (or an unsited) resource. A
 *   site-restricted actor with the route permission gets 404 with
 *   `expectCode` (403 without the permission), and the other site's rows are
 *   unchanged after a write. Every write also has a positive control: the
 *   same request by an admin of site A on A's own resource passes the site
 *   check (`control`), so a refusal proves the site check and not an
 *   earlier validation error. `mixed` sends A's parent with B's child ids.
 * - list: a list or aggregate. A restricted actor gets 200 and no id, numeric
 *   id or name of the other site's (or unsited) resources appears in the
 *   body, while the all-site admin sees B's (and with `unsited` the unsited
 *   station's) data. `counts` asserts A-only totals.
 * - company: a company-wide feature. A restricted actor gets 404 with
 *   `expectCode`, the all-site admin succeeds (writes in the control phase).
 *
 * An entry whose expectation fails until a pending product fix lands carries
 * the review item number in a comment (`REVIEW2 #n`).
 */

export type MatrixMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** The seeded resources of one site (or of the unsited station). */
export interface SiteFixture {
  site: string;
  siteName: string;
  station: string;
  /** The station's SIM, with an open confirmed attachment to the station. */
  sim: string;
  /** A simulated payment terminal paired station-wide to the site's station. */
  paymentTerminal: string;
  /** A captured payment of that terminal, stamped with the site. */
  terminalTransaction: string;
  /** That attachment. */
  simAttachment: number;
  ocpp: string;
  evse: number;
  connector: number;
  session: string;
  /** A session at the site's station with a pre-authorized payment. */
  preAuthSession: string;
  transactionId: string;
  payment: number;
  reservation: string;
  /** The OCPP reservation id of `reservation`. */
  reservationOcppId: number;
  feePayment: number;
  invoice: string;
  report: string;
  schedule: string;
  panel: string;
  circuit: string;
  load: string;
  /** A rated service transformer of the site (linked to no panel). */
  transformer: string;
  /** A registered local controller of the site (charging_stations row of kind local_controller). */
  localController: string;
  /** A battery of the site with api telemetry. */
  energyAsset: string;
  csr: number;
  csr2: number;
  cdr: string;
  supportCase: string;
  message: number;
  attachment: number;
  configTemplate: string;
  configPush: string;
  /** A running certificate batch with one charger of the site, which is done. */
  certificateBatch: string;
  /** A draft firmware campaign at the site. */
  campaign: string;
  /** An active firmware campaign at the site, for the cancel route. */
  activeCampaign: string;
  /** A draft firmware campaign at the site with no station rows yet, for the start control. */
  startCampaign: string;
  profileTemplate: string;
  profilePush: string;
  maintenance: string;
  downtime: string;
  image: number;
  /** A floor plan picture of the site's layout design (`site_layout_floor_plans.id`). */
  floorPlan: string;
  display: number;
  ratePeriod: number;
  monitor: number;
  alert: number;
  user: string;
  fleetReservation: string;
  localAuthEntry: number;
  /** A pending insight action (stop the station's session), its insight and its argsHash. */
  aiProposal: string;
  actionInsight: string;
  aiProposalHash: string;
  /** A second pending insight action and its insight, for the reject route. */
  aiProposal2: string;
  actionInsight2: string;
  /** An active automatic insight of the site's station. */
  insight: string;
  /** A reservation insight of the site's reservation. */
  reservationInsight: string;
  /** A weekly departure schedule of the fleet vehicle at the site. */
  departureSchedule: string;
  /** A scheduled one-off departure of the fleet vehicle at the site. */
  departure: string;
}

/** Company-wide fixtures shared by both sites. */
export interface MatrixWorld {
  A: SiteFixture;
  B: SiteFixture;
  /**
   * The unsited station: station fields, CSRs, CDR and support case (message,
   * attachment) are its own, the rest are B's.
   */
  U: SiteFixture;
  driver: string;
  /** A second driver, member of no fleet. */
  driver2: string;
  token: string;
  /** A fleet of its own, holding `fleetCard`: the site-restricted card write cases. */
  cardFleet: string;
  /** An RFID card of `cardFleet` no member holds. */
  fleetCard: string;
  /** Fleet with stations at A, B and the unsited station, billing details set. */
  fleet: string;
  /** Fleet with a pricing group: membership writes need all-site access. */
  pricedFleet: string;
  pricingGroup: string;
  tariff: string;
  partner: string;
  tariffMapping: number;
  alertRule: number;
  holiday: number;
  /** A role id for user creation. */
  role: string;
  /** A Plug and Charge trust store CA certificate. */
  caCertificate: number;
  /** Yesterday in the system timezone, the day of the newest snapshot rows. */
  snapshotDay: string;
  /** A SIM with no attachment: company-wide, all-site users only. */
  simUnattached: string;
  /** A vehicle of `driver`, a member of `fleet`: the vehicle of the departure fixtures. */
  vehicle: string;
  /** A received payment of 1000 cents with one allocation of 400 to `paymentInvoice`. */
  receivedPayment: string;
  /** That allocation. */
  paymentAllocation: number;
  /** An issued company-wide invoice of `driver` that `receivedPayment` partly pays. */
  paymentInvoice: string;
  /**
   * What the fleet actors read (a fleet user assigned `fleet`, and one with no
   * fleet). The matrix integration test seeds it after the site cases, since
   * its sessions would change their counts.
   */
  fleetScope?: FleetScopeFixture;
}

/** The rows of `fleet` and of a second fleet the fleet user cases read. */
export interface FleetScopeFixture {
  /** A fleet no fleet actor is assigned to, with its own card, invoice and session. */
  otherFleet: string;
  /** A card of `fleet` given to `driver`, its value, and a second card the delete removes. */
  card: string;
  cardValue: string;
  spareCard: string;
  /** A card of the other fleet and its value. */
  otherCard: string;
  otherCardValue: string;
  /** A fleet invoice of `fleet`, a member invoice of it (to `driver`), the other fleet's invoice. */
  invoice: string;
  memberInvoice: string;
  otherInvoice: string;
  /**
   * Sessions at site A: billed to `fleet` on account last month (in the
   * invoice preview), billed to `fleet` with a payment record, billed to a
   * member, billed to the other fleet.
   */
  session: string;
  paidSession: string;
  memberSession: string;
  otherSession: string;
  /**
   * Values no fleet route answers a fleet user: the member's email and
   * phone, the vehicle VIN and EVCCID (a MAC address), the session
   * transaction ids, the provider payment id, the member invoice number.
   */
  secretValues: string[];
  /**
   * API keys of the fleet user, set once the fleet actors exist: one the
   * update narrows, a pool the revoke takes one from per request, and a key
   * of another user the fleet user never reaches.
   */
  apiKeys?: { patch: number; revoke: number[]; otherUser: number };
}

type UrlFn = (f: SiteFixture, w: MatrixWorld) => string;
type BodyFn = (f: SiteFixture, w: MatrixWorld) => unknown;

let inviteSeq = 0;

/** What a control setup may create, from the integration test's helpers. */
export interface ControlSetupTools {
  extraStation(siteId: string, label: string): Promise<{ id: string; ocpp: string }>;
  /** A pending, unexpired invitation of the fleet with this id (reopened when it exists). */
  pendingFleetInvitation(fleetId: string, invitationId: string): Promise<void>;
  removeFleetDrivers(fleetId: string): Promise<void>;
}

/**
 * The positive control of a write. Scoped: an admin of site A on A's resource
 * (`url(w.A)`, `body(w.A)`). Company: the all-site admin. Default: any 2xx.
 * A control that cannot succeed in the test database (no connected station,
 * no payment provider, no S3) states the status and code it gets after the
 * site check, and why.
 */
export interface ControlSpec {
  status?: number;
  code?: string;
  reason?: string;
  url?: UrlFn;
  body?: BodyFn;
  /** Runs later in the control phase (deletes run last, deepest path first). */
  order?: number;
  /**
   * Creates the rows the control needs itself, before its request, so it
   * passes whether or not earlier controls ran (a filtered run).
   */
  setup?: (f: SiteFixture, w: MatrixWorld, tools: ControlSetupTools) => Promise<void>;
}

/**
 * A's parent resource with another site's child ids: refused with `status`
 * (default 404) and `code`, or a 2xx that ignores the foreign ids; B's rows
 * are unchanged either way.
 */
export interface MixedSpec {
  url: (a: SiteFixture, f: SiteFixture, w: MatrixWorld) => string;
  body?: (a: SiteFixture, f: SiteFixture, w: MatrixWorld) => unknown;
  code?: string;
  status?: number;
}

/** A number in the response at `path` (dots, `length` of an array). */
export interface CountCheck {
  path: string;
  /** The all-site admin's value: A, B and the unsited station. */
  all: number;
  /** A site-A actor's value. */
  a: number;
  /** The no-site actor's value (default 0). */
  none?: number;
}

interface BaseEntry {
  method: MatrixMethod;
  /** Registered path relative to /v1. A trailing '*' covers a route family. */
  path: string;
  /** The route permission: an actor without it gets 403. */
  perm: string;
  /** Concrete URL relative to /v1. `f` is the foreign fixture (B or U). */
  url: UrlFn;
  body?: BodyFn;
}

export interface ScopedEntry extends BaseEntry {
  kind: 'scoped';
  /** The code of the site check's refusal. */
  expectCode: string;
  /** Also run against the unsited station. */
  unsited?: boolean;
  /** Expected status for a restricted actor holding the permission (default 404). */
  status?: number;
  /** Text the refusal body contains (a 200 with per-row errors). */
  expectText?: (f: SiteFixture) => string;
  /**
   * With `expectText`: the text the refusal of the actor without a site
   * contains (it is refused at its own site before `f` is reached). Without
   * it, that actor's refusal must carry `expectCode`.
   */
  noSitesText?: (f: SiteFixture, w: MatrixWorld) => string;
  /** Expected status of the all-site admin's fixture check of a GET (default 200). */
  adminStatus?: number;
  control?: ControlSpec;
  mixed?: MixedSpec[];
}

export interface ListEntry extends BaseEntry {
  kind: 'list';
  method: 'GET';
  /** The all-site admin also sees the unsited station's data. */
  unsited?: boolean;
  /** A-only totals: the admin sees more, restricted actors only A. */
  counts?: CountCheck[];
  /** Property names restricted actors must not receive. */
  hidden?: string[];
  /** The route takes no `limit` query parameter. */
  noLimit?: boolean;
  /**
   * The exact title of the dedicated case in the matrix integration test
   * that proves the filter, for a route whose response cannot show B's rows
   * to the all-site admin. A title that does not exist fails the run.
   */
  provenBy?: string;
}

export interface CompanyEntry extends BaseEntry {
  kind: 'company';
  /** The code of the all-site guard's refusal. */
  expectCode: string;
  /** Status of the refusal (default 404). */
  status?: number;
  /** Expected status of the all-site admin's GET (default 200). */
  adminStatus?: number;
  control?: ControlSpec;
}

export type MatrixEntry = ScopedEntry | ListEntry | CompanyEntry;

export interface AllowlistEntry {
  method: MatrixMethod;
  path: string;
  reason: string;
}

/** The request of a test station and the certificate made from it (one key, valid to 2081). */
export const TEST_CSR_PEM =
  '-----BEGIN CERTIFICATE REQUEST-----\nMIHOMHYCAQAwFDESMBAGA1UEAwwJQ1MtTUFUUklYMFkwEwYHKoZIzj0CAQYIKoZI\nzj0DAQcDQgAE2M78INiuMgbPVVc+k2rVGI922Zf5tap0/Hj/9+24vi8SPn8SFDfS\nBohn4JCIknv/zmT2G4rxr0w3Uf3vmp3fFqAAMAoGCCqGSM49BAMCA0gAMEUCIEEn\nPwdg2RjbrIacZvjwNhBarUVCt3GMo/D94Z+PQX5zAiEArbyES4YwnCFzEcqy6Qe0\n9YEU/uc91Qpd+bQxCkwcTBk=\n-----END CERTIFICATE REQUEST-----';
const TEST_CSR_CERTIFICATE_PEM =
  '-----BEGIN CERTIFICATE-----\nMIIBgDCCASWgAwIBAgIUaIe2LRCS3B5ZfsfSJTrFdguTk1owCgYIKoZIzj0EAwIw\nFDESMBAGA1UEAwwJQ1MtTUFUUklYMCAXDTI2MTIyNDIwMjQyNVoYDzIwODEwOTI2\nMjAyNDI1WjAUMRIwEAYDVQQDDAlDUy1NQVRSSVgwWTATBgcqhkjOPQIBBggqhkjO\nPQMBBwNCAATYzvwg2K4yBs9VVz6TatUYj3bZl/m1qnT8eP/37bi+LxI+fxIUN9IG\niGfgkIiSe//OZPYbivGvTDdR/e+and8Wo1MwUTAdBgNVHQ4EFgQU4awXroBFsRl1\nKjfNhWLu+ATxVDowHwYDVR0jBBgwFoAU4awXroBFsRl1KjfNhWLu+ATxVDowDwYD\nVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEAlCwuT5L5XWmmHNCk8/Mq\n0ZqWtbfUiwhZUtRZ+9I96tgCIQDjNmI+h9Ss/4F2ojK2ExOOhqpcPJA1SKZOB0rf\nt8HQsA==\n-----END CERTIFICATE-----';

/** A self-signed test certificate. */
const TEST_CERTIFICATE_PEM =
  '-----BEGIN CERTIFICATE-----\nMIIBwDCCAWegAwIBAgIUZECvpIEtJpg5M81GyF1tIhfEW0wwCgYIKoZIzj0EAwIw\nNjELMAkGA1UEBhMCVVMxDTALBgNVBAoMBE9DVFQxGDAWBgNVBAMMD09DVFQgVGVz\ndCBTdWJDQTAeFw0yNjEwMDEwNDIwMDlaFw00NjA5MjYwNDIwMDlaMDYxCzAJBgNV\nBAYTAlVTMQ0wCwYDVQQKDARPQ1RUMRgwFgYDVQQDDA9PQ1RUIFRlc3QgU3ViQ0Ew\nWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAT+qQsfHqmJiCAQJkymKj708QyTL0Rn\nP4b77NukVQE05xLIfskSpe2DLXc3lNd29/OKm4fFEDG46Iz4QDZA1JC6o1MwUTAd\nBgNVHQ4EFgQUdHkHYZNbQefOYBAsx1d/dEQsQKMwHwYDVR0jBBgwFoAUdHkHYZNb\nQefOYBAsx1d/dEQsQKMwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBE\nAiBGD8rOkl+2S1veyMAx/QHmPXf9P81hVEgKUS8pXFkm2QIgBNCse6lUAVjkTD2Q\nd8v4ytiikkthrqvxTvMQxx90720=\n-----END CERTIFICATE-----';

const iso = (offsetHours: number): string =>
  new Date(Date.now() + offsetHours * 3_600_000).toISOString();

type ScopedExtra = Partial<Omit<ScopedEntry, 'kind' | 'method' | 'path' | 'perm' | 'url'>>;
type ListExtra = Partial<Omit<ListEntry, 'kind' | 'method' | 'path' | 'perm' | 'url'>>;
type CompanyExtra = Partial<Omit<CompanyEntry, 'kind' | 'method' | 'path' | 'perm' | 'url'>>;

const s = (
  method: MatrixMethod,
  path: string,
  perm: string,
  url: UrlFn,
  expectCode: string,
  extra: ScopedExtra = {},
): ScopedEntry => ({ method, path, perm, kind: 'scoped', url, expectCode, ...extra });

const l = (path: string, perm: string, url?: UrlFn, extra: ListExtra = {}): ListEntry => ({
  method: 'GET',
  path,
  perm,
  kind: 'list',
  url: url ?? (() => path),
  ...extra,
});

const c = (
  method: MatrixMethod,
  path: string,
  perm: string,
  url: UrlFn,
  expectCode: string,
  extra: CompanyExtra = {},
): CompanyEntry => ({ method, path, perm, kind: 'company', url, expectCode, ...extra });

/** A control that passes the site check, then fails on what the test database lacks. */
const ctl = (
  status: number,
  code: string,
  reason: string,
  extra: Partial<ControlSpec> = {},
): ControlSpec => ({ status, code, reason, ...extra });

const OFFLINE = 'no station is connected in the test database';
const NO_PROVIDER = 'no payment provider is configured in the test database';
const NO_PROVIDER_PAYMENT = 'the seeded payments have no provider payment';
const NO_S3 = 'no S3 storage is configured in the test database';
const NO_DEPOT_SYSTEM = 'the matrix fixtures hold no bus depot system';
const NO_TEMPLATE = 'the matrix names an invoice template that does not exist';
const NO_DEPOT_SITE = 'the matrix sites are not Depot sites';
const NO_UNIT = 'the matrix fixtures hold no station unit';
const NO_LIMIT_CHECK = 'the matrix fixtures hold no Charging Limit Check run';
const DEPOT_PROOF = { kind: 'password', password: 'TestPassword1' } as const;

const st = (f: SiteFixture): string => `/stations/${f.station}`;

/** A one-floor site layout design, with a floor plan picture when `planId` is set. */
const layoutDesign = (planId: string | null): Record<string, unknown> => ({
  v: 1,
  floors: [
    {
      id: 'f1',
      name: 'Ground',
      level: 0,
      facingDeg: 0,
      elements: [],
      equipment: [],
      evseSpaces: [],
      plan:
        planId == null
          ? null
          : {
              imageKey: planId,
              widthPx: 100,
              heightPx: 100,
              calibration: null,
              opacity: 1,
              locked: false,
            },
    },
  ],
});
const sit = (f: SiteFixture): string => `/sites/${f.site}`;
const lcPath = (f: SiteFixture): string => `/local-controllers/${f.localController}`;

/**
 * Variants of `POST /ocpp/commands/{version}/{action}` (one matrix entry for every
 * `commandRoute`): the configuration writes, which also run the station
 * credential guard. A station credential in the body is refused with 400
 * STATION_CREDENTIALS_ROUTE_REQUIRED before any lookup, for every station
 * (`109-station-credential-route.integration.test.ts`); any other write keeps
 * the site check. Run with the matrix by the isolation integration test.
 */
export const SITE_ISOLATION_COMMAND_VARIANTS: MatrixEntry[] = [
  s(
    'POST',
    '/ocpp/commands/v21/SetVariables',
    'stations:write, settings.stationConfig:write',
    () => '/ocpp/commands/v21/SetVariables',
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({
        stationId: f.ocpp,
        setVariableData: [
          {
            component: { name: 'OCPPCommCtrlr' },
            variable: { name: 'HeartbeatInterval' },
            attributeValue: '300',
          },
        ],
      }),
    },
  ),
  s(
    'POST',
    '/ocpp/commands/v16/ChangeConfiguration',
    'stations:write, settings.stationConfig:write',
    () => '/ocpp/commands/v16/ChangeConfiguration',
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ stationId: f.ocpp, key: 'HeartbeatInterval', value: '300' }),
    },
  ),
  s(
    'POST',
    '/ocpp/commands/v21/SetNetworkProfile',
    'stations:write, settings.stationConfig:write',
    () => '/ocpp/commands/v21/SetNetworkProfile',
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({
        stationId: f.ocpp,
        configurationSlot: 2,
        connectionData: {
          ocppVersion: 'OCPP20',
          ocppTransport: 'JSON',
          ocppCsmsUrl: 'wss://csms.example.com/ocpp',
          messageTimeout: 30,
          securityProfile: 1,
          ocppInterface: 'Wired0',
        },
      }),
    },
  ),
];

/**
 * Variants of list routes whose filters name another site's rows: the filter
 * never widens the scope. The SIM list filtered by site B's station, and
 * searched for site B's SIM label, shows B's SIM to the all-site admin and
 * nothing of B to restricted actors. Run with the matrix by the isolation
 * integration test; 135 covers the unconfirmed station and a foreign ICCID.
 */
export const SITE_ISOLATION_LIST_VARIANTS: MatrixEntry[] = [
  l('/sims?stationId', 'sims:read', (f) => `/sims?stationId=${f.station}`),
  l('/sims?search', 'sims:read', () => `/sims?search=${encodeURIComponent('SIM B')}`),
  // The site name read of the tariff site picker: naming site B's id lists nothing of B.
  l('/sites?ids', 'sites:read', (f) => `/sites?ids=${f.site}`),
  // A's SIM history holds rows naming B's station (the SIM sat there, a
  // network reset there): an A user sees A's SIM history without them.
  l('/audit/sim/:entityId', 'audit:read', (_f, w) => `/audit/sim/${w.A.sim}`),
];

/**
 * Variants of the station and site PATCH that change a data plan: the change
 * pushes station settings to every station that inherits it, so it never
 * reaches another site's site or station. Run with the matrix by the
 * isolation integration test; 138 covers the push.
 */
export const SITE_ISOLATION_DATA_PLAN_VARIANTS: MatrixEntry[] = [
  s('PATCH', '/sites/:id?dataPlan', 'sites:write', (f) => sit(f), 'SITE_NOT_FOUND', {
    body: () => ({ dataPlan: 'cellular' }),
  }),
  s(
    'PATCH',
    '/stations/:id?dataPlan',
    'stations:write',
    (f) => `/stations/${f.station}`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({ dataPlan: 'cellular' }) },
  ),
];

/**
 * Variants of the token writes that name a fleet: fleet RFID cards span every
 * site, so a site-restricted operator gets 403 FORBIDDEN for any fleetId. Run
 * with the matrix by the isolation integration test.
 */
export const SITE_ISOLATION_TOKEN_FLEET_VARIANTS: MatrixEntry[] = [
  c('POST', '/tokens?fleetId', 'tokens:write', () => '/tokens', 'FORBIDDEN', {
    status: 403,
    body: (_f, w) => ({
      idToken: 'MATRIX-FLEET-CARD-REFUSED',
      tokenType: 'ISO14443',
      fleetId: w.fleet,
    }),
  }),
  c('PATCH', '/tokens/:id?fleetId', 'tokens:write', (_f, w) => `/tokens/${w.token}`, 'FORBIDDEN', {
    status: 403,
    body: (_f, w) => ({ fleetId: w.fleet }),
  }),
  // Any write of a card a fleet owns, whatever it changes.
  c(
    'PATCH',
    '/tokens/:id?fleetCard',
    'tokens:write',
    (_f, w) => `/tokens/${w.fleetCard}`,
    'FORBIDDEN',
    {
      status: 403,
      body: () => ({ label: 'Renamed' }),
    },
  ),
  c(
    'DELETE',
    '/tokens/:id?fleetCard',
    'tokens:write',
    (_f, w) => `/tokens/${w.fleetCard}`,
    'FORBIDDEN',
    {
      status: 403,
    },
  ),
  c(
    'POST',
    '/tokens/bulk-active?fleetCard',
    'tokens:write',
    () => '/tokens/bulk-active',
    'FORBIDDEN',
    {
      status: 403,
      body: (_f, w) => ({ ids: [w.token, w.fleetCard], isActive: false }),
    },
  ),
];

export const SITE_ISOLATION_MATRIX: MatrixEntry[] = [
  // access-logs, worker-logs and its Dashboard figures: operator-wide, all-site only (route not found)
  c('GET', '/access-logs', 'logs:read', () => '/access-logs', 'NOT_FOUND'),
  c('GET', '/worker-logs', 'logs:read', () => '/worker-logs', 'NOT_FOUND'),
  c('GET', '/worker-logs/dashboard', 'logs:read', () => '/worker-logs/dashboard', 'NOT_FOUND'),

  // ad-hoc payments
  s('POST', '/ad-hoc-payments', 'payments:write', () => '/ad-hoc-payments', 'STATION_NOT_FOUND', {
    unsited: true,
    body: (f) => ({ stationId: f.ocpp, evseId: f.evse, pspRef: 'psp-ref-1' }),
    control: ctl(400, 'STATION_OFFLINE', OFFLINE),
  }),

  // payment provider settings (company-wide)
  c(
    'GET',
    '/settings/adyen',
    'settings.payment:read',
    () => '/settings/adyen',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/settings/adyen',
    'settings.payment:write',
    () => '/settings/adyen',
    'SETTING_NOT_FOUND',
    {
      body: () => ({}),
    },
  ),
  c(
    'POST',
    '/settings/adyen/test',
    'settings.payment:write',
    () => '/settings/adyen/test',
    'SETTING_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(400, 'PAYMENT_PROVIDER_NOT_CONFIGURED', NO_PROVIDER),
    },
  ),
  // Not configured in the test database: the admin gets the provider's 400.
  c(
    'GET',
    '/settings/adyen/webhook',
    'settings.payment:read',
    () => '/settings/adyen/webhook',
    'SETTING_NOT_FOUND',
    {
      adminStatus: 400,
    },
  ),
  c(
    'POST',
    '/settings/adyen/webhook',
    'settings.payment:write',
    () => '/settings/adyen/webhook',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ url: 'https://example.com/v1/webhooks/payments/adyen' }),
      control: ctl(400, 'PAYMENT_PROVIDER_NOT_CONFIGURED', NO_PROVIDER),
    },
  ),
  c(
    'GET',
    '/settings/stripe',
    'settings.payment:read',
    () => '/settings/stripe',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/settings/stripe',
    'settings.payment:write',
    () => '/settings/stripe',
    'SETTING_NOT_FOUND',
    {
      body: () => ({}),
    },
  ),
  c(
    'POST',
    '/settings/stripe/test',
    'settings.payment:write',
    () => '/settings/stripe/test',
    'SETTING_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(400, 'PAYMENT_PROVIDER_NOT_CONFIGURED', NO_PROVIDER),
    },
  ),
  c(
    'GET',
    '/settings/stripe/payment-method-domain',
    'settings.payment:read',
    () => '/settings/stripe/payment-method-domain',
    'SETTING_NOT_FOUND',
  ),
  c(
    'POST',
    '/settings/stripe/payment-method-domain',
    'settings.payment:write',
    () => '/settings/stripe/payment-method-domain',
    'SETTING_NOT_FOUND',
    {
      control: ctl(400, 'VALIDATION_ERROR', 'PORTAL_URL of the test API is http://localhost'),
    },
  ),
  c(
    'GET',
    '/settings/stripe/webhook',
    'settings.payment:read',
    () => '/settings/stripe/webhook',
    'SETTING_NOT_FOUND',
    {
      adminStatus: 400,
    },
  ),
  c(
    'POST',
    '/settings/stripe/webhook',
    'settings.payment:write',
    () => '/settings/stripe/webhook',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ url: 'https://example.com/v1/webhooks/payments/stripe', replace: false }),
      control: ctl(400, 'PAYMENT_PROVIDER_NOT_CONFIGURED', NO_PROVIDER),
    },
  ),
  c(
    'GET',
    '/settings/payments',
    'settings.payment:read',
    () => '/settings/payments',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/settings/payments',
    'settings.payment:write',
    () => '/settings/payments',
    'SETTING_NOT_FOUND',
    {
      body: () => ({}),
    },
  ),
  c(
    'GET',
    '/payments/reconciliation',
    'payments:read',
    () => '/payments/reconciliation',
    'PAYMENT_NOT_FOUND',
  ),
  c(
    'POST',
    '/payments/reconciliation/run',
    'payments:write',
    () => '/payments/reconciliation/run',
    'PAYMENT_NOT_FOUND',
    {
      body: () => ({}),
    },
  ),

  // automatic insights: no answer carries all-sites counts (`network`, TC-AI-IC-01)
  // TC-AI-RI-12: each site also has a reservation insight (`reservationInsight`), which the
  // restricted actor must not see; the reservationId filter is in 105-ai-insights.
  l('/ai/insights', 'aiInsights:read', undefined, { unsited: true }),
  s(
    'GET',
    '/ai/insights/:id',
    'aiInsights:read',
    (f) => `/ai/insights/${f.insight}`,
    'AI_INSIGHT_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/ai/insights/:id/regenerate',
    'aiInsights:write',
    (f) => `/ai/insights/${f.insight}/regenerate`,
    'AI_INSIGHT_NOT_FOUND',
    {
      unsited: true,
      control: {
        status: 400,
        code: 'AI_INSIGHTS_DISABLED',
        reason: 'opsAi.enabled is off in the test database, checked after the site check',
      },
    },
  ),
  s(
    'POST',
    '/ai/insights/:id/feedback',
    'aiInsights:write',
    (f) => `/ai/insights/${f.insight}/feedback`,
    'AI_INSIGHT_NOT_FOUND',
    { unsited: true, body: () => ({ helpful: true }) },
  ),
  s(
    'DELETE',
    '/ai/insights/:id/feedback',
    'aiInsights:write',
    (f) => `/ai/insights/${f.insight}/feedback`,
    'AI_INSIGHT_NOT_FOUND',
    { unsited: true },
  ),
  // The wrong votes and their notes: the insight's own gate (404 outside the sites).
  s(
    'GET',
    '/ai/insights/:id/feedback',
    'aiInsights:read',
    (f) => `/ai/insights/${f.insight}/feedback`,
    'AI_INSIGHT_NOT_FOUND',
    { unsited: true },
  ),
  // Votes by kind, no ids in the answer: the dedicated case proves the site filter.
  l('/ai/insights/feedback-summary', 'aiInsights:read', undefined, {
    noLimit: true,
    provenBy: 'TC-AI-FB-17 counts insight votes only at the user sites',
  }),
  s(
    'POST',
    '/ai/insights/:id/dismiss',
    'aiInsights:write',
    (f) => `/ai/insights/${f.insight}/dismiss`,
    'AI_INSIGHT_NOT_FOUND',
    { unsited: true, control: { order: 90 } },
  ),
  s(
    'GET',
    '/ai/insights/:id/neighbors',
    'aiInsights:read',
    (f) => `/ai/insights/${f.insight}/neighbors`,
    'AI_INSIGHT_NOT_FOUND',
    { unsited: true },
  ),
  // Insight actions (background worker suggestions) carry their station's
  // site; an unsited one is all-site only.
  s(
    'POST',
    '/ai/insights/:id/action/confirm',
    'aiInsights:write',
    (f) => `/ai/insights/${f.actionInsight}/action/confirm`,
    'AI_INSIGHT_NOT_FOUND',
    { unsited: true, body: (f) => ({ argsHash: f.aiProposalHash }) },
  ),
  s(
    'POST',
    '/ai/insights/:id/action/reject',
    'aiInsights:write',
    (f) => `/ai/insights/${f.actionInsight2}/action/reject`,
    'AI_INSIGHT_NOT_FOUND',
    { unsited: true },
  ),

  // audit
  l('/audit/:entityType/:entityId', 'audit:read', (f) => `/audit/station/${f.station}`, {}),
  l('/audit', 'audit:read', undefined, { unsited: true }),
  l('/authorize-attempts', 'tokens:read', undefined, { unsited: true }),

  // carbon
  l('/carbon/report', 'sessions:read'),
  l('/carbon/report/export', 'sessions:read'),

  // circuits
  s(
    'POST',
    '/sites/:siteId/panels/:panelId/circuits',
    'loadManagement:write',
    (f) => `${sit(f)}/panels/${f.panel}/circuits`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ name: 'Circuit X', breakerRatingAmps: 20 }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/panels/${f.panel}/circuits`,
          body: () => ({ name: 'Circuit X', breakerRatingAmps: 20 }),
          code: 'PANEL_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'GET',
    '/sites/:siteId/panels/:panelId/circuits',
    'loadManagement:read',
    (f) => `${sit(f)}/panels/${f.panel}/circuits`,
    'SITE_NOT_FOUND',
  ),
  s(
    'PATCH',
    '/sites/:siteId/panels/:panelId/circuits/:circuitId',
    'loadManagement:write',
    (f) => `${sit(f)}/panels/${f.panel}/circuits/${f.circuit}`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ name: 'Renamed' }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/panels/${a.panel}/circuits/${f.circuit}`,
          body: () => ({ name: 'Renamed' }),
          code: 'CIRCUIT_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'DELETE',
    '/sites/:siteId/panels/:panelId/circuits/:circuitId',
    'loadManagement:write',
    (f) => `${sit(f)}/panels/${f.panel}/circuits/${f.circuit}`,
    'SITE_NOT_FOUND',
    {
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/panels/${a.panel}/circuits/${f.circuit}`,
          code: 'CIRCUIT_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'PATCH',
    '/sites/:siteId/stations/:stationId/circuit',
    'loadManagement:write',
    (f) => `${sit(f)}/stations/${f.station}/circuit`,
    'SITE_NOT_FOUND',
    {
      body: (f) => ({ circuitId: f.circuit }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/stations/${f.station}/circuit`,
          body: (a) => ({ circuitId: a.circuit }),
          code: 'STATION_NOT_FOUND',
        },
        {
          url: (a) => `/sites/${a.site}/stations/${a.station}/circuit`,
          body: (_a, f) => ({ circuitId: f.circuit }),
          status: 400,
          code: 'INVALID_CIRCUIT',
        },
      ],
    },
  ),

  // config templates
  l('/config-templates/filter-options', 'settings.stationConfig:read', undefined, {
    unsited: true,
  }),
  l('/config-templates', 'settings.stationConfig:read'),
  s(
    'GET',
    '/config-templates/:id',
    'settings.stationConfig:read',
    (f) => `/config-templates/${f.configTemplate}`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'POST',
    '/config-templates',
    'settings.stationConfig:write',
    () => '/config-templates',
    'SITE_NOT_FOUND',
    {
      body: (f) => ({
        name: 'Foreign target',
        variables: [{ component: 'C', variable: 'V', value: '1' }],
        targetFilter: { siteId: f.site },
      }),
    },
  ),
  s(
    'PATCH',
    '/config-templates/:id',
    'settings.stationConfig:write',
    (f) => `/config-templates/${f.configTemplate}`,
    'TEMPLATE_NOT_FOUND',
    { body: () => ({ name: 'Renamed' }) },
  ),
  s(
    'POST',
    '/config-templates/:id/duplicate',
    'settings.stationConfig:write',
    (f) => `/config-templates/${f.configTemplate}/duplicate`,
    'TEMPLATE_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'DELETE',
    '/config-templates/:id',
    'settings.stationConfig:write',
    (f) => `/config-templates/${f.configTemplate}`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'GET',
    '/config-templates/:id/matching-stations',
    'settings.stationConfig:read',
    (f) => `/config-templates/${f.configTemplate}/matching-stations`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'POST',
    '/config-templates/:id/push',
    'settings.stationConfig:write',
    (f) => `/config-templates/${f.configTemplate}/push`,
    'TEMPLATE_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'GET',
    '/config-templates/:id/pushes',
    'settings.stationConfig:read',
    (f) => `/config-templates/${f.configTemplate}/pushes`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'GET',
    '/config-template-pushes/:pushId',
    'settings.stationConfig:read',
    (f) => `/config-template-pushes/${f.configPush}`,
    'PUSH_NOT_FOUND',
  ),
  s(
    'GET',
    '/config-templates/:id/neighbors',
    'settings.stationConfig:read',
    (f) => `/config-templates/${f.configTemplate}/neighbors`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'GET',
    '/stations/:id/config-drift',
    'settings.stationConfig:read',
    (f) => `${st(f)}/config-drift`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),

  // AI assistant Explain: a conversation about a record of another site
  s(
    'POST',
    '/assistant/conversations',
    'aiAssistant:write',
    () => '/assistant/conversations',
    'AI_CONTEXT_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ context: { kind: 'station', id: f.station } }),
      control: { body: (f) => ({ context: { kind: 'station', id: f.station } }) },
    },
  ),

  // CSS simulator
  s('POST', '/css/stations', 'stations:write', () => '/css/stations', 'STATION_NOT_FOUND', {
    unsited: true,
    body: (f) => ({ stationId: f.ocpp, targetUrl: 'ws://ocpp:8080', evses: [{ evseId: 1 }] }),
    control: {
      body: (f) => ({
        stationId: 'MATRIX-CSS-CONTROL',
        targetUrl: 'ws://ocpp:8080',
        evses: [{ evseId: 1 }],
        siteId: f.site,
      }),
    },
  }),
  l('/css/stations', 'stations:read', undefined, { unsited: true }),
  s(
    'GET',
    '/css/stations/:stationId',
    'stations:read',
    (f) => `/css/stations/${f.ocpp}`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'PATCH',
    '/css/stations/:stationId',
    'stations:write',
    (f) => `/css/stations/${f.ocpp}`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ model: 'Renamed' }),
    },
  ),
  s(
    'DELETE',
    '/css/stations/:stationId',
    'stations:write',
    (f) => `/css/stations/${f.ocpp}`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/css/stations/:stationId/enable',
    'stations:write',
    (f) => `/css/stations/${f.ocpp}/enable`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}) },
  ),
  s(
    'POST',
    '/css/stations/:stationId/disable',
    'stations:write',
    (f) => `/css/stations/${f.ocpp}/disable`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}) },
  ),
  s(
    'POST',
    '/css/actions/*',
    'stations:write',
    () => '/css/actions/startCharging',
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ stationId: f.ocpp, evseId: 99, idToken: 'ISOLATION', tokenType: 'ISO14443' }),
      // Refused after the site check and before a simulator is asked, which would wait 30 s.
      control: ctl(404, 'EVSE_NOT_FOUND', 'the station has no EVSE 99'),
    },
  ),

  // dashboard (aggregates)
  l('/dashboard/stats', 'dashboard:read', undefined, {
    counts: [
      { path: 'totalStations', all: 3, a: 1 },
      { path: 'totalSessions', all: 5, a: 2 },
      { path: 'totalEnergyWh', all: 3000, a: 1000 },
    ],
  }),
  l('/dashboard/energy-history', 'dashboard:read', undefined, {
    counts: [{ path: '@sum:energyWh', all: 3000, a: 1000 }],
  }),
  l('/dashboard/session-history', 'dashboard:read', undefined, {
    counts: [{ path: '@sum:count', all: 5, a: 2 }],
  }),
  l('/dashboard/station-status', 'dashboard:read', undefined, {
    counts: [{ path: '@sum:count', all: 3, a: 1 }],
  }),
  l('/dashboard/security-events', 'securityEvents:read', undefined, {
    counts: [
      { path: 'total', all: 3, a: 1 },
      { path: 'counts.critical', all: 3, a: 1 },
      { path: 'stationTotal', all: 3, a: 1 },
    ],
  }),
  // Sites with load management on only; the fixture sites have none, so the list stays empty.
  l('/dashboard/load-management', 'loadManagement:read', undefined, {
    provenBy: 'lists only the user sites with load management on',
  }),
  l('/dashboard/utilization', 'dashboard:read'),
  l('/dashboard/peak-usage', 'dashboard:read', undefined, {
    counts: [{ path: '@sum:count', all: 5, a: 2 }],
  }),
  l('/dashboard/financial-stats', 'dashboard:read', undefined, {
    counts: [
      { path: 'totalRevenueCents', all: 2100, a: 700 },
      { path: 'totalTransactions', all: 6, a: 2 },
    ],
  }),
  l('/dashboard/revenue-history', 'dashboard:read', undefined, {
    counts: [
      { path: '@sum:revenueCents', all: 2100, a: 700 },
      { path: '@sum:sessionCount', all: 3, a: 1 },
    ],
  }),
  l('/dashboard/payment-breakdown', 'dashboard:read', undefined, {
    counts: [
      { path: '@sum:totalCents', all: 2100, a: 700 },
      { path: '@sum:count', all: 8, a: 3 },
    ],
  }),
  l('/dashboard/uptime', 'dashboard:read', undefined, {
    counts: [{ path: 'totalPorts', all: 3, a: 1 }],
  }),
  // REVIEW2 #15: the OCPP process statistics are company-wide; restricted users get
  // their own stations' connections only.
  l('/dashboard/ocpp-health', 'dashboard:read', undefined, { hidden: ['instances'] }),
  l('/dashboard/site-locations', 'dashboard:read'),
  l('/dashboard/snapshots/trend', 'dashboard:read', undefined, {
    counts: [{ path: 'days.@sum:totalStations', all: 21, a: 1 }],
  }),
  // Yesterday in the system timezone: A's one row against A's and B's.
  l('/dashboard/snapshots/day-over-day', 'dashboard:read', undefined, {
    counts: [{ path: 'current.totalStations', all: 11, a: 1 }],
  }),
  l('/dashboard/snapshots/available-dates', 'dashboard:read', undefined, {
    counts: [{ path: 'length', all: 2, a: 1 }],
  }),
  l(
    '/dashboard/snapshots',
    'dashboard:read',
    (_f, w) => `/dashboard/snapshots?date=${w.snapshotDay}`,
    { counts: [{ path: 'totalStations', all: 11, a: 1 }] },
  ),
  l('/dashboard/carbon-stats', 'dashboard:read', undefined, {
    counts: [
      { path: 'totalCo2AvoidedKg', all: 6, a: 2 },
      { path: 'sessionCount', all: 3, a: 1 },
    ],
  }),
  // Stations of sites only: the unsited station is in no city.
  l('/dashboard/locations-by-city', 'dashboard:read', undefined, {
    counts: [{ path: 'cities.@sum:stationCount', all: 2, a: 1 }],
  }),
  l('/dashboard/evses-by-connector-type', 'dashboard:read', undefined, {
    counts: [
      { path: '@sum:evseCount', all: 3, a: 1 },
      { path: '@sum:connectorCount', all: 3, a: 1 },
    ],
  }),
  // The fixture sessions are neither Plug and Charge nor free vend sessions.
  l('/dashboard/plug-and-charge', 'dashboard:read', undefined, {
    provenBy: 'counts Plug and Charge and free vend sessions only at the user sites',
  }),
  l('/dashboard/free-vend', 'dashboard:read', undefined, {
    provenBy: 'counts Plug and Charge and free vend sessions only at the user sites',
  }),

  // display messages
  s(
    'GET',
    '/stations/:stationId/display-messages',
    'stations:read',
    (f) => `${st(f)}/display-messages`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/stations/:stationId/display-messages',
    'stations:write',
    (f) => `${st(f)}/display-messages`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ priority: 'NormalCycle', format: 'UTF8', content: 'Hello' }),
      control: ctl(400, 'STATION_OFFLINE', OFFLINE),
    },
  ),
  s(
    'DELETE',
    '/stations/:stationId/display-messages/:id',
    'stations:write',
    (f) => `${st(f)}/display-messages/${String(f.display)}`,
    'MESSAGE_NOT_FOUND',
    {
      unsited: true,
      control: ctl(
        202,
        'COMMAND_QUEUED',
        'the station is offline: the OCPP server queues the clear for its reconnect',
      ),
      mixed: [
        {
          url: (a, f) => `/stations/${a.station}/display-messages/${String(f.display)}`,
          code: 'MESSAGE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'POST',
    '/stations/:stationId/display-messages/refresh',
    'stations:write',
    (f) => `${st(f)}/display-messages/refresh`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}), control: ctl(400, 'STATION_OFFLINE', OFFLINE) },
  ),

  // driver history (the driver is company-wide, its history is per site)
  l('/drivers/:id/sessions', 'drivers:read', (_f, w) => `/drivers/${w.driver}/sessions`, {
    unsited: true,
  }),
  l('/drivers/:id/reservations', 'drivers:read', (_f, w) => `/drivers/${w.driver}/reservations`, {
    unsited: true,
  }),
  // The vehicle has one departure and one weekly schedule at A and at B.
  l(
    '/drivers/:id/vehicles/:vehicleId/usage',
    'drivers:write',
    (_f, w) => `/drivers/${w.driver}/vehicles/${w.vehicle}/usage`,
    {
      noLimit: true,
      counts: [
        { path: 'plannedDepartures', a: 1, all: 2 },
        { path: 'schedules', a: 1, all: 2 },
      ],
    },
  ),
  c(
    'POST',
    '/drivers/:id/pricing-groups',
    'drivers:write',
    (_f, w) => `/drivers/${w.driver}/pricing-groups`,
    'PRICING_GROUP_NOT_FOUND',
    { body: (_f, w) => ({ pricingGroupId: w.pricingGroup }) },
  ),
  c(
    'DELETE',
    '/drivers/:id/pricing-groups/:pricingGroupId',
    'drivers:write',
    (_f, w) => `/drivers/${w.driver}/pricing-groups/${w.pricingGroup}`,
    'PRICING_GROUP_NOT_FOUND',
  ),
  // The erasure reaches the driver's data at every site: all-site users only.
  // The control sends a confirmation that does not match, so the shared
  // fixture driver is never erased.
  c(
    'POST',
    '/drivers/:id/erase',
    'drivers:write',
    (_f, w) => `/drivers/${w.driver}/erase`,
    'DRIVER_NOT_FOUND',
    {
      body: () => ({ confirm: 'not-the-driver-id' }),
      control: ctl(400, 'VALIDATION_ERROR', 'the confirmation does not repeat the driver id'),
    },
  ),

  // event alert rules (company-wide writes)
  c('POST', '/event-alert-rules', 'stations:write', () => '/event-alert-rules', 'RULE_NOT_FOUND', {
    body: () => ({ component: 'EVSE', variable: 'Problem' }),
    control: { body: () => ({ component: 'EVSE', variable: 'Control' }) },
  }),
  c(
    'PATCH',
    '/event-alert-rules/:id',
    'stations:write',
    (_f, w) => `/event-alert-rules/${String(w.alertRule)}`,
    'RULE_NOT_FOUND',
    {
      body: () => ({ component: 'EVSE' }),
    },
  ),
  c(
    'DELETE',
    '/event-alert-rules/:id',
    'stations:write',
    (_f, w) => `/event-alert-rules/${String(w.alertRule)}`,
    'RULE_NOT_FOUND',
  ),

  // firmware campaigns
  l('/firmware-campaigns/filter-options', 'settings.firmware:read', undefined, { unsited: true }),
  l('/firmware-campaigns', 'settings.firmware:read'),
  s(
    'GET',
    '/firmware-campaigns/:id',
    'settings.firmware:read',
    (f) => `/firmware-campaigns/${f.campaign}`,
    'CAMPAIGN_NOT_FOUND',
  ),
  s(
    'POST',
    '/firmware-campaigns',
    'settings.firmware:write',
    () => '/firmware-campaigns',
    'SITE_NOT_FOUND',
    {
      body: (f) => ({
        name: 'Foreign campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        targetFilter: { siteId: f.site },
      }),
    },
  ),
  s(
    'PATCH',
    '/firmware-campaigns/:id',
    'settings.firmware:write',
    (f) => `/firmware-campaigns/${f.campaign}`,
    'CAMPAIGN_NOT_FOUND',
    { body: () => ({ name: 'Renamed' }) },
  ),
  s(
    'DELETE',
    '/firmware-campaigns/:id',
    'settings.firmware:write',
    (f) => `/firmware-campaigns/${f.campaign}`,
    'CAMPAIGN_NOT_FOUND',
  ),
  s(
    'GET',
    '/firmware-campaigns/:id/matching-stations',
    'settings.firmware:read',
    (f) => `/firmware-campaigns/${f.campaign}/matching-stations`,
    'CAMPAIGN_NOT_FOUND',
  ),
  s(
    'POST',
    '/firmware-campaigns/:id/start',
    'settings.firmware:write',
    (f) => `/firmware-campaigns/${f.campaign}/start`,
    'CAMPAIGN_NOT_FOUND',
    {
      body: () => ({}),
      // Every matching station is a target, online or not (an offline one
      // gets the update when it connects), so A's own draft starts.
      control: { url: (f) => `/firmware-campaigns/${f.startCampaign}/start` },
    },
  ),
  s(
    'GET',
    '/firmware-campaigns/:id/neighbors',
    'settings.firmware:read',
    (f) => `/firmware-campaigns/${f.campaign}/neighbors`,
    'CAMPAIGN_NOT_FOUND',
  ),
  s(
    'POST',
    '/firmware-campaigns/:id/cancel',
    'settings.firmware:write',
    (f) => `/firmware-campaigns/${f.activeCampaign}/cancel`,
    'CAMPAIGN_NOT_FOUND',
    { body: () => ({}) },
  ),

  // fleet billing (company-wide)
  c(
    'GET',
    '/fleets/:id/billing/unbilled',
    'invoices:read',
    (_f, w) => `/fleets/${w.fleet}/billing/unbilled`,
    'FLEET_NOT_FOUND',
  ),
  c(
    'POST',
    '/fleets/:id/invoices',
    'invoices:write',
    (_f, w) => `/fleets/${w.fleet}/invoices`,
    'FLEET_NOT_FOUND',
    {
      body: () => ({ period: '2026-01' }),
      control: ctl(
        409,
        'FLEET_INVOICE_NOTHING_TO_BILL',
        'the fleet has no billed session in the period',
      ),
    },
  ),
  c(
    'POST',
    '/fleets/:id/member-invoices',
    'invoices:write',
    (_f, w) => `/fleets/${w.fleet}/member-invoices`,
    'FLEET_NOT_FOUND',
    {
      body: (_f, w) => ({ period: '2026-01', driverId: w.driver }),
      control: ctl(
        409,
        'FLEET_INVOICE_NOTHING_TO_BILL',
        'the driver has no member-billed session of the fleet in the period',
      ),
    },
  ),
  c(
    'POST',
    '/fleets/:id/billing-recipient',
    'payments:write',
    (_f, w) => `/fleets/${w.fleet}/billing-recipient`,
    'FLEET_NOT_FOUND',
    {
      body: (_f, w) => ({ recipient: 'member', driverIds: [w.driver], period: '2026-01' }),
      control: ctl(409, 'FLEET_ACCOUNT_BILLING_OFF', 'the seeded fleet does not bill on account'),
    },
  ),
  c(
    'PATCH',
    '/sessions/:id/billing-recipient',
    'payments:write',
    (f) => `/sessions/${f.session}/billing-recipient`,
    'SESSION_NOT_FOUND',
    {
      body: () => ({ recipient: 'member' }),
      control: ctl(409, 'SESSION_NOT_ON_ACCOUNT', 'the seeded session is not billed on account'),
    },
  ),
  c(
    'POST',
    '/fleets/:id/member-invoices/batch',
    'invoices:write',
    (_f, w) => `/fleets/${w.fleet}/member-invoices/batch`,
    'FLEET_NOT_FOUND',
    {
      body: () => ({ period: '2026-01' }),
      control: ctl(
        409,
        'FLEET_INVOICE_NOTHING_TO_BILL',
        'no driver of the fleet has a member-billed session in the period',
      ),
    },
  ),
  c(
    'GET',
    '/fleets/:id/invoices',
    'invoices:read',
    (_f, w) => `/fleets/${w.fleet}/invoices`,
    'FLEET_NOT_FOUND',
  ),
  c(
    'PATCH',
    '/fleets/:id/billing',
    'fleets:write, payments:write',
    (_f, w) => `/fleets/${w.fleet}/billing`,
    'FLEET_NOT_FOUND',
    {
      body: () => ({ accountBillingEnabled: false }),
    },
  ),
  c(
    'PATCH',
    '/fleets/:id/billing-profile',
    'fleets:write, payments:write',
    (_f, w) => `/fleets/${w.fleet}/billing-profile`,
    'FLEET_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'GET',
    '/fleets/:id/credit-limit',
    'fleets:read, payments:read',
    (_f, w) => `/fleets/${w.fleet}/credit-limit`,
    'FLEET_NOT_FOUND',
  ),
  c(
    'PATCH',
    '/fleets/:id/credit-limit',
    'fleets:write, payments:write',
    (_f, w) => `/fleets/${w.fleet}/credit-limit`,
    'FLEET_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'GET',
    '/fleets/:id/usage-limits',
    'fleets:read',
    (_f, w) => `/fleets/${w.fleet}/usage-limits`,
    'FLEET_NOT_FOUND',
  ),
  c(
    'PATCH',
    '/fleets/:id/usage-limits',
    'fleets:write, payments:write',
    (_f, w) => `/fleets/${w.fleet}/usage-limits`,
    'FLEET_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'POST',
    '/fleets/:id/pricing-groups',
    'fleets:write',
    (_f, w) => `/fleets/${w.fleet}/pricing-groups`,
    'PRICING_GROUP_NOT_FOUND',
    { body: (_f, w) => ({ pricingGroupId: w.pricingGroup }) },
  ),
  c(
    'DELETE',
    '/fleets/:id/pricing-groups/:pricingGroupId',
    'fleets:write',
    (_f, w) => `/fleets/${w.fleet}/pricing-groups/${w.pricingGroup}`,
    'PRICING_GROUP_NOT_FOUND',
  ),

  // fleet reservations
  s(
    'POST',
    '/fleets/:fleetId/reservations',
    'reservations:write',
    (_f, w) => `/fleets/${w.fleet}/reservations`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ slots: [{ stationOcppId: f.ocpp }], expiresAt: iso(2) }),
    },
  ),
  l(
    '/fleets/:fleetId/reservations',
    'reservations:read',
    (_f, w) => `/fleets/${w.fleet}/reservations`,
  ),
  s(
    'DELETE',
    '/fleet-reservations/:id',
    'reservations:write',
    (f) => `/fleet-reservations/${f.fleetReservation}`,
    'FLEET_RESERVATION_NOT_FOUND',
  ),

  // fleet stations and history
  l('/fleets/:id/stations', 'fleets:read', (_f, w) => `/fleets/${w.fleet}/stations`, {
    unsited: true,
  }),
  s(
    'POST',
    '/fleets/:id/stations',
    'fleets:write',
    (_f, w) => `/fleets/${w.fleet}/stations`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ stationId: f.station }),
      control: ctl(409, 'STATION_ALREADY_IN_FLEET', 'the seed puts station A in the fleet'),
    },
  ),
  s(
    'DELETE',
    '/fleets/:id/stations/:stationId',
    'fleets:write',
    (f, w) => `/fleets/${w.fleet}/stations/${f.station}`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  l('/fleets/:id/sessions', 'fleets:read', (_f, w) => `/fleets/${w.fleet}/sessions`, {
    unsited: true,
  }),
  // The CSV export follows the fleet session list scope and filters.
  l(
    '/fleets/:id/sessions/export',
    'fleets:read, sessions:read',
    (_f, w) => `/fleets/${w.fleet}/sessions/export`,
    { unsited: true },
  ),
  // One row of the fleet session list: a session at another site answers like a missing one.
  s(
    'GET',
    '/fleets/:id/sessions/:sessionId',
    'fleets:read, sessions:read',
    (f, w) => `/fleets/${w.fleet}/sessions/${f.session}`,
    'SESSION_NOT_FOUND',
    { unsited: true },
  ),
  l('/fleets/:id/metrics', 'fleets:read', (_f, w) => `/fleets/${w.fleet}/metrics`, {
    counts: [
      { path: 'totalSessions', all: 3, a: 1 },
      { path: 'totalEnergyWh', all: 3000, a: 1000 },
    ],
  }),
  l('/fleets/:id/energy-history', 'fleets:read', (_f, w) => `/fleets/${w.fleet}/energy-history`, {
    counts: [{ path: '@sum:energyWh', all: 3000, a: 1000 }],
  }),

  // fleet departures and departure schedules (route-aware charging): scoped by
  // the departure's site; a create names the site in the body.
  l(
    '/fleets/:id/departure-schedules',
    'fleets:read',
    (_f, w) => `/fleets/${w.fleet}/departure-schedules`,
  ),
  l('/fleets/:id/departures', 'fleets:read', (_f, w) => `/fleets/${w.fleet}/departures`),
  s(
    'POST',
    '/fleets/:id/departure-schedules',
    'fleets:write',
    (_f, w) => `/fleets/${w.fleet}/departure-schedules`,
    'SITE_NOT_FOUND',
    {
      body: (f, w) => ({
        vehicleId: w.vehicle,
        siteId: f.site,
        daysOfWeek: [1, 3, 5],
        departureTime: '05:30',
        targetKind: 'energy',
        targetEnergyKwh: 40,
      }),
    },
  ),
  s(
    'POST',
    '/fleets/:id/departures',
    'fleets:write',
    (_f, w) => `/fleets/${w.fleet}/departures`,
    'SITE_NOT_FOUND',
    {
      body: (f, w) => ({
        vehicleId: w.vehicle,
        siteId: f.site,
        departureAt: iso(50),
        targetKind: 'energy',
        targetEnergyKwh: 40,
      }),
    },
  ),
  // A 200 with per-row errors: the refused row names its line and column only.
  s(
    'POST',
    '/fleets/:id/departures/import',
    'fleets:write',
    (_f, w) => `/fleets/${w.fleet}/departures/import`,
    '',
    {
      status: 200,
      body: (f, w) => ({
        csv: `vehicle,site,departure,energy_kwh\n${w.vehicle},${f.site},${iso(52)},40\n`,
      }),
      expectText: () => 'not_found',
      noSitesText: () => 'not_found',
    },
  ),
  s(
    'PATCH',
    '/departure-schedules/:id',
    'fleets:write',
    (f) => `/departure-schedules/${f.departureSchedule}`,
    'DEPARTURE_SCHEDULE_NOT_FOUND',
    { body: () => ({ priority: 9 }) },
  ),
  s(
    'DELETE',
    '/departure-schedules/:id',
    'fleets:write',
    (f) => `/departure-schedules/${f.departureSchedule}`,
    'DEPARTURE_SCHEDULE_NOT_FOUND',
  ),
  s(
    'PATCH',
    '/departures/:id',
    'fleets:write',
    (f) => `/departures/${f.departure}`,
    'DEPARTURE_NOT_FOUND',
    { body: () => ({ priority: 9 }) },
  ),
  s(
    'POST',
    '/departures/:id/cancel',
    'fleets:write',
    (f) => `/departures/${f.departure}/cancel`,
    'DEPARTURE_NOT_FOUND',
    { control: { order: 1 } },
  ),

  // holidays (company-wide writes)
  c('POST', '/pricing-holidays', 'pricing:write', () => '/pricing-holidays', 'HOLIDAY_NOT_FOUND', {
    body: () => ({ name: 'Holiday', date: '2026-12-25' }),
    control: { body: () => ({ name: 'Control', date: '2026-12-26' }) },
  }),
  c(
    'DELETE',
    '/pricing-holidays/:id',
    'pricing:write',
    (_f, w) => `/pricing-holidays/${String(w.holiday)}`,
    'HOLIDAY_NOT_FOUND',
  ),
  c(
    'POST',
    '/pricing-holidays/bulk',
    'pricing:write',
    () => '/pricing-holidays/bulk',
    'HOLIDAY_NOT_FOUND',
    {
      body: () => ({ holidays: [{ name: 'Holiday', date: '2026-11-11' }] }),
    },
  ),

  // invoices (company-wide, except the session invoice)
  c('GET', '/invoices', 'invoices:read', () => '/invoices', 'INVOICE_NOT_FOUND'),
  c(
    'GET',
    '/invoices/aggregated/preview',
    'invoices:write',
    (_f, w) =>
      `/invoices/aggregated/preview?driverId=${w.driver}&startDate=2026-01-01&endDate=2026-01-31`,
    'INVOICE_NOT_FOUND',
    // The driver has no uninvoiced session in the range: the admin gets INVOICE_NO_SESSIONS.
    { adminStatus: 400 },
  ),
  c('GET', '/invoices/:id', 'invoices:read', (f) => `/invoices/${f.invoice}`, 'INVOICE_NOT_FOUND'),
  // Invoices are all-site data, so a site-restricted user cannot read the
  // invoice it would create: the create is refused for every such user,
  // before the session is looked up.
  c(
    'POST',
    '/invoices/session/:sessionId',
    'invoices:write',
    (f) => `/invoices/session/${f.session}`,
    'INVOICE_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'POST',
    '/invoices/aggregated',
    'invoices:write',
    () => '/invoices/aggregated',
    'INVOICE_NOT_FOUND',
    {
      body: (_f, w) => ({ driverId: w.driver, startDate: iso(-48), endDate: iso(-24) }),
      control: ctl(400, 'INVOICE_NO_SESSIONS', 'the driver has no uninvoiced session in the range'),
    },
  ),
  c(
    'PATCH',
    '/invoices/:id/void',
    'invoices:write',
    (f) => `/invoices/${f.invoice}/void`,
    'INVOICE_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(409, 'INVOICE_NOT_VOIDABLE', 'the seeded invoice is issued, not a draft'),
    },
  ),
  c(
    'PATCH',
    '/invoices/:id/paid',
    'invoices:read,payments:write',
    (f) => `/invoices/${f.invoice}/paid`,
    'INVOICE_NOT_FOUND',
    {
      body: () => ({ paidAt: iso(0) }),
    },
  ),
  c(
    'POST',
    '/invoices/:id/credit-note',
    'invoices:read,creditNotes:write',
    (f) => `/invoices/${f.invoice}/credit-note`,
    'INVOICE_NOT_FOUND',
    { body: () => ({ reason: 'Refund' }) },
  ),
  c(
    'POST',
    '/invoices/:id/send',
    'invoices:write',
    (f) => `/invoices/${f.invoice}/send`,
    'INVOICE_NOT_FOUND',
    {
      body: () => ({}),
    },
  ),
  c(
    'GET',
    '/invoices/:id/pdf',
    'invoices:read',
    (f) => `/invoices/${f.invoice}/pdf`,
    'INVOICE_NOT_FOUND',
  ),
  c(
    'GET',
    '/invoices/:id/einvoice',
    'invoices:read',
    (f) => `/invoices/${f.invoice}/einvoice`,
    'INVOICE_NOT_FOUND',
    // The matrix invoice has no e-invoice decided at issue: the admin gets EINVOICE_NOT_AVAILABLE.
    { adminStatus: 404 },
  ),
  c(
    'GET',
    '/invoices/:id/download',
    'invoices:read',
    (f) => `/invoices/${f.invoice}/download`,
    'INVOICE_NOT_FOUND',
  ),
  c(
    'GET',
    '/invoices/:id/neighbors',
    'invoices:read',
    (f) => `/invoices/${f.invoice}/neighbors`,
    'INVOICE_NOT_FOUND',
  ),

  // finance figures (company-wide money of discussion 80, the Dashboard finance cards)
  c('GET', '/finance/summary', 'invoices:read', () => '/finance/summary', 'NOT_FOUND'),
  c('GET', '/finance/revenue', 'invoices:read', () => '/finance/revenue', 'NOT_FOUND'),
  c(
    'GET',
    '/finance/session-revenue',
    'payments:read',
    () => '/finance/session-revenue',
    'NOT_FOUND',
  ),
  c(
    'GET',
    '/finance/outstanding-by-age',
    'invoices:read',
    () => '/finance/outstanding-by-age',
    'NOT_FOUND',
  ),
  c(
    'GET',
    '/finance/payments-to-assign',
    'payments:read',
    () => '/finance/payments-to-assign',
    'NOT_FOUND',
  ),
  c('GET', '/finance/refunds', 'payments:read', () => '/finance/refunds', 'NOT_FOUND'),
  c('GET', '/finance/payments', 'payments:read', () => '/finance/payments', 'NOT_FOUND'),

  // received payments (company-wide money: the ledger of discussion 80)
  c(
    'GET',
    '/received-payments',
    'payments:read',
    () => '/received-payments',
    'RECEIVED_PAYMENT_NOT_FOUND',
  ),
  c(
    'GET',
    '/received-payments/:id/neighbors',
    'payments:read',
    (_f, w) => `/received-payments/${w.receivedPayment}/neighbors`,
    'RECEIVED_PAYMENT_NOT_FOUND',
  ),
  c(
    'GET',
    '/received-payments/:id',
    'payments:read',
    (_f, w) => `/received-payments/${w.receivedPayment}`,
    'RECEIVED_PAYMENT_NOT_FOUND',
  ),
  c(
    'POST',
    '/received-payments',
    'payments:write',
    () => '/received-payments',
    'RECEIVED_PAYMENT_NOT_FOUND',
    {
      body: () => ({
        requestId: '6f9e2a4c-1b3d-4e5f-8a7b-9c0d1e2f3a4b',
        amountCents: 500,
        currency: 'USD',
        receivedAt: iso(-1),
        method: 'bank_transfer',
        reference: 'Matrix transfer',
      }),
    },
  ),
  c(
    'POST',
    '/received-payments/:id/allocations',
    'payments:write,invoices:read',
    (_f, w) => `/received-payments/${w.receivedPayment}/allocations`,
    'RECEIVED_PAYMENT_NOT_FOUND',
    {
      body: () => ({
        requestId: '7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d',
        allocations: [{ invoiceId: 'inv_zzzzzzzzzzzz', amountCents: 100 }],
      }),
      control: ctl(404, 'INVOICE_NOT_FOUND', 'the allocation names an invoice that does not exist'),
    },
  ),
  c(
    'POST',
    '/received-payments/:id/allocations/:allocationId/release',
    'payments:write,invoices:read',
    (_f, w) =>
      `/received-payments/${w.receivedPayment}/allocations/${String(w.paymentAllocation)}/release`,
    'RECEIVED_PAYMENT_NOT_FOUND',
    {
      body: () => ({ requestId: '8b2c3d4e-5f6a-4b7c-9d8e-1f2a3b4c5d6e', reason: 'Matrix release' }),
      control: { order: 1 },
    },
  ),
  c(
    'POST',
    '/received-payments/:id/refund',
    'payments:write',
    (_f, w) => `/received-payments/${w.receivedPayment}/refund`,
    'RECEIVED_PAYMENT_NOT_FOUND',
    {
      body: () => ({
        requestId: '9c3d4e5f-6a7b-4c8d-ae9f-2a3b4c5d6e7f',
        amountCents: 100,
        refundedAt: iso(0),
      }),
      control: { order: 2 },
    },
  ),
  c(
    'POST',
    '/received-payments/:id/reverse',
    'payments:write',
    (_f, w) => `/received-payments/${w.receivedPayment}/reverse`,
    'RECEIVED_PAYMENT_NOT_FOUND',
    {
      body: () => ({
        requestId: 'ad4e5f6a-7b8c-4d9e-8f0a-3b4c5d6e7f8a',
        reason: 'Matrix reversal',
      }),
      control: { order: 3 },
    },
  ),
  c(
    'GET',
    '/invoices/:id/payments',
    'invoices:read,payments:read',
    (_f, w) => `/invoices/${w.paymentInvoice}/payments`,
    'INVOICE_NOT_FOUND',
  ),
  c(
    'GET',
    '/invoices/:id/refunds',
    'invoices:read,payments:read',
    (_f, w) => `/invoices/${w.paymentInvoice}/refunds`,
    'INVOICE_NOT_FOUND',
  ),

  // AI insight suppression of a site
  s(
    'POST',
    '/sites/:id/ai-insights/suppress',
    'sites:write',
    (f) => `${sit(f)}/ai-insights/suppress`,
    'SITE_NOT_FOUND',
    { body: () => ({ reason: 'site isolation matrix' }) },
  ),
  s(
    'POST',
    '/sites/:id/ai-insights/resume',
    'sites:write',
    (f) => `${sit(f)}/ai-insights/resume`,
    'SITE_NOT_FOUND',
    { body: () => ({}) },
  ),

  // site simulation
  s(
    'GET',
    '/sites/:id/simulation',
    'stations:read',
    (f) => `${sit(f)}/simulation`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:id/simulation',
    'stations:write, loadManagement:write',
    (f) => `${sit(f)}/simulation`,
    'SITE_NOT_FOUND',
    {
      body: (_f, w) => ({ driverId: w.driver, cars: 1, runMinutes: 15 }),
      // The fixture site has no online simulator station: past the site check the start is refused.
      control: {
        status: 409,
        code: 'SITE_SIMULATION_UNAVAILABLE',
        reason:
          'the fixture site has no online simulator station, so a start is refused past the site check',
      },
    },
  ),
  s(
    'POST',
    '/sites/:id/simulation/stop',
    'stations:write, loadManagement:write',
    (f) => `${sit(f)}/simulation/stop`,
    'SITE_NOT_FOUND',
  ),

  // load management
  s(
    'GET',
    '/sites/:id/load-management',
    'loadManagement:read',
    (f) => `${sit(f)}/load-management`,
    'SITE_NOT_FOUND',
  ),
  s(
    'PUT',
    '/sites/:id/load-management',
    'loadManagement:write',
    (f) => `${sit(f)}/load-management`,
    'SITE_NOT_FOUND',
    { body: () => ({ strategy: 'equal_share', isEnabled: true }) },
  ),
  s(
    'GET',
    '/sites/:id/charging-plan',
    'loadManagement:read',
    (f) => `${sit(f)}/charging-plan`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:id/charging-plan/recalculate',
    'loadManagement:write',
    (f) => `${sit(f)}/charging-plan/recalculate`,
    'SITE_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(400, 'FLEET_CHARGING_DISABLED', 'fleet charging is off in the test database'),
    },
  ),
  s(
    'PATCH',
    '/sites/:id/stations/:stationId/load-priority',
    'loadManagement:write',
    (f) => `${sit(f)}/stations/${f.station}/load-priority`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ loadPriority: 2 }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/stations/${f.station}/load-priority`,
          body: () => ({ loadPriority: 2 }),
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'PATCH',
    '/sites/:id/stations/:stationId/load-min-power',
    'loadManagement:write',
    (f) => `${sit(f)}/stations/${f.station}/load-min-power`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ loadMinPowerKw: 4 }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/stations/${f.station}/load-min-power`,
          body: () => ({ loadMinPowerKw: 4 }),
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'PATCH',
    '/sites/:id/stations/:stationId/load-limit-method',
    'loadManagement:write',
    (f) => `${sit(f)}/stations/${f.station}/load-limit-method`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ method: 'evse_defaults_l0' }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/stations/${f.station}/load-limit-method`,
          body: () => ({ method: 'evse_defaults_l0' }),
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'PATCH',
    '/sites/:id/stations/:stationId/load-balancing-mode',
    'loadManagement:write',
    (f) => `${sit(f)}/stations/${f.station}/load-balancing-mode`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ mode: 'evse' }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/stations/${f.station}/load-balancing-mode`,
          body: () => ({ mode: 'evse' }),
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'PUT',
    '/sites/:id/stations/:stationId/load-limit-settings',
    'loadManagement:write',
    (f) => `${sit(f)}/stations/${f.station}/load-limit-settings`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ mode: 'evse', method: 'evse_defaults_l0' }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/stations/${f.station}/load-limit-settings`,
          body: () => ({ mode: 'evse', method: 'evse_defaults_l0' }),
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'GET',
    '/sites/:id/load-management/history',
    'loadManagement:read',
    (f) => `${sit(f)}/load-management/history`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/load-management/allocations',
    'loadManagement:read',
    (f) => `${sit(f)}/load-management/allocations`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/load-management/allocations/export',
    'loadManagement:read',
    (f) => `${sit(f)}/load-management/allocations/export`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/load-management/allocations/series',
    'loadManagement:read',
    (f) => `${sit(f)}/load-management/allocations/series`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/load-management/allocations/sessions',
    'loadManagement:read',
    (f) => `${sit(f)}/load-management/allocations/sessions`,
    'SITE_NOT_FOUND',
  ),

  // local auth list
  s(
    'GET',
    '/stations/:stationId/local-auth-list',
    'stations:read,tokens:read',
    (f) => `${st(f)}/local-auth-list`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/stations/:stationId/local-auth-list/available-tokens',
    'stations:read,tokens:read',
    (f) => `${st(f)}/local-auth-list/available-tokens`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/stations/:stationId/local-auth-list/push',
    'stations:write',
    (f) => `${st(f)}/local-auth-list/push`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}), control: ctl(400, 'STATION_OFFLINE', OFFLINE) },
  ),
  s(
    'POST',
    '/stations/:stationId/local-auth-list/add',
    'stations:write',
    (f) => `${st(f)}/local-auth-list/add`,
    'STATION_NOT_FOUND',
    { unsited: true, body: (_f, w) => ({ tokenIds: [w.token] }) },
  ),
  s(
    'POST',
    '/stations/:stationId/local-auth-list/remove',
    'stations:write',
    (f) => `${st(f)}/local-auth-list/remove`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ entryIds: [f.localAuthEntry] }),
      mixed: [
        {
          url: (a) => `/stations/${a.station}/local-auth-list/remove`,
          body: (_a, f) => ({ entryIds: [f.localAuthEntry] }),
          status: 400,
          code: 'NO_VALID_ENTRIES',
        },
      ],
    },
  ),

  // maintenance
  s(
    'GET',
    '/sites/:siteId/maintenance/events',
    'maintenance:read',
    (f) => `${sit(f)}/maintenance/events`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:siteId/maintenance/events/:id/stations',
    'maintenance:read',
    (f) => `${sit(f)}/maintenance/events/${f.maintenance}/stations`,
    'SITE_NOT_FOUND',
    {
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/maintenance/events/${f.maintenance}/stations`,
          code: 'MAINTENANCE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'POST',
    '/sites/:siteId/maintenance/events',
    'maintenance:write',
    (f) => `${sit(f)}/maintenance/events`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ eventType: 'one_off', plannedStartAt: iso(24), plannedEndAt: iso(26) }),
      control: {
        body: () => ({ eventType: 'one_off', plannedStartAt: iso(48), plannedEndAt: iso(50) }),
      },
    },
  ),
  s(
    'GET',
    '/sites/:siteId/maintenance/events/:id',
    'maintenance:read',
    (f) => `${sit(f)}/maintenance/events/${f.maintenance}`,
    'SITE_NOT_FOUND',
    {
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/maintenance/events/${f.maintenance}`,
          code: 'MAINTENANCE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'PATCH',
    '/sites/:siteId/maintenance/events/:id',
    'maintenance:write',
    (f) => `${sit(f)}/maintenance/events/${f.maintenance}`,
    'SITE_NOT_FOUND',
    { body: () => ({ reason: 'Changed' }) },
  ),
  s(
    'POST',
    '/sites/:siteId/maintenance/events/:id/cancel',
    'maintenance:write',
    (f) => `${sit(f)}/maintenance/events/${f.maintenance}/cancel`,
    'SITE_NOT_FOUND',
    { body: () => ({}), control: { order: 1 } },
  ),
  s(
    'POST',
    '/sites/:siteId/maintenance/events/:id/add-stations',
    'maintenance:write',
    (f) => `${sit(f)}/maintenance/events/${f.maintenance}/add-stations`,
    'SITE_NOT_FOUND',
    {
      body: (f) => ({ stationIds: [f.station] }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/maintenance/events/${f.maintenance}/add-stations`,
          body: (a) => ({ stationIds: [a.station] }),
          code: 'MAINTENANCE_NOT_FOUND',
        },
        {
          url: (a) => `/sites/${a.site}/maintenance/events/${a.maintenance}/add-stations`,
          body: (_a, f) => ({ stationIds: [f.station] }),
          status: 400,
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'POST',
    '/sites/:siteId/maintenance/events/:id/remove-stations',
    'maintenance:write',
    (f) => `${sit(f)}/maintenance/events/${f.maintenance}/remove-stations`,
    'SITE_NOT_FOUND',
    {
      body: (f) => ({ stationIds: [f.station] }),
      control: {
        // The event covers every station of the site, and the last one cannot
        // be removed: give the site a second station first.
        setup: async (f, _w, tools) => {
          await tools.extraStation(f.site, 'MNT-REMOVE');
        },
      },
    },
  ),
  s(
    'GET',
    '/sites/:siteId/maintenance/status',
    'maintenance:read',
    (f) => `${sit(f)}/maintenance/status`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:siteId/maintenance/station-preview',
    'maintenance:read',
    (f) => `${sit(f)}/maintenance/station-preview?startAt=${iso(24)}&endAt=${iso(26)}`,
    'SITE_NOT_FOUND',
  ),

  // NEVI
  l('/nevi/station-data', 'reports:read', undefined, { unsited: true }),
  s(
    'PUT',
    '/nevi/station-data/:stationId',
    'reports:write',
    (f) => `/nevi/station-data/${f.station}`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}) },
  ),
  l('/nevi/excluded-downtime', 'reports:read', undefined, { unsited: true }),
  s(
    'POST',
    '/nevi/excluded-downtime',
    'reports:write',
    () => '/nevi/excluded-downtime',
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({
        stationId: f.station,
        evseId: f.evse,
        reason: 'utility_outage',
        startedAt: iso(-2),
      }),
    },
  ),
  s(
    'PATCH',
    '/nevi/excluded-downtime/:id',
    'reports:write',
    (f) => `/nevi/excluded-downtime/${f.downtime}`,
    'DOWNTIME_NOT_FOUND',
    { body: () => ({ notes: 'Changed' }) },
  ),
  s(
    'DELETE',
    '/nevi/excluded-downtime/:id',
    'reports:write',
    (f) => `/nevi/excluded-downtime/${f.downtime}`,
    'DOWNTIME_NOT_FOUND',
  ),

  // notifications (company-wide)
  c(
    'PUT',
    '/ocpp-event-settings',
    'notifications:write',
    () => '/ocpp-event-settings',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ eventType: 'station.Disconnected' }),
    },
  ),
  c(
    'DELETE',
    '/ocpp-event-settings',
    'notifications:write',
    () => '/ocpp-event-settings?eventType=station.Disconnected&channel=email',
    'SETTING_NOT_FOUND',
  ),
  c('GET', '/notifications', 'notifications:read', () => '/notifications', 'MESSAGE_NOT_FOUND'),
  c(
    'POST',
    '/notifications/test',
    'notifications:write',
    () => '/notifications/test',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ channel: 'email', recipient: 'test@example.com' }),
      control: ctl(
        400,
        'EMAIL_NOT_CONFIGURED',
        'no SMTP server is configured in the test database',
      ),
    },
  ),
  c(
    'PUT',
    '/driver-event-settings',
    'notifications:write',
    () => '/driver-event-settings',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ eventType: 'session.Started', isEnabled: false }),
    },
  ),
  c(
    'PUT',
    '/driver-event-settings/mandatory',
    'notifications:write',
    () => '/driver-event-settings/mandatory',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ eventType: 'session.Faulted', email: true }),
    },
  ),
  c(
    'PUT',
    '/notification-templates',
    'notifications:write',
    () => '/notification-templates',
    'TEMPLATE_NOT_FOUND',
    {
      body: () => ({ eventType: 'session.Started', channel: 'email', language: 'en' }),
    },
  ),
  c(
    'DELETE',
    '/notification-templates',
    'notifications:write',
    () => '/notification-templates?eventType=session.Started&channel=email&language=en',
    'TEMPLATE_NOT_FOUND',
  ),

  // OCPI
  l('/ocpi/cdrs', 'roaming:read', undefined, { unsited: true }),
  s('POST', '/ocpi/cdrs/credit', 'roaming:write', () => '/ocpi/cdrs/credit', 'CDR_NOT_FOUND', {
    unsited: true,
    body: (f) => ({ originalCdrId: f.cdr, reason: 'Credit' }),
  }),
  s(
    'POST',
    '/ocpi/cdrs/:id/reissue',
    'roaming:write',
    (f) => `/ocpi/cdrs/${f.cdr}/reissue`,
    'CDR_NOT_FOUND',
    { unsited: true, body: () => ({ reason: 'Reissue' }) },
  ),
  s(
    'POST',
    '/ocpi/cdrs/:id/push',
    'roaming:write',
    (f) => `/ocpi/cdrs/${f.cdr}/push`,
    'CDR_NOT_FOUND',
    {
      unsited: true,
      control: {
        status: 409,
        code: 'CDR_PUSH_NOT_FAILED',
        reason:
          'the test CDR was never pushed, so it cannot be retried; checked after the site check',
      },
    },
  ),
  s(
    'POST',
    '/ocpi/cdrs/:id/settle',
    'roaming:write',
    (f) => `/ocpi/cdrs/${f.cdr}/settle`,
    'CDR_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ reason: 'Settled by bank transfer' }),
      control: {
        status: 409,
        code: 'CDR_CREDIT_NOT_OPEN',
        reason: 'the test CDR is a charge, not a credit; checked after the site check',
      },
    },
  ),
  l('/ocpi/locations', 'roaming:read'),
  s(
    'GET',
    '/ocpi/locations/:siteId',
    'roaming:read',
    (f) => `/ocpi/locations/${f.site}`,
    'SITE_NOT_FOUND',
  ),
  s(
    'PUT',
    '/ocpi/locations/:siteId',
    'roaming:write',
    (f) => `/ocpi/locations/${f.site}`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ isPublished: true }),
    },
  ),
  l('/ocpi/sessions', 'roaming:read'),
  c('GET', '/ocpi/partners', 'roaming:read', () => '/ocpi/partners', 'PARTNER_NOT_FOUND'),
  c(
    'GET',
    '/ocpi/partners/:id',
    'roaming:read',
    (_f, w) => `/ocpi/partners/${w.partner}`,
    'PARTNER_NOT_FOUND',
  ),
  c('POST', '/ocpi/partners', 'roaming:write', () => '/ocpi/partners', 'PARTNER_NOT_FOUND', {
    body: () => ({ name: 'New partner', countryCode: 'DE', partyId: 'XYZ' }),
  }),
  c(
    'PATCH',
    '/ocpi/partners/:id',
    'roaming:write',
    (_f, w) => `/ocpi/partners/${w.partner}`,
    'PARTNER_NOT_FOUND',
    {
      body: () => ({}),
    },
  ),
  c(
    'DELETE',
    '/ocpi/partners/:id',
    'roaming:write',
    (_f, w) => `/ocpi/partners/${w.partner}`,
    'PARTNER_NOT_FOUND',
  ),
  c(
    'POST',
    '/ocpi/partners/:id/register',
    'roaming:write',
    (_f, w) => `/ocpi/partners/${w.partner}/register`,
    'PARTNER_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(409, 'PARTNER_ALREADY_CONNECTED', 'the seeded partner is connected'),
    },
  ),
  c(
    'POST',
    '/ocpi/partners/:id/registration-token',
    'roaming:write',
    (_f, w) => `/ocpi/partners/${w.partner}/registration-token`,
    'PARTNER_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(409, 'PARTNER_ALREADY_CONNECTED', 'the seeded partner is connected'),
    },
  ),
  c(
    'POST',
    '/ocpi/partners/:id/sync/:module',
    'roaming:write',
    (_f, w) => `/ocpi/partners/${w.partner}/sync/locations`,
    'PARTNER_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'GET',
    '/ocpi/partners/:id/neighbors',
    'roaming:read',
    (_f, w) => `/ocpi/partners/${w.partner}/neighbors`,
    'PARTNER_NOT_FOUND',
  ),
  c('GET', '/ocpi/sync-log', 'roaming:read', () => '/ocpi/sync-log', 'PARTNER_NOT_FOUND'),
  c(
    'GET',
    '/ocpi/tariff-mappings',
    'roaming:read',
    () => '/ocpi/tariff-mappings',
    'MAPPING_NOT_FOUND',
  ),
  c(
    'GET',
    '/ocpi/tariff-mappings/:id',
    'roaming:read',
    (_f, w) => `/ocpi/tariff-mappings/${String(w.tariffMapping)}`,
    'MAPPING_NOT_FOUND',
  ),
  c(
    'POST',
    '/ocpi/tariff-mappings',
    'roaming:write',
    () => '/ocpi/tariff-mappings',
    'MAPPING_NOT_FOUND',
    {
      body: (_f, w) => ({ ocpiTariffId: 'TARIFF-2', tariffId: w.tariff, partnerId: w.partner }),
    },
  ),
  c(
    'PATCH',
    '/ocpi/tariff-mappings/:id',
    'roaming:write',
    (_f, w) => `/ocpi/tariff-mappings/${String(w.tariffMapping)}`,
    'MAPPING_NOT_FOUND',
    {
      body: () => ({}),
    },
  ),
  c(
    'DELETE',
    '/ocpi/tariff-mappings/:id',
    'roaming:write',
    (_f, w) => `/ocpi/tariff-mappings/${String(w.tariffMapping)}`,
    'MAPPING_NOT_FOUND',
    { control: { order: 990 } },
  ),

  // OCPP commands (one representative per family; all share commandRoute)
  s(
    'POST',
    '/ocpp/commands/*/*',
    'stations:write',
    () => '/ocpp/commands/v21/Reset',
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ stationId: f.ocpp, type: 'Immediate' }),
    },
  ),
  s(
    'POST',
    '/ocpp/commands/v21/GetVariables',
    'stations:write',
    () => '/ocpp/commands/v21/GetVariables',
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({
        stationId: f.ocpp,
        getVariableData: [
          { component: { name: 'OCPPCommCtrlr' }, variable: { name: 'HeartbeatInterval' } },
        ],
      }),
    },
  ),

  // conformance (company-wide write)
  c('POST', '/octt/runs', 'conformance:write', () => '/octt/runs', 'OCTT_RUN_NOT_FOUND', {
    body: () => ({}),
  }),

  // panels
  s(
    'POST',
    '/sites/:siteId/panels',
    'loadManagement:write',
    (f) => `${sit(f)}/panels`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ name: 'Panel X', breakerRatingAmps: 100, voltageV: 240, phases: 1 }),
    },
  ),
  s(
    'GET',
    '/sites/:siteId/panels',
    'loadManagement:read',
    (f) => `${sit(f)}/panels`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:siteId/panels/:panelId',
    'loadManagement:read',
    (f) => `${sit(f)}/panels/${f.panel}`,
    'SITE_NOT_FOUND',
    { mixed: [{ url: (a, f) => `/sites/${a.site}/panels/${f.panel}`, code: 'PANEL_NOT_FOUND' }] },
  ),
  s(
    'PATCH',
    '/sites/:siteId/panels/:panelId',
    'loadManagement:write',
    (f) => `${sit(f)}/panels/${f.panel}`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ name: 'Renamed' }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/panels/${f.panel}`,
          body: () => ({ name: 'Renamed' }),
          code: 'PANEL_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'DELETE',
    '/sites/:siteId/panels/:panelId',
    'loadManagement:write',
    (f) => `${sit(f)}/panels/${f.panel}`,
    'SITE_NOT_FOUND',
  ),

  // transformers
  s(
    'GET',
    '/sites/:siteId/transformers',
    'loadManagement:read',
    (f) => `${sit(f)}/transformers`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:siteId/transformers',
    'loadManagement:write',
    (f) => `${sit(f)}/transformers`,
    'SITE_NOT_FOUND',
    { body: () => ({ kind: 'service', name: 'Transformer X', ratedKva: 300 }) },
  ),
  s(
    'PATCH',
    '/sites/:siteId/transformers/:transformerId',
    'loadManagement:write',
    (f) => `${sit(f)}/transformers/${f.transformer}`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ name: 'Renamed' }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/transformers/${f.transformer}`,
          body: () => ({ name: 'Renamed' }),
          code: 'TRANSFORMER_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'DELETE',
    '/sites/:siteId/transformers/:transformerId',
    'loadManagement:write',
    (f) => `${sit(f)}/transformers/${f.transformer}`,
    'SITE_NOT_FOUND',
    {
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/transformers/${f.transformer}`,
          code: 'TRANSFORMER_NOT_FOUND',
        },
      ],
    },
  ),

  // Station Unit budgets: the site check answers first; the matrix fixtures
  // hold no unit, so the own-site control ends at the unit lookup.
  s(
    'GET',
    '/sites/:id/stations/:stationId/unit-budgets',
    'loadManagement:read',
    (f) => `${sit(f)}/stations/${f.station}/unit-budgets`,
    'SITE_NOT_FOUND',
    {
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/stations/${f.station}/unit-budgets`,
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'PUT',
    '/sites/:id/stations/:stationId/units/:unitId/load-budget',
    'loadManagement:write',
    (f) => `${sit(f)}/stations/${f.station}/units/unt_000000000000/load-budget`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ kind: 'ac', maxCurrentA: 32, phases: 3 }),
      control: ctl(404, 'STATION_UNIT_NOT_FOUND', NO_UNIT),
      mixed: [
        {
          url: (a, f) =>
            `/sites/${a.site}/stations/${f.station}/units/unt_000000000000/load-budget`,
          body: () => ({ kind: 'ac', maxCurrentA: 32, phases: 3 }),
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'DELETE',
    '/sites/:id/stations/:stationId/units/:unitId/load-budget',
    'loadManagement:write',
    (f) => `${sit(f)}/stations/${f.station}/units/unt_000000000000/load-budget`,
    'SITE_NOT_FOUND',
    {
      control: ctl(404, 'STATION_UNIT_NOT_FOUND', NO_UNIT),
      mixed: [
        {
          url: (a, f) =>
            `/sites/${a.site}/stations/${f.station}/units/unt_000000000000/load-budget`,
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),

  // batteries and solar
  s(
    'GET',
    '/sites/:siteId/energy-assets',
    'loadManagement:read',
    (f) => `${sit(f)}/energy-assets`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:siteId/energy-assets',
    'loadManagement:write',
    (f) => `${sit(f)}/energy-assets`,
    'SITE_NOT_FOUND',
    { body: () => ({ type: 'battery', name: 'Battery X', capacityKwh: 100 }) },
  ),
  s(
    'PATCH',
    '/sites/:siteId/energy-assets/:assetId',
    'loadManagement:write',
    (f) => `${sit(f)}/energy-assets/${f.energyAsset}`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ name: 'Renamed' }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/energy-assets/${f.energyAsset}`,
          body: () => ({ name: 'Renamed' }),
          code: 'ENERGY_ASSET_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'DELETE',
    '/sites/:siteId/energy-assets/:assetId',
    'loadManagement:write',
    (f) => `${sit(f)}/energy-assets/${f.energyAsset}`,
    'SITE_NOT_FOUND',
    {
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/energy-assets/${f.energyAsset}`,
          code: 'ENERGY_ASSET_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'PUT',
    '/sites/:siteId/energy-assets/:assetId/reading',
    'loadManagement:write',
    (f) => `${sit(f)}/energy-assets/${f.energyAsset}/reading`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ reportedAt: new Date().toISOString(), powerKw: 50 }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/energy-assets/${f.energyAsset}/reading`,
          body: () => ({ reportedAt: new Date().toISOString(), powerKw: 50 }),
          code: 'ENERGY_ASSET_NOT_FOUND',
        },
      ],
    },
  ),

  // payments
  s(
    'GET',
    '/sites/:id/payment-config',
    'payments:read',
    (f) => `${sit(f)}/payment-config`,
    'SITE_NOT_FOUND',
  ),
  s(
    'PUT',
    '/sites/:id/payment-config',
    'payments:write',
    (f) => `${sit(f)}/payment-config`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ enabled: false }),
    },
  ),
  s(
    'DELETE',
    '/sites/:id/payment-config',
    'payments:write',
    (f) => `${sit(f)}/payment-config`,
    'SITE_NOT_FOUND',
  ),
  l('/sites/payment-configs', 'payments:read'),
  s(
    'POST',
    '/sessions/:id/pre-authorize',
    'payments:write',
    (f) => `/sessions/${f.session}/pre-authorize`,
    'SESSION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ paymentMethodId: 1 }),
      control: ctl(400, 'PRE_AUTH_FAILED', 'the seeded session already has a payment record'),
    },
  ),
  s(
    'POST',
    '/sessions/:id/capture',
    'payments:write',
    // The pre-authorized session: without the site check the capture would
    // reach the hold (400 MISSING_PAYMENT_INTENT) instead of 404.
    (f) => `/sessions/${f.preAuthSession}/capture`,
    'NO_PRE_AUTH',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(400, 'MISSING_PAYMENT_INTENT', NO_PROVIDER_PAYMENT),
    },
  ),
  s(
    'POST',
    '/sessions/:id/refund',
    'payments:write',
    (f) => `/sessions/${f.session}/refund`,
    'PAYMENT_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(400, 'MISSING_PAYMENT_INTENT', NO_PROVIDER_PAYMENT),
    },
  ),
  s(
    'GET',
    '/reservations/:id/fee-payments',
    'payments:read',
    (f) => `/reservations/${f.reservation}/fee-payments`,
    'RESERVATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/reservations/:id/fee-payments/:paymentId/refund',
    'payments:write',
    (f) => `/reservations/${f.reservation}/fee-payments/${String(f.feePayment)}/refund`,
    'PAYMENT_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(400, 'MISSING_PAYMENT_INTENT', NO_PROVIDER_PAYMENT),
      mixed: [
        {
          url: (a, f) =>
            `/reservations/${a.reservation}/fee-payments/${String(f.feePayment)}/refund`,
          body: () => ({}),
          code: 'PAYMENT_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'GET',
    '/sessions/:id/payment',
    'payments:read',
    (f) => `/sessions/${f.session}/payment`,
    'PAYMENT_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/payments/:id/retry-capture',
    'payments:write',
    (f) => `/payments/${String(f.payment)}/retry-capture`,
    'PAYMENT_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(409, 'PAYMENT_RECORD_NOT_RECOVERABLE', NO_PROVIDER_PAYMENT),
    },
  ),
  s(
    'POST',
    '/payments/:id/settle-request',
    'payments:write',
    (f) => `/payments/${String(f.payment)}/settle-request`,
    'PAYMENT_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ outcome: 'not_taken', requestedAt: '2026-01-01T00:00:00.000Z' }),
      control: ctl(
        409,
        'PAYMENT_REQUEST_CLOSED',
        'the payment of the fixture has no request without an answer',
      ),
    },
  ),
  l('/payments', 'payments:read', undefined, { unsited: true }),

  // payout accounts
  s(
    'GET',
    '/sites/:id/payout-account',
    'payments:read',
    (f) => `${sit(f)}/payout-account`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:id/payout-account',
    'payments:write',
    (f) => `${sit(f)}/payout-account`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ contactEmail: 'owner@example.com' }),
      control: ctl(400, 'PAYMENT_PROVIDER_NOT_CONFIGURED', NO_PROVIDER),
    },
  ),
  s(
    'POST',
    '/sites/:id/payout-account/refresh',
    'payments:write',
    (f) => `${sit(f)}/payout-account/refresh`,
    'SITE_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(409, 'PAYOUT_ACCOUNT_NOT_READY', 'site A has no payout account'),
    },
  ),
  s(
    'POST',
    '/sites/:id/payout-account/invite',
    'payments:write',
    (f) => `${sit(f)}/payout-account/invite`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ send: 'none' }),
      control: ctl(409, 'PAYOUT_ACCOUNT_NOT_READY', 'site A has no payout account'),
    },
  ),

  // Plug and Charge
  l('/pnc/csr-requests', 'certificates:read', undefined, { unsited: true }),
  s(
    'POST',
    '/pnc/csr-requests/:id/sign',
    'certificates:write',
    (f) => `/pnc/csr-requests/${String(f.csr)}/sign`,
    'CSR_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ signedCertificateChain: TEST_CSR_CERTIFICATE_PEM }),
    },
  ),
  s(
    'POST',
    '/pnc/csr-requests/:id/reject',
    'certificates:write',
    // A second pending CSR: the sign control consumes the first.
    (f) => `/pnc/csr-requests/${String(f.csr2)}/reject`,
    'CSR_NOT_FOUND',
    { unsited: true, body: () => ({}) },
  ),
  l('/pnc/station-certificates', 'certificates:read', undefined, { unsited: true }),
  l('/certificates/devices', 'certificates:read', undefined, { unsited: true }),
  l('/certificates/summary', 'certificates:read', undefined, {
    counts: [{ path: 'none', all: 5, a: 2 }],
  }),
  l('/certificate-batches', 'certificates:read'),
  s(
    'GET',
    '/certificate-batches/:id',
    'certificates:read',
    (f) => `/certificate-batches/${f.certificateBatch}`,
    'CERTIFICATE_BATCH_NOT_FOUND',
  ),
  s(
    'GET',
    '/certificate-batches/:id/chargers',
    'certificates:read',
    (f) => `/certificate-batches/${f.certificateBatch}/chargers`,
    'CERTIFICATE_BATCH_NOT_FOUND',
  ),
  s(
    'POST',
    '/certificate-batches/:id/pause',
    'certificates:write, stations:write, settings.stationConfig:write',
    (f) => `/certificate-batches/${f.certificateBatch}/pause`,
    'CERTIFICATE_BATCH_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'POST',
    '/certificate-batches/:id/resume',
    'certificates:write, stations:write, settings.stationConfig:write',
    (f) => `/certificate-batches/${f.certificateBatch}/resume`,
    'CERTIFICATE_BATCH_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'POST',
    '/certificate-batches/:id/cancel',
    'certificates:write, stations:write, settings.stationConfig:write',
    (f) => `/certificate-batches/${f.certificateBatch}/cancel`,
    'CERTIFICATE_BATCH_NOT_FOUND',
    { body: () => ({}) },
  ),

  // pricing (writes and audit are company-wide)
  c(
    'POST',
    '/pricing-groups',
    'pricing:write',
    () => '/pricing-groups',
    'PRICING_GROUP_NOT_FOUND',
    {
      body: () => ({ name: 'New group' }),
    },
  ),
  c(
    'PATCH',
    '/pricing-groups/:id',
    'pricing:write',
    (_f, w) => `/pricing-groups/${w.pricingGroup}`,
    'PRICING_GROUP_NOT_FOUND',
    {
      body: () => ({ name: 'Renamed' }),
    },
  ),
  c(
    'DELETE',
    '/pricing-groups/:id',
    'pricing:write',
    (_f, w) => `/pricing-groups/${w.pricingGroup}`,
    'PRICING_GROUP_NOT_FOUND',
    {
      control: {
        // A group in use is deleted only with its users confirmed.
        url: (_f, w) =>
          `/pricing-groups/${w.pricingGroup}?confirmedStations=9&confirmedSites=9&confirmedDrivers=9&confirmedFleets=9&confirmedRoamingTariffs=9`,
      },
    },
  ),
  c(
    'POST',
    '/pricing-groups/:id/tariffs',
    'pricing:write',
    (_f, w) => `/pricing-groups/${w.pricingGroup}/tariffs`,
    'TARIFF_NOT_FOUND',
    {
      body: () => ({
        name: 'Weekend night',
        restrictions: { daysOfWeek: [6], timeRange: { startTime: '00:00', endTime: '06:00' } },
      }),
    },
  ),
  c(
    'PATCH',
    '/pricing-groups/:id/tariffs/:tariffId',
    'pricing:write',
    (_f, w) => `/pricing-groups/${w.pricingGroup}/tariffs/${w.tariff}`,
    'TARIFF_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'DELETE',
    '/pricing-groups/:id/tariffs/:tariffId',
    'pricing:write',
    (_f, w) => `/pricing-groups/${w.pricingGroup}/tariffs/${w.tariff}`,
    'TARIFF_NOT_FOUND',
  ),
  c('GET', '/pricing-audit', 'pricing:read', () => '/pricing-audit', 'PRICING_NOT_FOUND'),
  s(
    'GET',
    '/stations/:id/active-tariff',
    'pricing:read',
    (f) => `${st(f)}/active-tariff`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),

  // reports
  l('/reports', 'reports:read'),
  s('GET', '/reports/:id', 'reports:read', (f) => `/reports/${f.report}`, 'REPORT_NOT_FOUND'),
  s(
    'GET',
    '/reports/:id/download',
    'reports:read',
    (f) => `/reports/${f.report}/download`,
    'REPORT_NOT_FOUND',
  ),
  s('POST', '/reports/generate', 'reports:write', () => '/reports/generate', 'SITE_NOT_FOUND', {
    body: (f) => ({
      name: 'Foreign',
      reportType: 'sessions',
      format: 'csv',
      filters: { siteId: f.site },
    }),
  }),
  s('DELETE', '/reports/:id', 'reports:write', (f) => `/reports/${f.report}`, 'REPORT_NOT_FOUND'),
  l('/report-schedules', 'reports:read'),
  s('POST', '/report-schedules', 'reports:write', () => '/report-schedules', 'SITE_NOT_FOUND', {
    body: (f) => ({
      name: 'Foreign',
      reportType: 'sessions',
      format: 'csv',
      frequency: 'daily',
      filters: { siteId: f.site },
    }),
  }),
  s(
    'PATCH',
    '/report-schedules/:id',
    'reports:write',
    (f) => `/report-schedules/${f.schedule}`,
    'SCHEDULE_NOT_FOUND',
    {
      body: () => ({ recipientEmails: ['attacker@example.com'] }),
    },
  ),
  s(
    'DELETE',
    '/report-schedules/:id',
    'reports:write',
    (f) => `/report-schedules/${f.schedule}`,
    'SCHEDULE_NOT_FOUND',
  ),
  s(
    'POST',
    '/report-schedules/:id/run-now',
    'reports:write',
    (f) => `/report-schedules/${f.schedule}/run-now`,
    'SCHEDULE_NOT_FOUND',
    { body: () => ({}) },
  ),

  // reservations
  l('/reservations', 'reservations:read', undefined, { unsited: true }),
  s(
    'GET',
    '/reservations/:id',
    'reservations:read',
    (f) => `/reservations/${f.reservation}`,
    'RESERVATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/reservations/:id/audit',
    'reservations:read',
    (f) => `/reservations/${f.reservation}/audit`,
    'RESERVATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/reservations/:id/commands',
    'reservations:read',
    (f) => `/reservations/${f.reservation}/commands`,
    'RESERVATION_NOT_FOUND',
    { unsited: true },
  ),
  s('POST', '/reservations', 'reservations:write', () => '/reservations', 'STATION_NOT_FOUND', {
    unsited: true,
    body: (f) => ({ stationId: f.ocpp, expiresAt: iso(2) }),
    control: ctl(400, 'STATION_OFFLINE', OFFLINE),
  }),
  s(
    'PATCH',
    '/reservations/:id',
    'reservations:write',
    (f) => `/reservations/${f.reservation}`,
    'RESERVATION_NOT_FOUND',
    {
      unsited: true,
      // Inside reservation.maxHours (3) from the seeded start: an edit
      // follows the create window rules. An active reservation needs its station online.
      body: () => ({ expiresAt: iso(2.5) }),
      control: ctl(400, 'STATION_OFFLINE', OFFLINE),
    },
  ),
  s(
    'DELETE',
    '/reservations/:id',
    'reservations:write',
    (f) => `/reservations/${f.reservation}`,
    'RESERVATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/reservations/:id/reassign',
    'reservations:write',
    (f) => `/reservations/${f.reservation}/reassign`,
    'RESERVATION_NOT_FOUND',
    {
      unsited: true,
      body: (_f, w) => ({ newStationOcppId: w.A.ocpp }),
      control: ctl(400, 'VALIDATION_ERROR', 'the reservation is already on station A'),
      mixed: [
        {
          url: (a) => `/reservations/${a.reservation}/reassign`,
          body: (_a, f) => ({ newStationOcppId: f.ocpp }),
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'GET',
    '/reservations/:id/neighbors',
    'reservations:read',
    (f) => `/reservations/${f.reservation}/neighbors`,
    'RESERVATION_NOT_FOUND',
    { unsited: true },
  ),

  // sessions and transactions
  l('/sessions', 'sessions:read', undefined, { unsited: true }),
  l('/sessions/export', 'sessions:read', undefined, { unsited: true }),
  s('GET', '/sessions/:id', 'sessions:read', (f) => `/sessions/${f.session}`, 'SESSION_NOT_FOUND', {
    unsited: true,
  }),
  s(
    'GET',
    '/sessions/:id/transaction-events',
    'sessions:read',
    (f) => `/sessions/${f.session}/transaction-events`,
    'SESSION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/sessions/:id/meter-values',
    'sessions:read',
    (f) => `/sessions/${f.session}/meter-values`,
    'SESSION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'PUT',
    '/sessions/:id/vehicle',
    'sessions:write',
    (f) => `/sessions/${f.session}/vehicle`,
    'SESSION_NOT_FOUND',
    {
      unsited: true,
      body: (_f, w) => ({ vehicleId: w.vehicle }),
      control: ctl(409, 'SESSION_NOT_ACTIVE', 'the seeded session is not active'),
    },
  ),
  s(
    'POST',
    '/sessions/:id/end',
    'sessions:write',
    (f) => `/sessions/${f.session}/end`,
    'SESSION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(409, 'SESSION_NOT_ACTIVE', 'the seeded session is not active'),
    },
  ),
  s(
    'POST',
    '/sessions/:id/check-billing',
    'sessions:write',
    (f) => `/sessions/${f.session}/check-billing`,
    'SESSION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/sessions/:id/rebill',
    'payments:write',
    (f) => `/sessions/${f.session}/rebill`,
    'SESSION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(
        409,
        'SESSION_REBILL_NOT_ELIGIBLE',
        'the seeded session is not eligible for re-billing',
      ),
    },
  ),
  s(
    'POST',
    '/sessions/:id/vehicle-claim',
    'drivers:write',
    (f) => `/sessions/${f.session}/vehicle-claim`,
    'SESSION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ vehicle: { make: 'Matrix', model: 'Vehicle' } }),
      control: ctl(
        409,
        'SESSION_NO_VEHICLE_ID',
        'the seeded session has no vehicle id from the charger',
      ),
    },
  ),
  s(
    'GET',
    '/sessions/:id/neighbors',
    'sessions:read',
    (f) => `/sessions/${f.session}/neighbors`,
    'SESSION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  l('/transactions', 'sessions:read', undefined, { unsited: true }),
  s(
    'GET',
    '/transactions/by-session/:sessionId',
    'sessions:read',
    (f) => `/transactions/by-session/${f.session}`,
    'SESSION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/transactions/by-transaction-id/:transactionId',
    'sessions:read',
    (f) => `/transactions/by-transaction-id/${f.transactionId}?stationId=${f.ocpp}`,
    'TRANSACTION_NOT_FOUND',
    { unsited: true },
  ),

  // sites
  l('/sites', 'sites:read'),
  // Basic-info picker lookups (D28): sites:search and stations:search, implied by the read.
  l('/lookups/sites', 'sites:search'),
  s(
    'GET',
    '/lookups/sites/:id',
    'sites:search',
    (f) => `/lookups/sites/${f.site}`,
    'SITE_NOT_FOUND',
  ),
  l('/lookups/stations', 'stations:search', undefined, { unsited: true }),
  s(
    'GET',
    '/lookups/stations/:id',
    'stations:search',
    (f) => `/lookups/stations/${f.station}`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  l('/sites/filter-options', 'sites:read', undefined, {
    counts: [{ path: 'locations.length', all: 2, a: 1 }],
  }),
  l('/sites/export', 'sites:read'),
  // A 200 with per-row errors: the refused row names the station, nothing else.
  s('POST', '/sites/import', 'sites:write', () => '/sites/import', '', {
    unsited: true,
    status: 200,
    body: (f, w) => ({
      rows: [
        { siteName: w.A.siteName, stationId: f.ocpp, evseId: 2, connectorId: 1, maxPowerKw: 22 },
      ],
      updateExisting: true,
    }),
    expectText: (f) => `station "${f.ocpp}" cannot be imported`,
    noSitesText: (_f, w) => `no access to site "${w.A.siteName}"`,
  }),
  s('GET', '/sites/:id', 'sites:read', (f) => sit(f), 'SITE_NOT_FOUND'),
  // AI usage: site rows follow the scope; company totals, usage that belongs to
  // no site and the top users are null for restricted users (104-ai-usage, TC-AI-US-07).
  l('/ai/usage', 'aiUsage:read'),
  s(
    'GET',
    '/ai/usage/sites/:siteId',
    'aiUsage:read',
    (f) => `/ai/usage/sites/${f.site}`,
    'SITE_NOT_FOUND',
  ),
  c('POST', '/sites', 'sites:write', () => '/sites', 'SITE_NOT_FOUND', {
    body: () => ({ name: 'Created by matrix' }),
  }),
  s('PATCH', '/sites/:id', 'sites:write', (f) => sit(f), 'SITE_NOT_FOUND', {
    body: () => ({ name: 'Renamed' }),
  }),
  s(
    'GET',
    '/sites/:id/data-plan-impact',
    'sites:read',
    (f) => `${sit(f)}/data-plan-impact?dataPlan=cellular`,
    'SITE_NOT_FOUND',
  ),
  s('DELETE', '/sites/:id', 'sites:write', (f) => sit(f), 'SITE_NOT_FOUND', {
    control: ctl(409, 'SITE_HAS_STATIONS', 'the controls create stations in site A'),
  }),
  s('GET', '/sites/:id/metrics', 'sites:read', (f) => `${sit(f)}/metrics`, 'SITE_NOT_FOUND'),
  s('GET', '/sites/:id/stations', 'sites:read', (f) => `${sit(f)}/stations`, 'SITE_NOT_FOUND'),
  s(
    'GET',
    '/sites/:id/energy-history',
    'sites:read',
    (f) => `${sit(f)}/energy-history`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/revenue-history',
    'sites:read',
    (f) => `${sit(f)}/revenue-history`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/popular-times',
    'sites:read',
    (f) => `${sit(f)}/popular-times`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/meter-values',
    'sites:read',
    (f) => `${sit(f)}/meter-values`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/sessions',
    'sites:read,sessions:read',
    (f) => `${sit(f)}/sessions`,
    'SITE_NOT_FOUND',
  ),
  s('GET', '/sites/:id/layout', 'sites:read', (f) => `${sit(f)}/layout`, 'SITE_NOT_FOUND'),
  s(
    'GET',
    '/sites/:id/ocpp-messages',
    'stations:read',
    (f) => `${sit(f)}/ocpp-messages`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/layout/replay',
    'sites:read',
    // Yesterday in UTC is never a future day in the fixture site's timezone.
    (f) =>
      `${sit(f)}/layout/replay?date=${new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)}`,
    'SITE_NOT_FOUND',
  ),
  // site layout design
  s(
    'GET',
    '/sites/:id/layout-design',
    'sites:read',
    (f) => `${sit(f)}/layout-design`,
    'SITE_NOT_FOUND',
  ),
  s(
    'PUT',
    '/sites/:id/layout-design',
    'sites:write',
    (f) => `${sit(f)}/layout-design`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ revision: 1, document: layoutDesign(null) }),
      // A's design naming B's floor plan picture.
      mixed: [
        {
          url: (a) => `/sites/${a.site}/layout-design`,
          body: (_a, f) => ({ revision: 1, document: layoutDesign(f.floorPlan) }),
          status: 400,
          code: 'VALIDATION_ERROR',
        },
      ],
    },
  ),
  s(
    'POST',
    '/sites/:id/layout-design/floor-plans/upload-url',
    'sites:write',
    (f) => `${sit(f)}/layout-design/floor-plans/upload-url`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ fileName: 'plan.png', contentType: 'image/png', fileSize: 10 }),
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  s(
    'POST',
    '/sites/:id/layout-design/floor-plans',
    'sites:write',
    (f) => `${sit(f)}/layout-design/floor-plans`,
    'SITE_NOT_FOUND',
    {
      body: (f) => ({
        fileName: 'plan.png',
        fileSize: 10,
        contentType: 'image/png',
        s3Key: `ai-uploads/quarantine/sites/${f.site}/floor-plans/00000000-0000-4000-8000-000000000000/plan.png`,
        s3Bucket: 'bucket',
      }),
      // The confirm route checks the configured bucket after the site check.
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  s(
    'GET',
    '/sites/:id/layout-design/floor-plans/:planId/download-url',
    'sites:read',
    (f) => `${sit(f)}/layout-design/floor-plans/${f.floorPlan}/download-url`,
    'SITE_NOT_FOUND',
    {
      // No S3 in the test database: the admin gets STORAGE_NOT_CONFIGURED.
      adminStatus: 400,
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/layout-design/floor-plans/${f.floorPlan}/download-url`,
          code: 'IMAGE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'GET',
    '/sites/:id/pricing-groups',
    'sites:read',
    (f) => `${sit(f)}/pricing-groups`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:id/pricing-groups',
    'sites:write',
    (f) => `${sit(f)}/pricing-groups`,
    'SITE_NOT_FOUND',
    {
      body: (_f, w) => ({ pricingGroupId: w.pricingGroup }),
    },
  ),
  s(
    'DELETE',
    '/sites/:id/pricing-groups/:pricingGroupId',
    'sites:write',
    (f, w) => `${sit(f)}/pricing-groups/${w.pricingGroup}`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:id/free-vend',
    'sites:write,payments:write',
    (f) => `${sit(f)}/free-vend`,
    'SITE_NOT_FOUND',
    { body: () => ({ enabled: true }) },
  ),
  s(
    'GET',
    '/sites/:id/carbon-region',
    'sites:read',
    (f) => `${sit(f)}/carbon-region`,
    'SITE_NOT_FOUND',
  ),
  s(
    'PUT',
    '/sites/:id/carbon-region',
    'sites:write',
    (f) => `${sit(f)}/carbon-region`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ regionCode: 'ERCT' }),
    },
  ),
  s(
    'GET',
    '/sites/:id/electricity-rates',
    'sites:read',
    (f) => `${sit(f)}/electricity-rates`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:id/electricity-rates',
    'sites:write',
    (f) => `${sit(f)}/electricity-rates`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ name: 'Peak', ratePerKwh: 0.3 }),
    },
  ),
  s(
    'PATCH',
    '/sites/:id/electricity-rates/:periodId',
    'sites:write',
    (f) => `${sit(f)}/electricity-rates/${String(f.ratePeriod)}`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ name: 'Peak', ratePerKwh: 0.4 }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/electricity-rates/${String(f.ratePeriod)}`,
          body: () => ({ name: 'Peak', ratePerKwh: 0.4 }),
          code: 'ELECTRICITY_RATE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'DELETE',
    '/sites/:id/electricity-rates/:periodId',
    'sites:write',
    (f) => `${sit(f)}/electricity-rates/${String(f.ratePeriod)}`,
    'SITE_NOT_FOUND',
    {
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/electricity-rates/${String(f.ratePeriod)}`,
          code: 'ELECTRICITY_RATE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'POST',
    '/sites/:id/electricity-cost/recalculate',
    'sites:write',
    (f) => `${sit(f)}/electricity-cost/recalculate`,
    'SITE_NOT_FOUND',
  ),
  s(
    'GET',
    '/sites/:id/electricity-cost/stored',
    'sites:write',
    (f) => `${sit(f)}/electricity-cost/stored?from=2026-01-01&to=2026-01-31`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:id/electricity-cost/replace',
    'sites:write',
    (f) => `${sit(f)}/electricity-cost/replace`,
    'SITE_NOT_FOUND',
    { body: () => ({ from: '2026-01-01', to: '2026-01-31' }) },
  ),
  s('GET', '/sites/:id/neighbors', 'sites:read', (f) => `${sit(f)}/neighbors`, 'SITE_NOT_FOUND'),

  // SIM inventory: a site-restricted user reaches a SIM
  // only through an open confirmed attachment to a station of their sites. The
  // matrix runs these with the SIM feature gate passed (99 mocks it); 135
  // covers the gate and the unattached and unconfirmed SIMs.
  l('/sims', 'sims:read', undefined, { unsited: true }),
  // The CSV export follows the list scope and filters: restricted users
  // get only their confirmed SIMs, the all-site admin B's and the unsited one.
  l('/sims/export', 'sims:read', undefined, { unsited: true }),
  // The Dashboard SIM charts: the SIMs of A, B and the unsited station plus the
  // unattached one for the all-site admin, A's alone for a site-A actor.
  l('/sims/dashboard', 'sims:read', undefined, {
    counts: [{ path: 'states.total', all: 4, a: 1 }],
  }),
  s('GET', '/sims/:id', 'sims:read', (f) => `/sims/${f.sim}`, 'SIM_NOT_FOUND', {
    unsited: true,
  }),
  s('GET', '/sims/:id/neighbors', 'sims:read', (f) => `/sims/${f.sim}/neighbors`, 'SIM_NOT_FOUND', {
    unsited: true,
  }),
  s(
    'GET',
    '/sims/:id/attachments',
    'sims:read',
    (f) => `/sims/${f.sim}/attachments`,
    'SIM_NOT_FOUND',
    { unsited: true },
  ),
  s('GET', '/sims/:id/timeline', 'sims:read', (f) => `/sims/${f.sim}/timeline`, 'SIM_NOT_FOUND', {
    unsited: true,
  }),
  s('PATCH', '/sims/:id', 'sims:write', (f) => `/sims/${f.sim}`, 'SIM_NOT_FOUND', {
    unsited: true,
    body: () => ({ label: 'Matrix SIM' }),
  }),
  s('POST', '/sims/:id/refresh', 'sims:read', (f) => `/sims/${f.sim}/refresh`, 'SIM_NOT_FOUND', {
    unsited: true,
    body: () => ({}),
  }),
  s(
    'POST',
    '/sims/:id/network-reset',
    'sims:write',
    (f) => `/sims/${f.sim}/network-reset`,
    'SIM_NOT_FOUND',
    {
      unsited: true,
      control: ctl(
        400,
        'SIM_PROVIDER_NOT_CONFIGURED',
        'no SIM provider is on in the test database, checked after the site check',
      ),
    },
  ),
  s(
    'POST',
    '/sims/:id/attachments/:attachmentId/detach',
    'sims:write',
    (f) => `/sims/${f.sim}/attachments/${String(f.simAttachment)}/detach`,
    'SIM_NOT_FOUND',
    {
      unsited: true,
      // After the other SIM controls: A's SIM then leaves the site-A admin's view.
      control: { order: 900 },
    },
  ),
  // Company-wide: adding, deleting, attaching, confirming, deactivating and
  // reactivating need access to every site.
  c('POST', '/sims', 'sims:write', () => '/sims', 'SIM_NOT_FOUND', {
    body: () => ({ iccid: '8900000000000099001' }),
  }),
  // The template and the import are for users with access to every site, as
  // the import creates company-wide SIMs.
  c('GET', '/sims/export/template', 'sims:read', () => '/sims/export/template', 'SIM_NOT_FOUND'),
  c('POST', '/sims/import', 'sims:write', () => '/sims/import', 'SIM_NOT_FOUND', {
    body: () => ({ rows: [{ iccid: '8900000000000099002' }], updateExisting: false }),
  }),
  c(
    'POST',
    '/sims/:id/attachments',
    'sims:write, stations:write',
    (f) => `/sims/${f.sim}/attachments`,
    'SIM_NOT_FOUND',
    {
      body: (f) => ({ stationId: f.station }),
      control: ctl(
        409,
        'STATION_HAS_SIM',
        "B's station holds its own SIM; the attach passed the all-site check",
        { url: (_f, w) => `/sims/${w.simUnattached}/attachments` },
      ),
    },
  ),
  c(
    'POST',
    '/sims/:id/attachments/:attachmentId/confirm',
    'sims:write, stations:write',
    (f) => `/sims/${f.sim}/attachments/${String(f.simAttachment)}/confirm`,
    'SIM_NOT_FOUND',
  ),
  c(
    'POST',
    '/sims/:id/deactivate',
    'sims:write',
    (f) => `/sims/${f.sim}/deactivate`,
    'SIM_NOT_FOUND',
    {
      control: { url: (_f, w) => `/sims/${w.simUnattached}/deactivate` },
    },
  ),
  c(
    'POST',
    '/sims/:id/reactivate',
    'sims:write',
    (f) => `/sims/${f.sim}/reactivate`,
    'SIM_NOT_FOUND',
    {
      control: { url: (_f, w) => `/sims/${w.simUnattached}/reactivate` },
    },
  ),
  c('DELETE', '/sims/:id', 'sims:write', (f) => `/sims/${f.sim}`, 'SIM_NOT_FOUND', {
    control: { url: (_f, w) => `/sims/${w.simUnattached}` },
  }),

  // smart charging
  l('/smart-charging/filter-options', 'smartCharging:read'),
  l('/smart-charging/templates', 'smartCharging:read'),
  s(
    'GET',
    '/smart-charging/templates/:id',
    'smartCharging:read',
    (f) => `/smart-charging/templates/${f.profileTemplate}`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'POST',
    '/smart-charging/templates',
    'smartCharging:write',
    () => '/smart-charging/templates',
    'SITE_NOT_FOUND',
    {
      body: (f) => ({
        name: 'Foreign profile',
        profilePurpose: 'TxDefaultProfile',
        profileKind: 'Absolute',
        startSchedule: '2026-01-01T00:00:00.000Z',
        schedulePeriods: [{ startPeriod: 0, limit: 16 }],
        targetFilter: { siteId: f.site },
      }),
    },
  ),
  s(
    'PATCH',
    '/smart-charging/templates/:id',
    'smartCharging:write',
    (f) => `/smart-charging/templates/${f.profileTemplate}`,
    'TEMPLATE_NOT_FOUND',
    { body: () => ({ name: 'Renamed' }) },
  ),
  s(
    'POST',
    '/smart-charging/templates/:id/duplicate',
    'smartCharging:write',
    (f) => `/smart-charging/templates/${f.profileTemplate}/duplicate`,
    'TEMPLATE_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'DELETE',
    '/smart-charging/templates/:id',
    'smartCharging:write',
    (f) => `/smart-charging/templates/${f.profileTemplate}`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'GET',
    '/smart-charging/templates/:id/matching-stations',
    'smartCharging:read',
    (f) => `/smart-charging/templates/${f.profileTemplate}/matching-stations`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'POST',
    '/smart-charging/templates/:id/push',
    'smartCharging:write',
    (f) => `/smart-charging/templates/${f.profileTemplate}/push`,
    'TEMPLATE_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'POST',
    '/smart-charging/templates/:id/clear',
    'smartCharging:write',
    (f) => `/smart-charging/templates/${f.profileTemplate}/clear`,
    'TEMPLATE_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'GET',
    '/smart-charging/templates/:id/pushes',
    'smartCharging:read',
    (f) => `/smart-charging/templates/${f.profileTemplate}/pushes`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'GET',
    '/smart-charging/templates/:id/neighbors',
    'smartCharging:read',
    (f) => `/smart-charging/templates/${f.profileTemplate}/neighbors`,
    'TEMPLATE_NOT_FOUND',
  ),
  s(
    'GET',
    '/smart-charging/pushes/:pushId',
    'smartCharging:read',
    (f) => `/smart-charging/pushes/${f.profilePush}`,
    'PUSH_NOT_FOUND',
  ),

  // station images
  s('GET', '/stations/:id/images', 'stations:read', (f) => `${st(f)}/images`, 'STATION_NOT_FOUND', {
    unsited: true,
  }),
  s(
    'POST',
    '/stations/:id/images/upload-url',
    'stations:write',
    (f) => `${st(f)}/images/upload-url`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ fileName: 'a.png', contentType: 'image/png', fileSize: 10 }),
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  s(
    'POST',
    '/stations/:id/images',
    'stations:write',
    (f) => `${st(f)}/images`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({
        fileName: 'a.png',
        fileSize: 10,
        contentType: 'image/png',
        s3Key: `stations/${f.station}/a.png`,
        s3Bucket: 'bucket',
      }),
      // The confirm route checks the configured bucket after the site check.
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  s(
    'PATCH',
    '/stations/:id/images/:imageId',
    'stations:write',
    (f) => `${st(f)}/images/${String(f.image)}`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ caption: 'Changed' }),
      mixed: [
        {
          url: (a, f) => `/stations/${a.station}/images/${String(f.image)}`,
          body: () => ({ caption: 'Changed' }),
          code: 'IMAGE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'DELETE',
    '/stations/:id/images/:imageId',
    'stations:write',
    (f) => `${st(f)}/images/${String(f.image)}`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      mixed: [
        {
          url: (a, f) => `/stations/${a.station}/images/${String(f.image)}`,
          code: 'IMAGE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'GET',
    '/stations/:id/images/:imageId/download-url',
    'stations:read',
    (f) =>
      // No S3 in the test database: the admin gets STORAGE_NOT_CONFIGURED.
      `${st(f)}/images/${String(f.image)}/download-url`,
    'STATION_NOT_FOUND',
    { unsited: true, adminStatus: 400 },
  ),
  s(
    'PATCH',
    '/stations/:id/images/reorder',
    'stations:write',
    (f) => `${st(f)}/images/reorder`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ imageIds: [f.image] }),
      mixed: [
        {
          url: (a) => `/stations/${a.station}/images/reorder`,
          body: (a, f) => ({ imageIds: [a.image, f.image] }),
          status: 200,
        },
      ],
    },
  ),
  s(
    'POST',
    '/stations/:id/images/:imageId/set-main',
    'stations:write',
    (f) => `${st(f)}/images/${String(f.image)}/set-main`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      mixed: [
        {
          url: (a, f) => `/stations/${a.station}/images/${String(f.image)}/set-main`,
          body: () => ({}),
          code: 'IMAGE_NOT_FOUND',
        },
      ],
    },
  ),

  // station message templates (company-wide writes)
  c(
    'PUT',
    '/station-message-templates/:state',
    'settings.integrations:write',
    () => '/station-message-templates/available?language=en',
    'TEMPLATE_NOT_FOUND',
    { body: () => ({ body: 'Hi' }) },
  ),
  c(
    'DELETE',
    '/station-message-templates/:state',
    'settings.integrations:write',
    () => '/station-message-templates/available?language=en',
    'TEMPLATE_NOT_FOUND',
  ),

  // station web payments
  s(
    'GET',
    '/sites/:id/web-payments',
    'stations:read',
    (f) => `${sit(f)}/web-payments`,
    'SITE_NOT_FOUND',
  ),
  s(
    'POST',
    '/sites/:id/web-payments/batch',
    'stations:write',
    (f) => `${sit(f)}/web-payments/batch`,
    'SITE_NOT_FOUND',
    { body: (f) => ({ action: 'disable', stationIds: [f.station] }) },
  ),
  s(
    'GET',
    '/stations/:id/web-payments',
    'stations:read',
    (f) => `${st(f)}/web-payments`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/web-payments/support',
    'stations:read',
    (f) => `${st(f)}/web-payments/support`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'PUT',
    '/stations/:id/web-payments',
    'stations:write',
    (f) => `${st(f)}/web-payments`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(409, 'STATION_OFFLINE', OFFLINE),
    },
  ),
  s(
    'DELETE',
    '/stations/:id/web-payments',
    'stations:write',
    (f) => `${st(f)}/web-payments`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),

  // Data retention settings (company-wide)
  c(
    'GET',
    '/settings/data-retention',
    'settings.system:read',
    () => '/settings/data-retention',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/settings/data-retention',
    'settings.system:write',
    () => '/settings/data-retention',
    'SETTING_NOT_FOUND',
    { body: () => ({}) },
  ),

  // AI insights scope (company-wide, like every AI setting)
  c(
    'GET',
    '/settings/ai/insights-scope',
    'settings.system:read',
    () => '/settings/ai/insights-scope',
    'SETTING_NOT_FOUND',
  ),
  c(
    'GET',
    '/settings/ai/insights-scope/sites/:siteId/stations',
    'settings.system:read',
    (f) => `/settings/ai/insights-scope/sites/${f.site}/stations`,
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/settings/ai/insights-scope',
    'settings.system:write',
    () => '/settings/ai/insights-scope',
    'SETTING_NOT_FOUND',
    { body: () => ({ mode: 'all' }) },
  ),

  // SIM provider settings (company-wide)
  c(
    'GET',
    '/settings/sim-providers',
    'settings.integrations:read',
    () => '/settings/sim-providers',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/settings/sim-providers',
    'settings.integrations:write',
    () => '/settings/sim-providers',
    'SETTING_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'POST',
    '/settings/sim-providers/:provider/test',
    'settings.integrations:write',
    () => '/settings/sim-providers/hologram/test',
    'SETTING_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(
        400,
        'SIM_PROVIDER_NOT_CONFIGURED',
        'no SIM provider is on in the test database',
      ),
    },
  ),

  // payment terminals (features/payment-terminals.md): scoped by the
  // terminal's site, a terminal payment by the site it was stamped with.
  l('/payment-terminals', 'paymentTerminals:read', undefined, { unsited: true }),
  l('/payment-terminals/export', 'paymentTerminals:read', undefined, { unsited: true }),
  l('/payment-terminals/feature', 'paymentTerminals:read', undefined, {
    counts: [{ path: 'terminalCount', all: 3, a: 1 }],
  }),
  s(
    'GET',
    '/payment-terminals/:id',
    'paymentTerminals:read',
    (f) => `/payment-terminals/${f.paymentTerminal}`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/payment-terminals/:id/neighbors',
    'paymentTerminals:read',
    (f) => `/payment-terminals/${f.paymentTerminal}/neighbors`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/payment-terminals/:id/transactions',
    'paymentTerminals:read, payments:read',
    (f) => `/payment-terminals/${f.paymentTerminal}/transactions`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'PATCH',
    '/payment-terminals/:id',
    'paymentTerminals:write',
    (f) => `/payment-terminals/${f.paymentTerminal}`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    { unsited: true, body: () => ({ label: 'Matrix terminal' }) },
  ),
  s(
    'POST',
    '/payment-terminals',
    'paymentTerminals:write',
    () => '/payment-terminals',
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({
        provider: 'simulated',
        providerDeviceId: `sim_term_matrix_${f.station}`,
        stationId: f.station,
      }),
    },
  ),
  s(
    'POST',
    '/payment-terminals/:id/pair',
    'paymentTerminals:write, stations:write',
    (f) => `/payment-terminals/${f.paymentTerminal}/pair`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ stationId: f.station, evseId: null }),
      mixed: [
        {
          url: (a) => `/payment-terminals/${a.paymentTerminal}/pair`,
          body: (_a, f) => ({ stationId: f.station, evseId: null }),
          code: 'STATION_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'POST',
    '/payment-terminals/:id/status',
    'paymentTerminals:write',
    (f) => `/payment-terminals/${f.paymentTerminal}/status`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    { unsited: true, body: () => ({ status: 'active' }) },
  ),
  s(
    'POST',
    '/payment-terminals/:id/payments',
    'paymentTerminals:write, payments:write',
    (f) => `/payment-terminals/${f.paymentTerminal}/payments`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ amountCents: 100 }),
      control: ctl(
        502,
        'PAYMENT_TERMINAL_PROVIDER_ERROR',
        'the fixture device id is not one of the simulated devices',
        { order: 5 },
      ),
    },
  ),
  s(
    'POST',
    '/payment-terminal-transactions/:id/void',
    'paymentTerminals:write, payments:write',
    (f) => `/payment-terminal-transactions/${f.terminalTransaction}/void`,
    'TERMINAL_TRANSACTION_NOT_FOUND',
    {
      unsited: true,
      control: ctl(409, 'TERMINAL_TRANSACTION_STATE', 'the fixture terminal payment is captured'),
    },
  ),
  s(
    'POST',
    '/payment-terminals/:id/sim',
    'paymentTerminals:write, sims:write',
    (f) => `/payment-terminals/${f.paymentTerminal}/sim`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    { unsited: true, body: () => ({ iccid: '8900000000000099077' }), control: { order: 6 } },
  ),
  s(
    'DELETE',
    '/payment-terminals/:id/sim',
    'paymentTerminals:write, sims:write',
    (f) => `/payment-terminals/${f.paymentTerminal}/sim`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    { unsited: true, control: { order: 7 } },
  ),
  s(
    'POST',
    '/payment-terminals/:id/unpair',
    'paymentTerminals:write, stations:write',
    (f) => `/payment-terminals/${f.paymentTerminal}/unpair`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    { unsited: true, control: { order: 8 } },
  ),
  s(
    'DELETE',
    '/payment-terminals/:id',
    'paymentTerminals:write',
    (f) => `/payment-terminals/${f.paymentTerminal}`,
    'PAYMENT_TERMINAL_NOT_FOUND',
    {
      unsited: true,
      control: ctl(409, 'PAYMENT_TERMINAL_HAS_TRANSACTIONS', 'the fixture terminal has a payment', {
        order: 9,
      }),
    },
  ),
  // The provider account and its devices serve every site.
  c(
    'GET',
    '/payment-terminals/provider-devices',
    'paymentTerminals:write',
    () => '/payment-terminals/provider-devices?provider=simulated',
    'PAYMENT_TERMINAL_NOT_FOUND',
  ),
  c(
    'GET',
    '/settings/payment-terminals',
    'settings.payment:read',
    () => '/settings/payment-terminals',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/settings/payment-terminals',
    'settings.payment:write',
    () => '/settings/payment-terminals',
    'SETTING_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'POST',
    '/settings/payment-terminals/:provider/test',
    'settings.payment:write',
    () => '/settings/payment-terminals/simulated/test',
    'SETTING_NOT_FOUND',
    { body: () => ({}) },
  ),
  // Legal documents are company-wide configuration: all-site users only, a
  // site-restricted actor gets 404 NOT_FOUND. The write controls change
  // nothing the other entries read: a refused publish (no English text), the
  // requirement the document already has, a draft save and its discard.
  c('GET', '/legal-documents', 'legalDocuments:read', () => '/legal-documents', 'NOT_FOUND'),
  c(
    'GET',
    '/legal-documents/:key',
    'legalDocuments:read',
    () => '/legal-documents/terms_of_service',
    'NOT_FOUND',
  ),
  c(
    'GET',
    '/legal-documents/:key/versions',
    'legalDocuments:read',
    () => '/legal-documents/terms_of_service/versions',
    'NOT_FOUND',
  ),
  c(
    'GET',
    '/legal-documents/:key/versions/:number',
    'legalDocuments:read',
    () => '/legal-documents/terms_of_service/versions/1',
    'NOT_FOUND',
    // The test database holds no published version.
    { adminStatus: 404 },
  ),
  c(
    'GET',
    '/legal-documents/:key/publish-impact',
    'legalDocuments:read',
    () => '/legal-documents/terms_of_service/publish-impact?change=publish&requiresRenewal=true',
    'NOT_FOUND',
  ),
  c(
    'PUT',
    '/legal-documents/:key/draft',
    'legalDocuments:write',
    () => '/legal-documents/privacy_policy/draft',
    'NOT_FOUND',
    { body: () => ({ texts: { en: '<p>Matrix draft</p>' }, baseUpdatedAt: null }) },
  ),
  c(
    'DELETE',
    '/legal-documents/:key/draft',
    'legalDocuments:write',
    // Not the document of the PUT above: a stored draft is removed only by its time.
    () => '/legal-documents/terms_of_service/draft',
    'NOT_FOUND',
    { control: { order: 1 } },
  ),
  c(
    'POST',
    '/legal-documents/:key/versions',
    'legalDocuments:write',
    () => '/legal-documents/terms_of_service/versions',
    'NOT_FOUND',
    {
      body: () => ({
        texts: { de: '<p>Matrix</p>' },
        requiresRenewal: false,
        changeNote: 'Matrix',
        baseUpdatedAt: null,
        expectedNumber: 1,
      }),
      control: ctl(400, 'VALIDATION_ERROR', 'a version without an English text is refused'),
    },
  ),
  c(
    'PATCH',
    '/legal-documents/:key',
    'legalDocuments:write',
    () => '/legal-documents/terms_of_service',
    'NOT_FOUND',
    { body: () => ({ requirement: 'accept' }) },
  ),
  c('POST', '/legal-documents', 'legalDocuments:write', () => '/legal-documents', 'NOT_FOUND', {
    body: () => ({ key: 'matrix-rules', names: { en: '' } }),
    control: ctl(400, 'VALIDATION_ERROR', 'a document without an English name is refused'),
  }),
  c(
    'PUT',
    '/legal-documents/order',
    'legalDocuments:write',
    () => '/legal-documents/order',
    'NOT_FOUND',
    {
      body: () => ({ keys: ['privacy_policy'] }),
      control: ctl(
        400,
        'VALIDATION_ERROR',
        'an order that leaves out an active document is refused',
      ),
    },
  ),
  c(
    'POST',
    '/legal-documents/:key/archive',
    'legalDocuments:write',
    () => '/legal-documents/terms_of_service/archive',
    'NOT_FOUND',
    { control: ctl(400, 'LEGAL_DOCUMENT_SYSTEM', 'a system document is never archived') },
  ),
  c(
    'POST',
    '/legal-documents/:key/unarchive',
    'legalDocuments:write',
    () => '/legal-documents/privacy_policy/unarchive',
    'NOT_FOUND',
  ),
  // Invoice templates are company-wide configuration: all-site users only,
  // refused with 403 INSUFFICIENT_PERMISSIONS. The writes of the all-site admin
  // name a template that does not exist, so the matrix changes no template.
  c(
    'GET',
    '/invoice-templates',
    'settings.invoiceTemplates:read',
    () => '/invoice-templates',
    'INSUFFICIENT_PERMISSIONS',
    { status: 403 },
  ),
  c(
    'GET',
    '/invoice-templates/:id',
    'settings.invoiceTemplates:read',
    () => '/invoice-templates/ivt_000000000001',
    'INSUFFICIENT_PERMISSIONS',
    { status: 403 },
  ),
  c(
    'POST',
    '/invoice-templates',
    'settings.invoiceTemplates:write',
    () => '/invoice-templates',
    'INSUFFICIENT_PERMISSIONS',
    {
      status: 403,
      body: () => ({ name: 'Matrix template', fromTemplateId: 'ivt_matrix000001' }),
      control: ctl(404, 'INVOICE_TEMPLATE_NOT_FOUND', NO_TEMPLATE),
    },
  ),
  c(
    'PUT',
    '/invoice-templates/:id',
    'settings.invoiceTemplates:write',
    () => '/invoice-templates/ivt_matrix000001',
    'INSUFFICIENT_PERMISSIONS',
    {
      status: 403,
      body: () => ({ document: {}, letterheadSha256: null }),
      control: ctl(404, 'INVOICE_TEMPLATE_NOT_FOUND', NO_TEMPLATE),
    },
  ),
  c(
    'PUT',
    '/invoice-templates/:id/default',
    'settings.invoiceTemplates:write',
    () => '/invoice-templates/ivt_matrix000001/default',
    'INSUFFICIENT_PERMISSIONS',
    { status: 403, control: ctl(404, 'INVOICE_TEMPLATE_NOT_FOUND', NO_TEMPLATE) },
  ),
  c(
    'POST',
    '/invoice-templates/:id/archive',
    'settings.invoiceTemplates:write',
    () => '/invoice-templates/ivt_matrix000001/archive',
    'INSUFFICIENT_PERMISSIONS',
    { status: 403, control: ctl(404, 'INVOICE_TEMPLATE_NOT_FOUND', NO_TEMPLATE) },
  ),
  c(
    'POST',
    '/invoice-templates/:id/restore',
    'settings.invoiceTemplates:write',
    () => '/invoice-templates/ivt_matrix000001/restore',
    'INSUFFICIENT_PERMISSIONS',
    { status: 403, control: ctl(404, 'INVOICE_TEMPLATE_NOT_FOUND', NO_TEMPLATE) },
  ),
  c(
    'POST',
    '/invoice-templates/numbering-check',
    'settings.invoiceTemplates:read',
    () => '/invoice-templates/numbering-check',
    'INSUFFICIENT_PERMISSIONS',
    {
      status: 403,
      body: () => ({
        numbering: {
          invoicePattern: 'INV-{YYYY}{MM}-{SEQ:4}',
          creditNotePattern: 'CN-{YYYY}{MM}-{SEQ:4}',
          reset: 'never',
          startAt: 1,
        },
      }),
    },
  ),
  c(
    'POST',
    '/invoice-templates/preview-pdf',
    'settings.invoiceTemplates:read',
    () => '/invoice-templates/preview-pdf',
    'INSUFFICIENT_PERMISSIONS',
    {
      status: 403,
      body: () => ({ document: {}, language: 'en' }),
      control: ctl(400, 'VALIDATION_ERROR', 'the matrix sends an empty template document'),
    },
  ),
  c(
    'POST',
    '/invoice-templates/letterheads/upload-url',
    'settings.invoiceTemplates:write',
    () => '/invoice-templates/letterheads/upload-url',
    'INSUFFICIENT_PERMISSIONS',
    {
      status: 403,
      body: () => ({ contentType: 'application/pdf', fileSize: 1000 }),
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  c(
    'POST',
    '/invoice-templates/letterheads/confirm',
    'settings.invoiceTemplates:write',
    () => '/invoice-templates/letterheads/confirm',
    'INSUFFICIENT_PERMISSIONS',
    {
      status: 403,
      body: () => ({ s3Key: 'ai-uploads/quarantine/invoice-letterheads/other/x.pdf' }),
      control: ctl(400, 'INVOICE_LETTERHEAD_REJECTED', "the key is not the caller's own upload"),
    },
  ),
  // Bus depot systems (VDV 463) can serve several depots: all-site users only.
  // The matrix fixtures hold no depot system and no Depot site, so the all-site
  // admin's call answers the not-found or not-a-depot refusal after the guard.
  c(
    'GET',
    '/depot-systems',
    'settings.integrations:read',
    () => '/depot-systems',
    'DEPOT_SYSTEM_NOT_FOUND',
  ),
  c(
    'GET',
    '/depot-systems/:id',
    'settings.integrations:read',
    () => '/depot-systems/dms_matrix000001',
    'DEPOT_SYSTEM_NOT_FOUND',
    { adminStatus: 404 },
  ),
  c(
    'GET',
    '/depot-systems/:id/identifiers',
    'settings.integrations:read',
    () => '/depot-systems/dms_matrix000001/identifiers',
    'DEPOT_SYSTEM_NOT_FOUND',
    { adminStatus: 404 },
  ),
  c(
    'POST',
    '/depot-systems',
    'settings.integrations:write',
    () => '/depot-systems',
    'DEPOT_SYSTEM_NOT_FOUND',
    {
      body: (f) => ({
        presystemId: 'MATRIX-DMS',
        name: 'Matrix depot system',
        systemType: 'BMS',
        siteIds: [f.site],
        proof: DEPOT_PROOF,
      }),
      control: ctl(400, 'DEPOT_SYSTEM_SITE_NOT_DEPOT', NO_DEPOT_SITE),
    },
  ),
  c(
    'PATCH',
    '/depot-systems/:id',
    'settings.integrations:write',
    () => '/depot-systems/dms_matrix000001',
    'DEPOT_SYSTEM_NOT_FOUND',
    {
      body: () => ({ name: 'Renamed' }),
      control: ctl(404, 'DEPOT_SYSTEM_NOT_FOUND', NO_DEPOT_SYSTEM),
    },
  ),
  c(
    'POST',
    '/depot-systems/:id/password',
    'settings.integrations:write',
    () => '/depot-systems/dms_matrix000001/password',
    'DEPOT_SYSTEM_NOT_FOUND',
    {
      body: () => ({ proof: DEPOT_PROOF }),
      control: ctl(404, 'DEPOT_SYSTEM_NOT_FOUND', NO_DEPOT_SYSTEM),
    },
  ),
  c(
    'DELETE',
    '/depot-systems/:id',
    'settings.integrations:write',
    () => '/depot-systems/dms_matrix000001',
    'DEPOT_SYSTEM_NOT_FOUND',
    {
      body: () => ({ proof: DEPOT_PROOF }),
      control: ctl(404, 'DEPOT_SYSTEM_NOT_FOUND', NO_DEPOT_SYSTEM),
    },
  ),

  // stations
  l('/stations', 'stations:read', undefined, { unsited: true }),
  // Local controllers (plan 2026-12-12-evtivity-local-controller, 8.1 to 8.3).
  l('/local-controllers', 'stations:read'),
  // The Dashboard Local Controller charts: one controller per site.
  l('/local-controllers/dashboard', 'stations:read', undefined, {
    counts: [{ path: 'totals.controllers', all: 2, a: 1 }],
  }),
  s('POST', '/local-controllers', 'stations:write', () => '/local-controllers', 'SITE_NOT_FOUND', {
    body: (f) => ({
      stationId: 'MATRIX-LC-NEW',
      siteId: f.site,
      dnsName: 'matrix-new.site.example',
      securityProfile: 2,
      password: 'matrix-password-0001',
    }),
  }),
  s('GET', '/local-controllers/:id', 'stations:read', lcPath, 'LOCAL_CONTROLLER_NOT_FOUND'),
  s(
    'GET',
    '/local-controllers/:id/neighbors',
    'stations:read',
    (f) => `${lcPath(f)}/neighbors`,
    'LOCAL_CONTROLLER_NOT_FOUND',
  ),
  s(
    'GET',
    '/local-controllers/:id/eligible-stations',
    'stations:read',
    (f) => `${lcPath(f)}/eligible-stations`,
    'LOCAL_CONTROLLER_NOT_FOUND',
  ),
  s('PATCH', '/local-controllers/:id', 'stations:write', lcPath, 'LOCAL_CONTROLLER_NOT_FOUND', {
    body: () => ({ dnsName: 'renamed.site.example' }),
  }),
  s('DELETE', '/local-controllers/:id', 'stations:write', lcPath, 'LOCAL_CONTROLLER_NOT_FOUND'),
  s(
    'POST',
    '/local-controllers/:id/members',
    'stations:write',
    (f) => `${lcPath(f)}/members`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    {
      body: (f) => ({ stationId: f.station }),
      control: {
        status: 409,
        code: 'LOCAL_CONTROLLER_MEMBER_INVALID',
        reason:
          'the site station is on security profile 1, so it passes the site check and is refused as a member',
      },
    },
  ),
  s(
    'POST',
    '/local-controllers/flagged-stations/:stationId/clear',
    'stations:write',
    (f) => `/local-controllers/flagged-stations/${f.station}/clear`,
    'STATION_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'POST',
    '/local-controllers/:id/members/:stationId/remove',
    'stations:write',
    (f) => `${lcPath(f)}/members/${f.station}/remove`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    {
      body: () => ({}),
      control: {
        status: 404,
        code: 'STATION_NOT_FOUND',
        reason:
          'the site station is no member, so it passes the site check and is not found as a member',
      },
    },
  ),
  s(
    'POST',
    '/local-controllers/:id/member-list/send',
    'stations:write',
    (f) => `${lcPath(f)}/member-list/send`,
    'LOCAL_CONTROLLER_NOT_FOUND',
  ),
  s(
    'PUT',
    '/local-controllers/:id/delegation',
    'stations:write',
    (f) => `${lcPath(f)}/delegation`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    {
      body: () => ({ panelId: null }),
    },
  ),
  s(
    'POST',
    '/local-controllers/:id/certificate-requests/:csrId/sign',
    'stations:write',
    (f) => `${lcPath(f)}/certificate-requests/1/sign`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    {
      body: () => ({ certificateChain: TEST_CERTIFICATE_PEM }),
      control: {
        status: 404,
        code: 'CSR_NOT_FOUND',
        reason:
          'the controller has no pending LCCertificate request, so it passes the site check and finds none',
      },
    },
  ),
  s(
    'POST',
    '/local-controllers/:id/certificate/replace',
    'stations:write',
    (f) => `${lcPath(f)}/certificate/replace`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'PUT',
    '/local-controllers/:id/functions',
    'stations:write',
    (f) => `${lcPath(f)}/functions`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    { body: () => ({ functions: ['AuthorizationCache'] }) },
  ),
  s(
    'PUT',
    '/local-controllers/:id/station-certificate-organization',
    'stations:write',
    (f) => `${lcPath(f)}/station-certificate-organization`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    { body: () => ({ csoName: 'Example CPO' }) },
  ),
  s(
    'POST',
    '/local-controllers/:id/held-messages/retry',
    'stations:write',
    (f) => `${lcPath(f)}/held-messages/retry`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    { body: () => ({}) },
  ),
  s(
    'POST',
    '/local-controllers/:id/setup-code',
    'stations:write',
    (f) => `${lcPath(f)}/setup-code`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    {
      control: ctl(
        409,
        'LOCAL_CONTROLLER_SETUP_UNAVAILABLE',
        'the test deployment has no public OCPP address',
      ),
    },
  ),
  s(
    'DELETE',
    '/local-controllers/:id/setup-code',
    'stations:write',
    (f) => `${lcPath(f)}/setup-code`,
    'LOCAL_CONTROLLER_NOT_FOUND',
  ),
  s(
    'POST',
    '/local-controllers/:id/firmware-update',
    'stations:write',
    (f) => `${lcPath(f)}/firmware-update`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    {
      body: () => ({
        imageReference: `ghcr.io/evtivity/evtivity-local-controller@sha256:${'a'.repeat(64)}`,
      }),
      // Controller images carry no signing fields (LCD-74): the site check passes,
      // the update is recorded and its delivery is unreachable (no controller connected).
      control: { reason: OFFLINE },
    },
  ),
  s(
    'POST',
    '/local-controllers/:id/members/install-ca',
    'stations:write',
    (f) => `${lcPath(f)}/members/install-ca`,
    'LOCAL_CONTROLLER_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(
        409,
        'LOCAL_CONTROLLER_CA_NOT_CONFIGURED',
        'no Local Controller CA is stored in the test database',
      ),
    },
  ),
  s('GET', '/stations/:id', 'stations:read', st, 'STATION_NOT_FOUND', { unsited: true }),
  s(
    'POST',
    '/stations/:id/configurations/refresh',
    'stations:write',
    (f) => `${st(f)}/configurations/refresh`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}), control: ctl(400, 'STATION_OFFLINE', OFFLINE) },
  ),
  s('POST', '/stations', 'stations:write', () => '/stations', 'SITE_NOT_FOUND', {
    body: (f) => ({ stationId: 'MATRIX-NEW', siteId: f.site }),
  }),
  s('PATCH', '/stations/:id', 'stations:write', st, 'STATION_NOT_FOUND', {
    unsited: true,
    body: () => ({ model: 'Renamed' }),
  }),
  s('DELETE', '/stations/:id', 'stations:write', st, 'STATION_NOT_FOUND', { unsited: true }),
  s(
    'DELETE',
    '/stations/:id/permanent',
    'stations:write',
    (f) => `${st(f)}/permanent`,
    'STATION_NOT_FOUND',
    { unsited: true, control: ctl(409, 'STATION_HAS_RECORDS', 'the seeded station has records') },
  ),
  s('GET', '/stations/:id/faults', 'stations:read', (f) => `${st(f)}/faults`, 'STATION_NOT_FOUND', {
    unsited: true,
  }),
  s(
    'GET',
    '/stations/:id/connectors',
    'stations:read',
    (f) => `${st(f)}/connectors`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s('POST', '/stations/:id/evses', 'stations:write', (f) => `${st(f)}/evses`, 'STATION_NOT_FOUND', {
    unsited: true,
    body: () => ({
      evseId: 9,
      connectors: [{ connectorId: 1, connectorType: 'CCS2', maxPowerKw: 50 }],
    }),
  }),
  s(
    'PATCH',
    '/stations/:id/evses/:evseId',
    'stations:write',
    (f) => `${st(f)}/evses/${String(f.evse)}`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({ connectors: [] }) },
  ),
  s(
    'POST',
    '/stations/:id/evses/:evseId/refresh-status',
    'stations:read',
    (f) => `${st(f)}/evses/${String(f.evse)}/refresh-status`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}), control: ctl(400, 'STATION_OFFLINE', OFFLINE) },
  ),
  s(
    'POST',
    '/stations/:id/evses/:evseId/stop-active-session',
    'stations:write, sessions:write',
    (f) => `${st(f)}/evses/${String(f.evse)}/stop-active-session`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(404, 'NO_ACTIVE_SESSION', 'the seeded sessions are completed'),
    },
  ),
  s(
    'POST',
    '/stations/:id/evses/:evseId/connectors',
    'stations:write',
    (f) => `${st(f)}/evses/${String(f.evse)}/connectors`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ connectorId: 5, connectorType: 'CCS2', maxPowerKw: 50 }),
    },
  ),
  s(
    'DELETE',
    '/stations/:id/evses/:evseId',
    'stations:write',
    (f) => `${st(f)}/evses/${String(f.evse)}`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'DELETE',
    '/stations/:id/evses/:evseId/connectors/:connectorId',
    'stations:write',
    (f) => `${st(f)}/evses/${String(f.evse)}/connectors/${String(f.connector)}`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/stations/:id/ai-insights/suppress',
    'stations:write',
    (f) => `${st(f)}/ai-insights/suppress`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({ reason: 'site isolation matrix' }) },
  ),
  s(
    'POST',
    '/stations/:id/ai-insights/resume',
    'stations:write',
    (f) => `${st(f)}/ai-insights/resume`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}) },
  ),
  // Station units: the site check answers before any unit is read, so a
  // unit id that does not exist is enough for the restricted callers.
  // Charging Limit Check: the station's site first; the fixtures hold no run and their
  // stations are offline, so the own-site controls end there.
  s(
    'GET',
    '/stations/:id/limit-checks',
    'loadManagement:read',
    (f) => `${st(f)}/limit-checks`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/limit-checks/status',
    'smartCharging:read',
    (f) => `${st(f)}/limit-checks/status`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/stations/:id/limit-checks/:checkId',
    'loadManagement:read',
    (f) => `${st(f)}/limit-checks/slc_000000000000`,
    'STATION_NOT_FOUND',
    { unsited: true, adminStatus: 404, control: ctl(404, 'LIMIT_CHECK_NOT_FOUND', NO_LIMIT_CHECK) },
  ),
  s(
    'POST',
    '/stations/:id/limit-checks',
    'loadManagement:write',
    (f) => `${st(f)}/limit-checks`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(400, 'STATION_OFFLINE', OFFLINE),
    },
  ),
  s(
    'POST',
    '/stations/:id/limit-checks/:checkId/run',
    'loadManagement:write',
    (f) => `${st(f)}/limit-checks/slc_000000000000/run`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(404, 'LIMIT_CHECK_NOT_FOUND', NO_LIMIT_CHECK),
    },
  ),
  s(
    'POST',
    '/stations/:id/limit-checks/:checkId/cancel',
    'loadManagement:write',
    (f) => `${st(f)}/limit-checks/slc_000000000000/cancel`,
    'STATION_NOT_FOUND',
    { unsited: true, control: ctl(404, 'LIMIT_CHECK_NOT_FOUND', NO_LIMIT_CHECK) },
  ),
  s('GET', '/stations/:id/units', 'stations:read', (f) => `${st(f)}/units`, 'STATION_NOT_FOUND', {
    unsited: true,
  }),
  s('POST', '/stations/:id/units', 'stations:write', (f) => `${st(f)}/units`, 'STATION_NOT_FOUND', {
    unsited: true,
    body: () => ({ name: 'Matrix Unit' }),
  }),
  s(
    'PATCH',
    '/stations/:id/units/:unitId',
    'stations:write',
    (f) => `${st(f)}/units/unt_000000000000`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ name: 'Matrix Unit' }),
      control: ctl(404, 'STATION_UNIT_NOT_FOUND', NO_UNIT),
    },
  ),
  s(
    'DELETE',
    '/stations/:id/units/:unitId',
    'stations:write',
    (f) => `${st(f)}/units/unt_000000000000`,
    'STATION_NOT_FOUND',
    { unsited: true, control: ctl(404, 'STATION_UNIT_NOT_FOUND', NO_UNIT) },
  ),
  s(
    'PUT',
    '/stations/:id/evses/:evseId/unit',
    'stations:write',
    (f) => `${st(f)}/evses/${String(f.evse)}/unit`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({ unitId: null }) },
  ),
  s(
    'POST',
    '/stations/:id/evses/:evseId/retire',
    'stations:write',
    (f) => `${st(f)}/evses/${String(f.evse)}/retire`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/stations/:id/evses/:evseId/connectors/:connectorId/retire',
    'stations:write',
    (f) => `${st(f)}/evses/${String(f.evse)}/connectors/${String(f.connector)}/retire`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/stations/:id/evses/:evseId/restore',
    'stations:write',
    (f) => `${st(f)}/evses/${String(f.evse)}/restore`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/stations/:id/evses/:evseId/connectors/:connectorId/restore',
    'stations:write',
    (f) => `${st(f)}/evses/${String(f.evse)}/connectors/${String(f.connector)}/restore`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/stations/:id/meter-values',
    'stations:read',
    (f) => `${st(f)}/meter-values`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/energy-history',
    'stations:read',
    (f) => `${st(f)}/energy-history`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/revenue-history',
    'stations:read',
    (f) => `${st(f)}/revenue-history`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/uptime-history',
    'stations:read',
    (f) => `${st(f)}/uptime-history`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/popular-times',
    'stations:read',
    (f) => `${st(f)}/popular-times`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/metrics',
    'stations:read',
    (f) => `${st(f)}/metrics`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/stations/:id/sessions',
    'stations:read,sessions:read',
    (f) => `${st(f)}/sessions`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/ocpp-logs',
    'stations:read',
    (f) => `${st(f)}/ocpp-logs`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/stations/:id/credentials',
    'stations:write',
    (f) => `${st(f)}/credentials`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ password: 'Abcdefghijklmnop1234' }),
    },
  ),
  s(
    'DELETE',
    '/stations/:id/unconfirmed-passwords',
    'stations:write',
    (f) => `${st(f)}/unconfirmed-passwords`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/stations/:id/rotate-credentials',
    'stations:write',
    (f) => `${st(f)}/rotate-credentials`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}), control: ctl(409, 'STATION_OFFLINE', OFFLINE) },
  ),
  s(
    'GET',
    '/stations/:id/certificate-install',
    'certificates:read',
    (f) => `${st(f)}/certificate-install`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/stations/:id/certificate-install',
    'certificates:write, stations:write, settings.stationConfig:write',
    (f) => `${st(f)}/certificate-install`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(409, 'CHARGER_CA_NOT_CONFIGURED', 'the test database has no authority'),
    },
  ),
  s(
    'POST',
    '/stations/:id/certificate-install/cancel',
    'certificates:write, stations:write, settings.stationConfig:write',
    (f) => `${st(f)}/certificate-install/cancel`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(404, 'CERTIFICATE_INSTALL_NOT_FOUND', 'no certificate is being installed'),
    },
  ),
  s(
    'POST',
    '/stations/:id/certificate-install/check',
    'certificates:write, stations:write, settings.stationConfig:write',
    (f) => `${st(f)}/certificate-install/check`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}), control: ctl(409, 'STATION_OFFLINE', OFFLINE) },
  ),
  s(
    'POST',
    '/stations/:id/certificate/allow-expired',
    'certificates:write, stations:write, settings.stationConfig:write',
    (f) => `${st(f)}/certificate/allow-expired`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(409, 'CHARGER_CA_NOT_CONFIGURED', 'the test database has no authority'),
    },
  ),
  s(
    'POST',
    '/stations/:id/certificate/revoke',
    'certificates:write, stations:write, settings.stationConfig:write',
    (f) => `${st(f)}/certificate/revoke`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(404, 'STATION_CERTIFICATE_NOT_FOUND', 'the station has no certificate'),
    },
  ),
  s(
    'POST',
    '/stations/:id/confirm-real-station',
    'stations:write',
    (f) => `${st(f)}/confirm-real-station`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}) },
  ),
  s(
    'GET',
    '/stations/:id/security-logs',
    'stations:read',
    (f) => `${st(f)}/security-logs`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/certificates',
    'stations:read, certificates:read',
    (f) => `${st(f)}/certificates`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/stations/:id/certificates/install',
    'stations:write, certificates:write',
    (f) => `${st(f)}/certificates/install`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ certificateType: 'V2GRootCertificate', certificate: TEST_CERTIFICATE_PEM }),
    },
  ),
  s(
    'POST',
    '/stations/:id/certificates/delete',
    'stations:write, certificates:write',
    (f) => `${st(f)}/certificates/delete`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({
        certificateHashData: {
          hashAlgorithm: 'SHA256',
          issuerNameHash: 'a',
          issuerKeyHash: 'b',
          serialNumber: 'c',
        },
      }),
    },
  ),
  s(
    'POST',
    '/stations/:id/certificates/query',
    'stations:write, certificates:write',
    (f) => `${st(f)}/certificates/query`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}) },
  ),
  s(
    'GET',
    '/stations/:id/pricing-groups',
    'stations:read',
    (f) => `${st(f)}/pricing-groups`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/stations/:id/pricing-groups',
    'stations:write',
    (f) => `${st(f)}/pricing-groups`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (_f, w) => ({ pricingGroupId: w.pricingGroup }),
    },
  ),
  s(
    'DELETE',
    '/stations/:id/pricing-groups/:pricingGroupId',
    'stations:write',
    (f, w) => `${st(f)}/pricing-groups/${w.pricingGroup}`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/stations/:id/approve',
    'stations:write',
    (f) => `${st(f)}/approve`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(409, 'NOT_PENDING', 'the seeded station is accepted'),
    },
  ),
  s(
    'POST',
    '/stations/:id/unblock',
    'stations:write',
    (f) => `${st(f)}/unblock`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(409, 'NOT_BLOCKED', 'the seeded station is accepted'),
    },
  ),
  s(
    'POST',
    '/stations/:id/reject',
    'stations:write',
    (f) => `${st(f)}/reject`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(409, 'NOT_PENDING', 'the seeded station is accepted'),
    },
  ),
  // After approve, unblock and reject: their controls need the station accepted.
  s('POST', '/stations/:id/block', 'stations:write', (f) => `${st(f)}/block`, 'STATION_NOT_FOUND', {
    unsited: true,
    body: () => ({}),
  }),
  s(
    'GET',
    '/stations/:id/security-events',
    'stations:read, securityEvents:read',
    (f) => `${st(f)}/security-events`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s('GET', '/stations/:id/events', 'stations:read', (f) => `${st(f)}/events`, 'STATION_NOT_FOUND', {
    unsited: true,
  }),
  s(
    'GET',
    '/stations/:id/variables',
    'stations:read',
    (f) => `${st(f)}/variables`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/firmware-history',
    'stations:read',
    (f) => `${st(f)}/firmware-history`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/charging-profiles',
    'smartCharging:read',
    (f) => `${st(f)}/charging-profiles`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/stations/:id/charging-profiles/refresh',
    'smartCharging:write',
    (f) => `${st(f)}/charging-profiles/refresh`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}), control: ctl(400, 'STATION_OFFLINE', OFFLINE) },
  ),
  s(
    'POST',
    '/stations/:id/charging-profiles/composite',
    'smartCharging:write',
    (f) => `${st(f)}/charging-profiles/composite`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}), control: ctl(400, 'STATION_OFFLINE', OFFLINE) },
  ),
  s(
    'POST',
    '/stations/:id/charging-profiles/clear',
    'smartCharging:write',
    (f) => `${st(f)}/charging-profiles/clear`,
    'STATION_NOT_FOUND',
    { unsited: true, body: () => ({}), control: ctl(400, 'STATION_OFFLINE', OFFLINE) },
  ),
  s(
    'POST',
    '/stations/:id/charging-profiles/push',
    'smartCharging:write',
    (f) => `${st(f)}/charging-profiles/push`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (_f, w) => ({ templateId: w.A.profileTemplate }),
      control: ctl(400, 'STATION_OFFLINE', OFFLINE),
    },
  ),
  s(
    'POST',
    '/stations/:id/configurations/push',
    'stations:write, settings.stationConfig:write',
    (f) => `${st(f)}/configurations/push`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: (_f, w) => ({ templateId: w.A.configTemplate }),
      control: ctl(400, 'STATION_OFFLINE', OFFLINE),
    },
  ),
  s(
    'GET',
    '/stations/:id/ev-charging-needs',
    'stations:read',
    (f) => `${st(f)}/ev-charging-needs`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'GET',
    '/stations/:id/ev-charging-schedules',
    'stations:read',
    (f) => `${st(f)}/ev-charging-schedules`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  // station SIM (feature off in the test database: the control gets its 400)
  s('GET', '/stations/:id/sim', 'stations:read', (f) => `${st(f)}/sim`, 'STATION_NOT_FOUND', {
    unsited: true,
    adminStatus: 400,
  }),
  s(
    'GET',
    '/stations/:id/sim/timeline',
    'stations:read',
    (f) => `${st(f)}/sim/timeline`,
    'STATION_NOT_FOUND',
    { unsited: true, adminStatus: 400 },
  ),
  s(
    'POST',
    '/stations/:id/sim/refresh',
    'stations:read',
    (f) => `${st(f)}/sim/refresh`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(
        400,
        'SIM_FEATURE_DISABLED',
        'no SIM provider is on in the test database, checked after the site check',
      ),
    },
  ),
  s(
    'POST',
    '/stations/:id/sim/network-reset',
    'stations:write, sims:write',
    (f) => `${st(f)}/sim/network-reset`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(
        400,
        'SIM_PROVIDER_NOT_CONFIGURED',
        'no SIM provider is on in the test database, checked after the site check',
      ),
    },
  ),
  s(
    'DELETE',
    '/stations/:id/sim/attachment',
    'stations:write, sims:write',
    (f) => `${st(f)}/sim/attachment`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      control: ctl(
        400,
        'SIM_FEATURE_DISABLED',
        'the SIM switches are off in the test database, checked after the site check',
      ),
    },
  ),
  // Confirm SIM needs access to every site: a site-restricted admin gets 404
  // even for a station of its own site.
  c(
    'POST',
    '/stations/:id/sim/attachment/confirm',
    'stations:write, sims:write',
    (f) => `${st(f)}/sim/attachment/confirm`,
    'STATION_NOT_FOUND',
    {
      body: () => ({ attachmentId: 1 }),
      control: ctl(
        400,
        'SIM_FEATURE_DISABLED',
        'the SIM switches are off in the test database, checked after the site check',
      ),
    },
  ),
  s(
    'GET',
    '/stations/:id/monitoring-rules',
    'stations:read',
    (f) => `${st(f)}/monitoring-rules`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/stations/:id/monitoring-rules',
    'stations:write, settings.stationConfig:write',
    (f) => `${st(f)}/monitoring-rules`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ component: 'EVSE', variable: 'Power', type: 'UpperThreshold', value: 10 }),
      control: {
        status: 400,
        code: 'NOT_SUPPORTED',
        reason:
          'variable monitoring needs an online OCPP 2.1 station; the fixture station is 1.6, checked after the site check',
      },
    },
  ),
  s(
    'DELETE',
    '/stations/:id/monitoring-rules/:ruleId',
    'stations:write, settings.stationConfig:write',
    (f) => `${st(f)}/monitoring-rules/${String(f.monitor)}`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      mixed: [
        {
          url: (a, f) => `/stations/${a.station}/monitoring-rules/${String(f.monitor)}`,
          code: 'RULE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'GET',
    '/stations/:id/event-alerts',
    'stations:read',
    (f) => `${st(f)}/event-alerts`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),
  s(
    'POST',
    '/stations/:id/event-alerts/:alertId/acknowledge',
    'stations:write',
    (f) => `${st(f)}/event-alerts/${String(f.alert)}/acknowledge`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      mixed: [
        {
          url: (a, f) => `/stations/${a.station}/event-alerts/${String(f.alert)}/acknowledge`,
          body: () => ({}),
          code: 'ALERT_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'GET',
    '/stations/:id/standalone-meter-values',
    'stations:read',
    (f) => `${st(f)}/standalone-meter-values`,
    'STATION_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'GET',
    '/stations/:id/neighbors',
    'stations:read',
    (f) => `${st(f)}/neighbors`,
    'STATION_NOT_FOUND',
    {
      unsited: true,
    },
  ),

  // support cases
  l('/support-cases', 'support:read', undefined, { unsited: true }),
  l('/support-cases/unread-count', 'support:read', undefined, {
    provenBy: 'counts unread support cases only at the user sites',
  }),
  l('/support-cases/unassigned-count', 'support:read', undefined, {
    provenBy: 'counts unassigned support cases only at the user sites',
  }),
  s(
    'GET',
    '/support-cases/:id',
    'support:read',
    (f) => `/support-cases/${f.supportCase}`,
    'SUPPORT_CASE_NOT_FOUND',
    { unsited: true },
  ),
  s(
    'POST',
    '/support-cases/:id/read',
    'support:read',
    (f) => `/support-cases/${f.supportCase}/read`,
    'SUPPORT_CASE_NOT_FOUND',
    { unsited: true, body: () => ({}) },
  ),
  s('POST', '/support-cases', 'support:write', () => '/support-cases', 'STATION_NOT_FOUND', {
    unsited: true,
    body: (f) => ({
      subject: 'S',
      description: 'D',
      category: 'charging_failure',
      stationId: f.station,
    }),
  }),
  s(
    'PATCH',
    '/support-cases/:id',
    'support:write',
    (f) => `/support-cases/${f.supportCase}`,
    'SUPPORT_CASE_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ subject: 'Changed' }),
    },
  ),
  s(
    'POST',
    '/support-cases/:id/messages',
    'support:write',
    (f) => `/support-cases/${f.supportCase}/messages`,
    'SUPPORT_CASE_NOT_FOUND',
    { unsited: true, body: () => ({ body: 'Hello' }) },
  ),
  s(
    'POST',
    '/support-cases/:id/attachments/upload-url',
    'support:write',
    (f) => `/support-cases/${f.supportCase}/attachments/upload-url`,
    'SUPPORT_CASE_NOT_FOUND',
    {
      unsited: true,
      body: () => ({
        sendId: '00000000-0000-4000-8000-000000000001',
        fileName: 'a.txt',
        contentType: 'text/plain',
        fileSize: 10,
      }),
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  s(
    'POST',
    '/support-cases/:id/messages/:messageId/attachments/upload-url',
    'support:write',
    (f) => `/support-cases/${f.supportCase}/messages/${String(f.message)}/attachments/upload-url`,
    'SUPPORT_CASE_NOT_FOUND',
    {
      unsited: true,
      body: () => ({ fileName: 'a.txt', contentType: 'text/plain', fileSize: 10 }),
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  s(
    'POST',
    '/support-cases/:id/messages/:messageId/attachments',
    'support:write',
    (f) => `/support-cases/${f.supportCase}/messages/${String(f.message)}/attachments`,
    'SUPPORT_CASE_NOT_FOUND',
    {
      unsited: true,
      body: () => ({
        fileName: 'a.txt',
        fileSize: 10,
        contentType: 'text/plain',
        s3Key: 'k',
        s3Bucket: 'b',
      }),
      control: ctl(
        400,
        'VALIDATION_ERROR',
        'without S3 no upload URL was issued for the attachment',
      ),
      mixed: [
        {
          url: (a, f) =>
            `/support-cases/${a.supportCase}/messages/${String(f.message)}/attachments`,
          body: () => ({
            fileName: 'a.txt',
            fileSize: 10,
            contentType: 'text/plain',
            s3Key: 'k',
            s3Bucket: 'b',
          }),
          code: 'MESSAGE_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'GET',
    '/support-cases/:id/messages/:messageId/attachments/:attachmentId/download-url',
    'support:read',
    (f) =>
      `/support-cases/${f.supportCase}/messages/${String(f.message)}/attachments/${String(f.attachment)}/download-url`,
    'SUPPORT_CASE_NOT_FOUND',
    {
      unsited: true,
      adminStatus: 400,
      mixed: [
        {
          url: (a, f) =>
            `/support-cases/${a.supportCase}/messages/${String(a.message)}/attachments/${String(f.attachment)}/download-url`,
          code: 'ATTACHMENT_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'DELETE',
    '/support-cases/:id/messages/:messageId/attachments/:attachmentId',
    'support:write',
    (f) =>
      `/support-cases/${f.supportCase}/messages/${String(f.message)}/attachments/${String(f.attachment)}`,
    'SUPPORT_CASE_NOT_FOUND',
    {
      unsited: true,
      mixed: [
        {
          url: (a, f) =>
            `/support-cases/${a.supportCase}/messages/${String(f.message)}/attachments/${String(f.attachment)}`,
          code: 'ATTACHMENT_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'POST',
    '/support-cases/:id/refund',
    'support:write, payments:write',
    (f) => `/support-cases/${f.supportCase}/refund`,
    'SUPPORT_CASE_NOT_FOUND',
    {
      unsited: true,
      body: (f) => ({ sessionId: f.session }),
      control: ctl(400, 'MISSING_PAYMENT_INTENT', NO_PROVIDER_PAYMENT),
      mixed: [
        {
          url: (a) => `/support-cases/${a.supportCase}/refund`,
          body: (_a, f) => ({ sessionId: f.session }),
          status: 400,
          code: 'SESSION_NOT_LINKED',
        },
      ],
    },
  ),
  s(
    'POST',
    '/support-cases/:id/ai-assist',
    'support:write',
    (f) => `/support-cases/${f.supportCase}/ai-assist`,
    'CASE_NOT_FOUND',
    {
      unsited: true,
      body: () => ({}),
      control: ctl(
        400,
        'SUPPORT_AI_NOT_CONFIGURED',
        'no support AI is configured in the test database',
      ),
    },
  ),
  s(
    'GET',
    '/support-cases/:id/neighbors',
    'support:read',
    (f) => `/support-cases/${f.supportCase}/neighbors`,
    'SUPPORT_CASE_NOT_FOUND',
    { unsited: true },
  ),

  // tokens: the token is company-wide, its sessions are per site
  l('/tokens/:id/sessions', 'tokens:read', (_f, w) => `/tokens/${w.token}/sessions`, {
    unsited: true,
  }),

  // unmanaged loads
  s(
    'POST',
    '/sites/:siteId/unmanaged-loads',
    'loadManagement:write',
    (f) => `${sit(f)}/unmanaged-loads`,
    'SITE_NOT_FOUND',
    {
      body: (f) => ({ name: 'Load X', estimatedDrawKw: 1, panelId: f.panel }),
      mixed: [
        {
          url: (a) => `/sites/${a.site}/unmanaged-loads`,
          body: (_a, f) => ({ name: 'Load X', estimatedDrawKw: 1, panelId: f.panel }),
          status: 400,
          code: 'INVALID_PANEL',
        },
      ],
    },
  ),
  s(
    'GET',
    '/sites/:siteId/unmanaged-loads',
    'loadManagement:read',
    (f) => `${sit(f)}/unmanaged-loads`,
    'SITE_NOT_FOUND',
  ),
  s(
    'PATCH',
    '/sites/:siteId/unmanaged-loads/:id',
    'loadManagement:write',
    (f) => `${sit(f)}/unmanaged-loads/${f.load}`,
    'SITE_NOT_FOUND',
    {
      body: () => ({ name: 'Renamed' }),
      mixed: [
        {
          url: (a, f) => `/sites/${a.site}/unmanaged-loads/${f.load}`,
          body: () => ({ name: 'Renamed' }),
          code: 'LOAD_NOT_FOUND',
        },
      ],
    },
  ),
  s(
    'DELETE',
    '/sites/:siteId/unmanaged-loads/:id',
    'loadManagement:write',
    (f) => `${sit(f)}/unmanaged-loads/${f.load}`,
    'SITE_NOT_FOUND',
    {
      control: { order: 990 },
      mixed: [
        { url: (a, f) => `/sites/${a.site}/unmanaged-loads/${f.load}`, code: 'LOAD_NOT_FOUND' },
      ],
    },
  ),

  // users (a restricted operator manages only users within its sites)
  l('/users', 'users:read'),
  s('POST', '/users', 'users:write', () => '/users', 'INVALID_SITE_IDS', {
    status: 400,
    body: (f, w) => ({
      email: 'matrix-new@test.com',
      roleId: w.role,
      siteIds: [f.site],
    }),
  }),
  s('GET', '/users/:id', 'users:read', (f) => `/users/${f.user}`, 'USER_NOT_FOUND'),
  s('PATCH', '/users/:id', 'users:write', (f) => `/users/${f.user}`, 'USER_NOT_FOUND', {
    body: () => ({ firstName: 'Changed' }),
  }),
  s(
    'POST',
    '/users/:id/reset-password',
    'users:write',
    (f) => `/users/${f.user}/reset-password`,
    'USER_NOT_FOUND',
    {
      // The fresh proof of the actors' password; an API key ignores it.
      body: () => ({
        password: 'NewPassword123!',
        proof: { kind: 'password', password: 'TestPassword1' },
      }),
    },
  ),
  s('DELETE', '/users/:id', 'users:write', (f) => `/users/${f.user}`, 'USER_NOT_FOUND'),
  // Another user's avatar: the profile field scope of PATCH /users/:id.
  s('PUT', '/users/:id/avatar', 'users:write', (f) => `/users/${f.user}/avatar`, 'USER_NOT_FOUND', {
    body: () => ({ style: 'avataaars', seed: 'Matrix', options: {} }),
  }),
  s(
    'DELETE',
    '/users/:id/avatar',
    'users:write',
    (f) => `/users/${f.user}/avatar`,
    'USER_NOT_FOUND',
  ),
  s(
    'POST',
    '/users/:id/avatar/upload-url',
    'users:write',
    (f) => `/users/${f.user}/avatar/upload-url`,
    'USER_NOT_FOUND',
    {
      body: () => ({ fileName: 'a.png', contentType: 'image/png', fileSize: 10 }),
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  s(
    'POST',
    '/users/:id/avatar/image',
    'users:write',
    (f) => `/users/${f.user}/avatar/image`,
    'USER_NOT_FOUND',
    {
      body: (f) => ({
        s3Key: `ai-uploads/quarantine/avatars/users/${f.user}/0b9a4c1e-2d3f-4a5b-8c7d-9e0f1a2b3c4d/avatar`,
        s3Bucket: 'bucket',
      }),
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  s(
    'DELETE',
    '/users/:id/sso-link',
    'users:write',
    (f) => `/users/${f.user}/sso-link`,
    'USER_NOT_FOUND',
    {
      body: () => ({ proof: { kind: 'password', password: 'TestPassword1' } }),
    },
  ),
  s(
    'POST',
    '/users/:id/resend-invite',
    'users:write',
    (f) => `/users/${f.user}/resend-invite`,
    'USER_NOT_FOUND',
    {
      body: () => ({ proof: { kind: 'password', password: 'TestPassword1' } }),
    },
  ),
  s(
    'GET',
    '/users/:id/permissions',
    'users:read',
    (f) => `/users/${f.user}/permissions`,
    'USER_NOT_FOUND',
  ),
  s(
    'PUT',
    '/users/:id/permissions',
    'users:write',
    (f) => `/users/${f.user}/permissions`,
    'USER_NOT_FOUND',
    {
      body: () => ({ permissions: [] }),
    },
  ),
  s(
    'GET',
    '/users/:id/neighbors',
    'users:read',
    (f) => `/users/${f.user}/neighbors`,
    'USER_NOT_FOUND',
  ),
  s(
    'POST',
    '/users/:id/mfa/reset',
    'users:write',
    (f) => `/users/${f.user}/mfa/reset`,
    'USER_NOT_FOUND',
    {
      // The fresh proof of the actors' password; an API key ignores it.
      body: () => ({ proof: { kind: 'password', password: 'TestPassword1' } }),
    },
  ),
  s(
    'POST',
    '/users/:id/unlock',
    'users:write',
    (f) => `/users/${f.user}/unlock`,
    'USER_NOT_FOUND',
    {
      // The fresh proof of the actors' password; an API key ignores it.
      body: () => ({ proof: { kind: 'password', password: 'TestPassword1' } }),
    },
  ),
  s(
    'GET',
    '/users/:id/api-keys',
    'users:read',
    (f) => `/users/${f.user}/api-keys`,
    'USER_NOT_FOUND',
  ),
  s(
    'DELETE',
    '/users/:id/api-keys/:keyId',
    'users:write',
    (f) => `/users/${f.user}/api-keys/1`,
    'USER_NOT_FOUND',
    {
      control: {
        status: 404,
        code: 'API_KEY_NOT_FOUND',
        reason: 'the matrix users hold no API key: the user check passed, the key lookup refuses',
      },
    },
  ),
  // system, security and SSO settings: all-site access only (REVIEW2 #1, #2)
  // REVIEW2 #2: generic settings hold the payment provider, currency, secrets and SMTP.
  // A restricted user gets only SITE_RESTRICTED_SETTING_KEYS.
  l('/settings', 'settings.system:read', undefined, {
    noLimit: true,
    provenBy: 'keeps settings secrets and company settings from restricted users (REVIEW2 #2)',
  }),
  c(
    'GET',
    '/settings/:key',
    'settings.system:read',
    () => '/settings/twilio.authTokenEnc',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PATCH',
    '/settings/:key',
    'settings.system:write',
    () => '/settings/company.currency',
    'SETTING_NOT_FOUND',
    { body: () => ({ value: 'USD' }) },
  ),
  c(
    'PUT',
    '/settings/:key',
    'settings.system:write',
    () => '/settings/company.name',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ value: 'Matrix Company' }),
    },
  ),
  c(
    'DELETE',
    '/settings/:key',
    'settings.system:write',
    () => '/settings/matrix.deletable',
    'SETTING_NOT_FOUND',
  ),
  // Settings > AI is company-wide; the defaults route answers like the AI settings.
  c(
    'GET',
    '/settings/ai/defaults',
    'settings.ai:read',
    () => '/settings/ai/defaults',
    'SETTING_NOT_FOUND',
  ),
  // The AI alerts (provider quota, company budget) are company-wide like Settings > AI.
  c('GET', '/ai/alerts', 'settings.ai:read', () => '/ai/alerts', 'SETTING_NOT_FOUND'),
  c(
    'GET',
    '/settings/notifications/webhook-signing-secret',
    'settings.system:read',
    () => '/settings/notifications/webhook-signing-secret',
    'SETTING_NOT_FOUND',
  ),
  c(
    'POST',
    '/settings/notifications/webhook-signing-secret',
    'settings.system:write',
    () => '/settings/notifications/webhook-signing-secret',
    'SETTING_NOT_FOUND',
  ),
  c(
    'DELETE',
    '/settings/notifications/webhook-signing-secret',
    'settings.system:write',
    () => '/settings/notifications/webhook-signing-secret',
    'SETTING_NOT_FOUND',
  ),
  c(
    'GET',
    '/settings/s3/status',
    'settings.system:read',
    () => '/settings/s3/status',
    'SETTING_NOT_FOUND',
  ),
  c('PUT', '/settings/s3', 'settings.system:write', () => '/settings/s3', 'SETTING_NOT_FOUND', {
    body: () => ({
      bucket: 'matrix-bucket',
      region: 'us-east-1',
      accessKeyId: 'AKIAMATRIX',
      secretAccessKey: 'matrix-secret',
    }),
    // Last of all: S3 stays unconfigured for the storage controls before it.
    control: { order: 2000 },
  }),
  c(
    'PUT',
    '/settings/einvoice-endpoint',
    'settings.system:write',
    () => '/settings/einvoice-endpoint',
    'SETTING_NOT_FOUND',
    { body: () => ({ scheme: '0204', id: '991-12345-67' }) },
  ),
  // The host and port stay empty and 587, so the save needs no fresh proof.
  c('PUT', '/settings/smtp', 'settings.system:write', () => '/settings/smtp', 'SETTING_NOT_FOUND', {
    body: () => ({ host: '', port: 587, username: 'matrix', from: 'matrix@example.com' }),
  }),
  c(
    'POST',
    '/settings/s3/test',
    'settings.system:write',
    () => '/settings/s3/test',
    'SETTING_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(400, 'STORAGE_NOT_CONFIGURED', NO_S3),
    },
  ),
  // REVIEW3 #1: the payment provider, integrations, URLs, CORS and rate limits.
  c('GET', '/system/info', 'settings.system:read', () => '/system/info', 'SETTING_NOT_FOUND'),
  // REVIEW3 #3: the response cache is shared by every site.
  c('POST', '/cache/flush', 'settings.system:write', () => '/cache/flush', 'SETTING_NOT_FOUND', {
    control: ctl(500, 'INTERNAL_ERROR', 'the response cache is disabled in tests'),
  }),
  // REVIEW2 #1: SSO and MFA settings decide who signs in.
  c(
    'GET',
    '/security/settings',
    'settings.security:read',
    () => '/security/settings',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/security/recaptcha',
    'settings.security:write',
    () => '/security/recaptcha',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ enabled: false, siteKey: 'matrix-site-key', threshold: 0.5 }),
    },
  ),
  c('PUT', '/security/mfa', 'settings.security:write', () => '/security/mfa', 'SETTING_NOT_FOUND', {
    body: () => ({
      emailEnabled: false,
      totpEnabled: false,
      smsEnabled: false,
      // Other accounts of the fixture use these methods.
      acceptAffected: true,
    }),
  }),
  c(
    'PUT',
    '/security/password-policy',
    'settings.security:write',
    () => '/security/password-policy',
    'SETTING_NOT_FOUND',
    {
      body: () => ({
        minLength: 12,
        requireUppercase: true,
        requireLowercase: true,
        requireNumber: true,
        requireSymbol: false,
      }),
    },
  ),
  c(
    'PUT',
    '/security/sessions',
    'settings.security:write',
    () => '/security/sessions',
    'SETTING_NOT_FOUND',
    {
      body: () => ({
        operatorAccessMinutes: 60,
        operatorRefreshDays: 30,
        driverAccessMinutes: 60,
        driverRefreshDays: 30,
      }),
    },
  ),
  c('GET', '/sso/settings', 'settings.security:read', () => '/sso/settings', 'SETTING_NOT_FOUND'),
  c('PUT', '/sso/settings', 'settings.security:write', () => '/sso/settings', 'SETTING_NOT_FOUND', {
    body: () => ({
      enabled: false,
      provider: 'custom',
      entryPoint: 'https://idp.example.com/sso',
      issuer: 'evtivity',
      autoProvision: false,
      defaultRoleId: '',
      attributeMapping: {},
      proof: { kind: 'password', password: 'TestPassword1' },
    }),
  }),

  // Plug and Charge settings: all-site access only (REVIEW2 #9)
  c(
    'GET',
    '/pnc/settings',
    'settings.integrations:read',
    () => '/pnc/settings',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/pnc/settings',
    'settings.integrations:write',
    () => '/pnc/settings',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ enabled: true }),
    },
  ),
  c(
    'POST',
    '/pnc/settings/test-provider',
    'settings.integrations:write',
    () => '/pnc/settings/test-provider',
    'SETTING_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'GET',
    '/pnc/settings/local-ca',
    'settings.integrations:read',
    () => '/pnc/settings/local-ca',
    'SETTING_NOT_FOUND',
  ),
  // Plug and Charge trust store writes: all-site access only (REVIEW2 #9)
  c(
    'POST',
    '/pnc/ca-certificates',
    'certificates:write',
    () => '/pnc/ca-certificates',
    'CA_CERT_NOT_FOUND',
    { body: () => ({ certificate: TEST_CERTIFICATE_PEM, certificateType: 'V2GRootCertificate' }) },
  ),
  c(
    'DELETE',
    '/pnc/ca-certificates/:id',
    'certificates:write',
    (_f, w) => `/pnc/ca-certificates/${String(w.caCertificate)}`,
    'CA_CERT_NOT_FOUND',
  ),
  c(
    'POST',
    '/pnc/refresh-root-certificates',
    'certificates:write',
    () => '/pnc/refresh-root-certificates',
    'CA_CERT_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(
        502,
        'PKI_ROOT_REFRESH_FAILED',
        'no PKI provider is configured in the test database',
      ),
    },
  ),
  // The authority of the charger certificates: company-wide, its private key never leaves the CSMS.
  c(
    'GET',
    '/settings/charger-certificate-authority',
    'settings.system:read',
    () => '/settings/charger-certificate-authority',
    'SETTING_NOT_FOUND',
  ),
  c(
    'POST',
    '/settings/charger-certificate-authority',
    'settings.system:write',
    () => '/settings/charger-certificate-authority',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ organizationName: 'Example' }),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  c(
    'POST',
    '/settings/charger-certificate-authority/check',
    'settings.system:write',
    () => '/settings/charger-certificate-authority/check',
    'SETTING_NOT_FOUND',
    { body: () => ({ organizationName: 'Example', certificate: 'x', privateKey: 'x' }) },
  ),
  c(
    'PUT',
    '/settings/charger-certificate-authority',
    'settings.system:write',
    () => '/settings/charger-certificate-authority',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ organizationName: 'Example', certificate: 'x', privateKey: 'x' }),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  c(
    'POST',
    '/settings/charger-certificate-authority/:id/stop-trusting',
    'settings.system:write',
    () => '/settings/charger-certificate-authority/cca_000000000001/stop-trusting',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ onlyWayIn: 0, mayStillSwitch: 0 }),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  // The roots the CSMS brings to the chargers: company-wide, as the authority.
  c(
    'GET',
    '/settings/charger-server-roots',
    'settings.system:read',
    () => '/settings/charger-server-roots',
    'SETTING_NOT_FOUND',
  ),
  c(
    'POST',
    '/settings/charger-server-roots',
    'settings.system:write',
    () => '/settings/charger-server-roots',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ rootFor: 'server', certificate: 'x' }),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  c(
    'GET',
    '/settings/charger-server-roots/:id/chargers',
    'settings.system:read',
    () => '/settings/charger-server-roots/srt_000000000001/chargers',
    'SETTING_NOT_FOUND',
    // The database of the matrix holds no root.
    { adminStatus: 404 },
  ),
  c(
    'POST',
    '/settings/charger-server-roots/:id/chargers/:stationId/check',
    'settings.system:write',
    (f) => `/settings/charger-server-roots/srt_000000000001/chargers/${f.station}/check`,
    'SETTING_NOT_FOUND',
    {
      body: () => ({ checked: true }),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  c(
    'POST',
    '/settings/charger-server-roots/:id/server-certificate',
    'settings.system:write',
    () => '/settings/charger-server-roots/srt_000000000001/server-certificate',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ serverCertificate: 'x' }),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  c(
    'POST',
    '/settings/charger-server-roots/:id/remove',
    'settings.system:write',
    () => '/settings/charger-server-roots/srt_000000000001/remove',
    'SETTING_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  // The Local Controller CA: company-wide, the key never leaves the CSMS.
  c(
    'GET',
    '/settings/local-controller-ca',
    'settings.system:read',
    () => '/settings/local-controller-ca',
    'SETTING_NOT_FOUND',
  ),
  c(
    'GET',
    '/settings/local-controller-ca/csms-root',
    'settings.system:read',
    () => '/settings/local-controller-ca/csms-root',
    'SETTING_NOT_FOUND',
  ),
  c(
    'PUT',
    '/settings/local-controller-ca/csms-root',
    'settings.system:write',
    () => '/settings/local-controller-ca/csms-root',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ certificates: '' }),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  c(
    'POST',
    '/settings/local-controller-ca/generate',
    'settings.system:write',
    () => '/settings/local-controller-ca/generate',
    'SETTING_NOT_FOUND',
    {
      body: () => ({ dnsSuffix: 'lc.example.com' }),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  c(
    'PUT',
    '/settings/local-controller-ca',
    'settings.system:write',
    () => '/settings/local-controller-ca',
    'SETTING_NOT_FOUND',
    {
      body: () => ({
        certificate: TEST_CERTIFICATE_PEM,
        privateKey: 'x',
        dnsSuffix: 'lc.example.com',
      }),
      control: ctl(400, 'VALIDATION_ERROR', 'the request carries no fresh proof of the account'),
    },
  ),
  c(
    'POST',
    '/pnc/settings/local-ca',
    'settings.integrations:write',
    () => '/pnc/settings/local-ca',
    'SETTING_NOT_FOUND',
    { body: () => ({}) },
  ),
  c(
    'POST',
    '/pnc/settings/local-ca/cpo-sub-ca',
    'settings.integrations:write',
    () => '/pnc/settings/local-ca/cpo-sub-ca',
    'SETTING_NOT_FOUND',
    {
      body: () => ({}),
      control: ctl(
        409,
        'LOCAL_CPO_SUB_CA_EXISTS',
        'the CA created by the entry above already has its CPO Sub-CAs',
      ),
    },
  ),

  // fleets: the records are company-wide, their station counts per site (REVIEW2 #15)
  l('/fleets', 'fleets:read', undefined, {
    counts: [{ path: 'data.[name=Fleet 1].stationCount', all: 3, a: 1 }],
  }),
  // The Dashboard fleet summary counts sessions at the caller's sites; the credit
  // limit and the fleet invoices span every site: all-site users only.
  // The Dashboard Charging Sessions item: the fleets' sessions at the caller's sites.
  l('/fleets/dashboard-sessions', 'fleets:read, sessions:read', () => '/fleets/dashboard-sessions'),
  l('/fleets/metrics-summary', 'fleets:read', () => '/fleets/metrics-summary?days=90', {
    noLimit: true,
    hidden: ['creditLimit', 'invoices'],
  }),
  // REVIEW2 #15: credit and billing profile are company-wide money settings.
  l('/fleets/:id', 'fleets:read', (_f, w) => `/fleets/${w.fleet}`, {
    noLimit: true,
    hidden: [
      'creditLimitCents',
      'creditLimitWarningPercent',
      'billingContactEmails',
      'billingLegalName',
      'billingStreet',
      'billingCity',
      'billingState',
      'billingZip',
      'billingCountry',
      'billingTaxId',
      'invoiceLanguage',
      'paymentTermsDays',
      'autoInvoice',
    ],
  }),
  // The fleet users of a fleet are company-wide accounts: all-site admins only.
  c(
    'GET',
    '/fleets/:id/managers',
    'fleets:read, users:read',
    (_f, w) => `/fleets/${w.fleet}/managers`,
    'FLEET_NOT_FOUND',
  ),
  // Fleet RFID card writes span every site: all-site operators and the fleet's
  // own fleet users only; reads stay company-wide.
  c(
    'GET',
    '/fleets/:id/card-sites',
    'fleets:read, fleetCards:write',
    (_f, w) => `/fleets/${w.cardFleet}/card-sites`,
    'FLEET_NOT_FOUND',
  ),
  c(
    'POST',
    '/fleets/:id/cards',
    'fleets:read, fleetCards:write',
    (_f, w) => `/fleets/${w.cardFleet}/cards`,
    'FLEET_NOT_FOUND',
    { body: () => ({ idToken: 'MATRIX-FLEET-CARD-1' }) },
  ),
  c(
    'POST',
    '/fleets/:id/cards/import',
    'fleets:read, fleetCards:write',
    (_f, w) => `/fleets/${w.cardFleet}/cards/import`,
    'FLEET_NOT_FOUND',
    { body: () => ({ csv: 'idToken\nMATRIX-FLEET-IMPORT-1\n' }) },
  ),
  c(
    'PATCH',
    '/fleets/:id/cards/:tokenId',
    'fleets:read, fleetCards:write',
    (_f, w) => `/fleets/${w.cardFleet}/cards/${w.fleetCard}`,
    'FLEET_NOT_FOUND',
    { body: () => ({ label: 'Van 1' }) },
  ),
  c(
    'DELETE',
    '/fleets/:id/cards/:tokenId',
    'fleets:read, fleetCards:write',
    (_f, w) => `/fleets/${w.cardFleet}/cards/${w.fleetCard}`,
    'FLEET_NOT_FOUND',
  ),
  // REVIEW2 #12: fleet delete, members of a fleet with a pricing group or account
  // billing, and accountBillingOptOut need all-site access.
  c('DELETE', '/fleets/:id', 'fleets:write', (_f, w) => `/fleets/${w.fleet}`, 'FLEET_NOT_FOUND', {
    control: {
      url: (_f, w) => `/fleets/${w.pricedFleet}`,
      // Only an empty fleet can be deleted.
      setup: async (_f, w, tools) => {
        await tools.removeFleetDrivers(w.pricedFleet);
      },
    },
  }),
  c(
    'POST',
    '/fleets/:id/drivers',
    'fleets:write',
    (_f, w) => `/fleets/${w.pricedFleet}/drivers`,
    'FLEET_NOT_FOUND',
    { body: (_f, w) => ({ driverId: w.driver2 }) },
  ),
  c(
    'PATCH',
    '/fleets/:id/drivers/:driverId',
    'fleets:write, payments:write',
    (_f, w) => `/fleets/${w.fleet}/drivers/${w.driver}`,
    'FLEET_NOT_FOUND',
    { body: () => ({ accountBillingOptOut: true }) },
  ),
  c(
    'DELETE',
    '/fleets/:id/drivers/:driverId',
    'fleets:write',
    (_f, w) => `/fleets/${w.pricedFleet}/drivers/${w.driver}`,
    'FLEET_NOT_FOUND',
  ),
  // Fleet invitations follow the member rule above: a site-restricted user only
  // for a fleet with no pricing group and no account billing.
  c(
    'GET',
    '/fleets/:id/invitations',
    'fleets:read',
    (_f, w) => `/fleets/${w.pricedFleet}/invitations`,
    'FLEET_NOT_FOUND',
  ),
  c(
    'POST',
    '/fleets/:id/invitations',
    'fleets:write',
    (_f, w) => `/fleets/${w.pricedFleet}/invitations`,
    'FLEET_NOT_FOUND',
    { body: () => ({ email: 'matrix-invite@example.com' }) },
  ),
  c(
    'DELETE',
    '/fleets/:id/invitations/:invitationId',
    'fleets:write',
    (_f, w) => `/fleets/${w.pricedFleet}/invitations/fiv_000000000000`,
    'FLEET_NOT_FOUND',
    {
      control: {
        // The all-site admin revokes a real pending invitation.
        setup: async (_f, w, tools) => {
          await tools.pendingFleetInvitation(w.pricedFleet, 'fiv_000000000000');
        },
      },
    },
  ),
];

/** Operator routes with no site data, each with the reason. */
export const SITE_ISOLATION_ALLOWLIST: AllowlistEntry[] = [
  {
    method: 'GET',
    path: '/ocpi/driver-charges',
    reason:
      'two yes or no values, both false for a restricted user (checked in 251-held-roaming-credits)',
  },
  {
    method: 'GET',
    path: '/ocpi/cdrs/missing-costs',
    reason:
      'a list without a record id: 251-held-roaming-credits checks that it holds sessions of the own sites only',
  },
  {
    method: 'GET',
    path: '/certificates/readiness',
    reason: 'the setup of the OCPP servers and the authority, no data of a site or a station',
  },
  {
    method: 'GET',
    path: '/certificates/lost-chargers',
    reason:
      'two counts, no station: 264-certificate-batches checks that chargers of other sites count apart',
  },
  {
    method: 'GET',
    path: '/certificates/not-renewed',
    reason:
      'counts, no station: 262-certificate-devices checks that it counts chargers of the own sites only',
  },
  {
    method: 'POST',
    path: '/certificates/continue-without-lost',
    reason:
      'takes a number, not a record: 264-certificate-batches checks that it counts and excuses chargers of the own sites only',
  },
  ...['/certificate-batches/preview', '/certificate-batches'].map((path) => ({
    method: 'POST' as const,
    path,
    reason:
      'works on a selection, not one record: 264-certificate-batches checks that it counts and starts chargers of the own sites only',
  })),
  ...(['GET', 'POST'] as const).map((method) => ({
    method,
    path: '/ocpi/cdrs/held-credits',
    reason:
      'works on a partner, not one record: 251-held-roaming-credits checks that it counts and changes credits of the own sites only',
  })),
  {
    method: 'POST',
    path: '/webhooks/payment-terminals/idtech',
    reason: 'provider-signed webhook, no user; the transaction is found by its provider reference',
  },
  ...(
    [
      ['POST', '/access-logs'],
      ['POST', '/access-logs/me'],
      ['POST', '/portal/access-logs'],
    ] as const
  ).map(([method, path]) => ({ method, path, reason: "records the caller's own page access" })),
  ...(['GET', 'POST', 'PATCH', 'DELETE'] as const).flatMap((method) =>
    (method === 'GET' || method === 'POST' ? ['/api-keys'] : ['/api-keys/:id']).map((path) => ({
      method,
      path,
      reason: "the caller's own API keys",
    })),
  ),
  { method: 'GET', path: '/assistant/status', reason: 'AI availability flag, no site data' },
  {
    method: 'GET',
    path: '/system/update-check',
    reason: 'the latest released CSMS version, no site data',
  },
  { method: 'GET', path: '/users/me/ai-usage', reason: "the caller's own AI usage" },
  ...(
    [
      ['GET', '/assistant/conversations'],
      ['GET', '/assistant/conversations/:id'],
      ['PATCH', '/assistant/conversations/:id'],
      ['DELETE', '/assistant/conversations/:id'],
      ['POST', '/assistant/conversations/:id/messages'],
      // confirm and reject
      ['POST', '/assistant/conversations/:id/actions/:actionId/*'],
    ] as const
  ).map(([method, path]) => ({
    method,
    path,
    reason: "the caller's own AI conversations; their tools call the API as the caller",
  })),
  {
    method: 'POST',
    path: '/assistant/attachments/upload-url',
    reason: 'AI chat attachment of the caller; owner-scoped, no site data',
  },
  {
    method: 'POST',
    path: '/assistant/attachments/:id/confirm',
    reason: 'AI chat attachment of the caller; another user gets 404',
  },
  {
    method: 'GET',
    path: '/assistant/attachments/:id/download-url',
    reason: 'AI chat attachment of the caller; another user gets 404',
  },
  {
    method: 'DELETE',
    path: '/assistant/attachments/:id',
    reason: 'AI chat attachment of the caller; another user gets 404',
  },
  {
    method: 'POST',
    path: '/mcp',
    reason:
      'MCP server: every tool runs the API route as the key user, which applies its own site scope; journey TC-AI-MCP-06',
  },
  ...(['GET', 'DELETE'] as const).map((method) => ({
    method,
    path: '/mcp',
    reason: 'MCP server: 405, no data',
  })),
  { method: 'GET', path: '/carbon/factors', reason: 'public carbon factor catalog' },
  { method: 'GET', path: '/carbon/factors/:regionCode', reason: 'public carbon factor catalog' },
  ...(
    [
      ['GET', '/drivers'],
      ['GET', '/drivers/defaults'],
      ['GET', '/drivers/:id'],
      ['POST', '/drivers/:id/portal-invite'],
      ['POST', '/drivers/:id/mfa/reset'],
      ['PUT', '/drivers/:id/avatar'],
      ['DELETE', '/drivers/:id/avatar'],
      ['POST', '/drivers/:id/avatar/upload-url'],
      ['POST', '/drivers/:id/avatar/image'],
      ['GET', '/drivers/:id/billing-address'],
      ['PATCH', '/drivers/:id/billing-address'],
      ['POST', '/drivers'],
      ['PATCH', '/drivers/:id'],
      ['DELETE', '/drivers/:id'],
      ['GET', '/drivers/:id/tokens'],
      ['POST', '/drivers/:id/tokens'],
      ['GET', '/drivers/:id/vehicles'],
      ['GET', '/drivers/:id/vehicles/:vehicleId'],
      ['POST', '/drivers/:id/vehicles'],
      ['PATCH', '/drivers/:id/vehicles/:vehicleId'],
      ['DELETE', '/drivers/:id/vehicles/:vehicleId'],
      ['POST', '/drivers/:id/vehicles/:vehicleId/block'],
      ['POST', '/drivers/:id/vehicles/:vehicleId/unblock'],
      ['GET', '/vehicles/known-id'],
      ['GET', '/vehicles/lookup'],
      ['GET', '/drivers/:id/pricing-groups'],
      ['GET', '/drivers/:id/neighbors'],
      ['GET', '/drivers/:id/payment-methods'],
      ['POST', '/drivers/:id/payment-methods/setup-intent'],
      ['POST', '/drivers/:id/payment-methods'],
      ['POST', '/drivers/:id/payment-methods/setup/submit'],
      ['POST', '/drivers/:id/payment-methods/setup/details'],
      ['DELETE', '/drivers/:id/payment-methods/:pmId'],
      ['PATCH', '/drivers/:id/payment-methods/:pmId/default'],
      ['GET', '/drivers/:id/pnc-contracts'],
      // OD-9: a driver's legal answers follow the driver page (legalDocuments:read on top).
      ['GET', '/drivers/:id/legal-acceptances'],
      ['POST', '/drivers/:id/pnc-contracts'],
      ['POST', '/drivers/:id/pnc-contracts/:contractId/revoke'],
    ] as const
  ).map(([method, path]) => ({
    method,
    path,
    reason: 'drivers are company-wide records; per-site history is in the matrix',
  })),
  ...(
    [
      ['GET', '/tokens/filter-options'],
      ['GET', '/tokens'],
      ['GET', '/tokens/export'],
      ['POST', '/tokens/import'],
      ['POST', '/tokens/bulk-active'],
      ['GET', '/tokens/:id'],
      ['POST', '/tokens'],
      ['PATCH', '/tokens/:id'],
      ['POST', '/tokens/:id/prepaid-money'],
      ['DELETE', '/tokens/:id'],
      ['GET', '/tokens/:id/neighbors'],
    ] as const
  ).map(([method, path]) => ({
    method,
    path,
    reason: 'driver tokens are company-wide records; token sessions are in the matrix',
  })),
  ...(
    [
      ['GET', '/fleets/:id/cards'],
      ['GET', '/fleets/:id/cards/:tokenId/history'],
    ] as const
  ).map(([method, path]) => ({
    method,
    path,
    reason:
      'fleet RFID cards are company-wide records like driver tokens, with no site (writes in the matrix); fleet users: FLEET_SCOPE_ROUTES',
  })),
  ...(
    [
      ['POST', '/fleets'],
      ['PATCH', '/fleets/:id'],
      ['GET', '/fleets/:id/drivers'],
      ['GET', '/fleets/:id/vehicles'],
      ['GET', '/fleets/:id/vehicles/available'],
      ['GET', '/fleets/:id/pricing-groups'],
      ['GET', '/fleets/:id/neighbors'],
    ] as const
  ).map(([method, path]) => ({
    method,
    path,
    reason:
      'fleets and their members are company-wide records; fleet stations, counts, history and the all-site-only writes are in the matrix',
  })),
  ...(['GET /event-alert-rules'] as const).map((k) => ({
    method: 'GET' as const,
    path: k.slice(4),
    reason: 'alert rules are company-wide configuration, readable by every operator',
  })),
  {
    method: 'GET',
    path: '/events/stream',
    reason: 'SSE stream, site-filtered per event (events-cov2, 97-site-access-hardening)',
  },
  {
    method: 'POST',
    path: '/local-controller-setup',
    reason: 'public: the one-time setup code names the controller (225-local-controllers)',
  },
  { method: 'GET', path: '/v1/health', reason: 'health check' },
  { method: 'GET', path: '/v1/version', reason: 'API version' },
  {
    method: 'GET',
    path: '/.well-known/apple-app-site-association',
    reason: 'public mobile app link file built from deployment settings, no site data',
  },
  {
    method: 'GET',
    path: '/.well-known/assetlinks.json',
    reason: 'public mobile app link file built from deployment settings, no site data',
  },
  { method: 'GET', path: '/pricing-holidays', reason: 'pricing reads are company-wide' },
  ...(
    [
      '/pricing-groups',
      '/pricing-groups/:id',
      '/pricing/tariffs',
      '/pricing-groups/:id/tariffs',
      '/pricing-groups/:id/tariffs/:tariffId',
      '/pricing-groups/:id/schedule',
      '/pricing-groups/:id/neighbors',
    ] as const
  ).map((path) => ({ method: 'GET' as const, path, reason: 'pricing reads are company-wide' })),
  {
    method: 'POST',
    path: '/maintenance/preview-message',
    reason: 'renders a message preview, no site data',
  },
  ...(
    [
      ['GET', '/ocpp-event-types'],
      ['GET', '/ocpp-event-template'],
      ['GET', '/ocpp-event-settings'],
      ['GET', '/driver-event-settings'],
      ['GET', '/driver-event-settings/channels'],
      ['GET', '/notification-templates'],
      ['POST', '/email-wrapper/preview'],
      ['POST', '/notification-templates/preview'],
      ['GET', '/station-message-templates'],
      ['POST', '/station-message-templates/preview'],
    ] as const
  ).map(([method, path]) => ({
    method,
    path,
    reason: 'notification and message template reads and previews are company-wide configuration',
  })),
  ...(
    [
      ['GET', '/ocpp/schemas/:action'],
      ['GET', '/ocpp/commands/v21/:action/schema'],
      ['GET', '/ocpp/commands/v16/:action/schema'],
    ] as const
  ).map(([method, path]) => ({ method, path, reason: 'OCPP schema catalog' })),
  ...(
    [
      ['GET', '/octt/runs'],
      ['GET', '/octt/runs/:id'],
      ['GET', '/octt/runs/:id/summary'],
      ['GET', '/octt/runs/:id/neighbors'],
    ] as const
  ).map(([method, path]) => ({ method, path, reason: 'conformance results, no site data' })),
  ...([['GET', '/pnc/ca-certificates']] as const).map(([method, path]) => ({
    method,
    path,
    reason: 'Plug and Charge trust store reads: public root certificates, no site data',
  })),
  { method: 'GET', path: '/reports/types', reason: 'report type catalog' },
  { method: 'GET', path: '/security/public', reason: 'public security settings' },
  ...(
    [
      ['GET', '/portal/branding'],
      ['GET', '/portal/features'],
      ['GET', '/portal/content/:type'],
    ] as const
  ).map(([method, path]) => ({ method, path, reason: 'public portal content' })),
  { method: 'GET', path: '/auth/sso/login', reason: 'single sign-on sign-in' },
  { method: 'POST', path: '/auth/sso/callback', reason: 'single sign-on sign-in' },
  { method: 'GET', path: '/sites/export/template', reason: 'empty CSV template' },
  {
    method: 'GET',
    path: '/support-cases/attachment-storage',
    reason: 'storage configuration flag',
  },
  ...(
    [
      ['POST', '/auth/login'],
      ['POST', '/auth/logout'],
      ['POST', '/auth/refresh'],
      ['POST', '/auth/forgot-password'],
      ['POST', '/auth/reset-password'],
      ['POST', '/auth/force-change-password'],
      ['POST', '/auth/mfa/verify'],
      ['POST', '/auth/mfa/resend'],
      ['POST', '/auth/webauthn/options'],
      ['POST', '/auth/webauthn/verify'],
      ['POST', '/auth/passkey/options'],
      ['POST', '/auth/passkey/verify'],
    ] as const
  ).map(([method, path]) => ({ method, path, reason: 'authentication' })),
  ...(
    [
      ['GET', '/users/me'],
      ['PATCH', '/users/me'],
      ['POST', '/users/me/change-password'],
      ['GET', '/users/me/mfa'],
      ['POST', '/users/me/mfa/setup'],
      ['POST', '/users/me/mfa/confirm'],
      ['POST', '/users/me/mfa/recovery-codes'],
      ['POST', '/users/me/mfa/recovery-codes/webauthn-options'],
      ['POST', '/users/me/mfa/factor-proof'],
      ['POST', '/users/me/phone-verification'],
      ['POST', '/users/me/sso-link'],
      ['DELETE', '/users/me/mfa'],
      ['POST', '/users/me/webauthn/registration-options'],
      ['POST', '/users/me/webauthn/registration'],
      ['GET', '/users/me/webauthn'],
      ['PATCH', '/users/me/webauthn/:id'],
      ['DELETE', '/users/me/webauthn/:id'],
      ['GET', '/users/me/notification-preferences'],
      ['PUT', '/users/me/notification-preferences'],
      ['GET', '/users/me/chatbot-ai-config'],
      ['PUT', '/users/me/chatbot-ai-config'],
      ['DELETE', '/users/me/chatbot-ai-config'],
      ['GET', '/users/me/support-ai-config'],
      ['PUT', '/users/me/support-ai-config'],
      ['DELETE', '/users/me/support-ai-config'],
      ['GET', '/users/me/permissions'],
      ['PUT', '/users/me/avatar'],
      ['DELETE', '/users/me/avatar'],
      ['POST', '/users/me/avatar/upload-url'],
      ['POST', '/users/me/avatar/image'],
      ['GET', '/users/me/dashboard-layout'],
      ['PUT', '/users/me/dashboard-layout'],
      ['DELETE', '/users/me/dashboard-layout'],
    ] as const
  ).map(([method, path]) => ({ method, path, reason: "the caller's own profile" })),
  {
    method: 'GET',
    path: '/users/me/ai-defaults',
    reason: 'built-in AI prompts and model catalog (code constants, no site data)',
  },
  {
    method: 'GET',
    path: '/docs/search',
    reason: 'public documentation passages (website text, no site data)',
  },
  { method: 'GET', path: '/roles', reason: 'role catalog' },
  { method: 'GET', path: '/permissions', reason: 'permission catalog' },
  {
    method: 'POST',
    path: '/webhooks/payments/*',
    reason: 'payment provider webhooks, signature-verified, no operator',
  },
];

// ---------------------------------------------------------------------------
// Fleet users
// ---------------------------------------------------------------------------

type FleetUrlFn = (w: MatrixWorld, fx: FleetScopeFixture) => string;

/**
 * A route open to fleet users (`config: { fleetScope: true }`). The coverage
 * guard checks that these keys are exactly the routes whose source sets the
 * flag; the matrix integration test sends each as a fleet user assigned
 * `fleet` (own fleet: `status`), as a fleet user with no fleet (`noFleet`),
 * and with every `other` URL (another fleet's resource, or a resource of the
 * own fleet a fleet user may not read): 404 with its code. Every reply to a
 * fleet user is checked for FLEET_SCOPE_FORBIDDEN_KEYS, the fixture's secret
 * values and the other fleet's ids.
 */
export interface FleetScopeEntry {
  method: MatrixMethod;
  path: string;
  /** Every permission the route needs (a fleet user lacking one gets 403). */
  perm: string;
  /** URL relative to /v1 on the actor's own fleet. */
  url: FleetUrlFn;
  body?: (w: MatrixWorld, fx: FleetScopeFixture) => unknown;
  /** Status on the own fleet (default 200). */
  status?: number;
  /** Error code of that answer, when it is a refusal. */
  code?: string;
  /** Requests a fleet user may not read, each answering 404 with its code. */
  other: { url: FleetUrlFn; code: string }[];
  /**
   * The answer to the fleet user with no fleet (default 403 FLEET_USER_NO_FLEETS; the own
   * API key routes stay open to it).
   */
  noFleet?: { status: number; code?: string };
  /** Ids the own-fleet reply holds: the checks run on real data. */
  shows?: (w: MatrixWorld, fx: FleetScopeFixture) => string[];
  /** Property names the reply never holds for a fleet user, whatever their value. */
  hidden?: string[];
  /** A PDF: only the status and content type are checked. */
  pdf?: boolean;
  /** The fleet card routes: the reply holds the card value and type. */
  cardRoute?: boolean;
  /**
   * Forbidden keys this reply may hold: the billing contacts a fleet user with
   * fleetBilling:read edits (security case 468).
   */
  allowedKeys?: string[];
}

/**
 * Property names no fleet-scope reply to a fleet user holds with a value (a
 * null is allowed: the invoice detail answers paymentReference and metadata
 * as null): an RFID value or type outside the fleet card routes, a Plug and
 * Charge contract, OCPP transaction data, payment record fields, contact data
 * and vehicle identifiers.
 */
export const FLEET_SCOPE_FORBIDDEN_KEYS: readonly string[] = [
  'idToken',
  'tokenType',
  'contractId',
  'emaid',
  'transactionId',
  'paymentRecordId',
  'providerPaymentId',
  'providerCustomerId',
  'paymentMethodId',
  'paymentReference',
  'metadata',
  'email',
  'phone',
  'billingContactEmails',
  'avatar',
  'vin',
  'evccid',
  'macAddress',
];

/** The card keys only the fleet card routes return. */
export const FLEET_CARD_KEYS: readonly string[] = ['idToken', 'tokenType'];

const FLEET_BILLING_KEYS = [
  'creditLimitCents',
  'creditLimitWarningPercent',
  'accountInvoiceRecipient',
  'billingLegalName',
  'billingStreet',
  'billingCity',
  'billingState',
  'billingZip',
  'billingCountry',
  'billingTaxId',
  'invoiceLanguage',
  'paymentTermsDays',
  'autoInvoice',
];

/**
 * What a fleet user with fleetBilling:write never reads on its fleet: the
 * credit limit, the invoice recipient, the payment terms and automatic
 * invoicing. The contacts, bill-to, VAT ID and invoice language it edits.
 */
const FLEET_MANAGER_HIDDEN_KEYS = [
  'creditLimitCents',
  'creditLimitWarningPercent',
  'accountInvoiceRecipient',
  'paymentTermsDays',
  'autoInvoice',
];

const fl = (w: MatrixWorld): string => `/fleets/${w.fleet}`;
const otherFleetUrl: FleetUrlFn = (_w, fx) => `/fleets/${fx.otherFleet}`;
const fleetNotFound = (url: FleetUrlFn): { url: FleetUrlFn; code: string } => ({
  url,
  code: 'FLEET_NOT_FOUND',
});
const invoiceNotFound = (url: FleetUrlFn): { url: FleetUrlFn; code: string } => ({
  url,
  code: 'INVOICE_NOT_FOUND',
});
/** The other fleet's invoice, the own fleet's member invoice and a driver invoice. */
const unreadableInvoices = (suffix: string): { url: FleetUrlFn; code: string }[] => [
  invoiceNotFound((_w, fx) => `/invoices/${fx.otherInvoice}${suffix}`),
  invoiceNotFound((_w, fx) => `/invoices/${fx.memberInvoice}${suffix}`),
  invoiceNotFound((w) => `/invoices/${w.A.invoice}${suffix}`),
];
let fleetCardSeq = 0;
let apiKeySeq = 0;
let apiKeyRevokeSeq = 0;

const apiKeysOf = (fx: FleetScopeFixture): NonNullable<FleetScopeFixture['apiKeys']> => {
  if (fx.apiKeys == null) throw new Error('the fleet user API keys are not seeded');
  return fx.apiKeys;
};
const otherUserKey = {
  url: (_w: MatrixWorld, fx: FleetScopeFixture) => `/api-keys/${String(apiKeysOf(fx).otherUser)}`,
  code: 'API_KEY_NOT_FOUND',
};

export const FLEET_SCOPE_ROUTES: FleetScopeEntry[] = [
  {
    method: 'GET',
    path: '/fleets',
    perm: 'fleets:read',
    url: () => '/fleets?limit=100',
    other: [],
    shows: (w) => [w.fleet],
    hidden: FLEET_BILLING_KEYS,
  },
  {
    method: 'GET',
    path: '/fleets/:id',
    perm: 'fleets:read',
    url: fl,
    other: [fleetNotFound(otherFleetUrl), fleetNotFound((w) => `/fleets/${w.pricedFleet}`)],
    shows: (w) => [w.fleet],
    hidden: FLEET_MANAGER_HIDDEN_KEYS,
    allowedKeys: ['billingContactEmails'],
  },
  // The billing profile a fleet user with fleetBilling:write edits: contacts,
  // bill-to, VAT ID and invoice language only (security case 468).
  {
    method: 'PATCH',
    path: '/fleets/:id/billing-profile',
    perm: 'fleets:read, fleetBilling:write',
    url: (w) => `${fl(w)}/billing-profile`,
    body: () => ({ billingLegalName: 'Fleet Billing Co' }),
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/billing-profile`)],
    shows: (w) => [w.fleet],
    hidden: FLEET_MANAGER_HIDDEN_KEYS,
    allowedKeys: ['billingContactEmails'],
  },
  {
    method: 'GET',
    path: '/fleets/:id/neighbors',
    perm: 'fleets:read',
    url: (w) => `${fl(w)}/neighbors`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/neighbors`)],
  },
  {
    method: 'GET',
    path: '/fleets/:id/drivers',
    perm: 'fleets:read',
    url: (w) => `${fl(w)}/drivers`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/drivers`)],
    shows: (w) => [w.driver],
    hidden: ['accountBillingOptOut', 'createdAt'],
  },
  // Fleet members: invitations and member removal with Manage Fleet Members.
  {
    method: 'GET',
    path: '/fleets/:id/invitations',
    perm: 'fleets:read, fleetMembers:read',
    url: (w) => `${fl(w)}/invitations`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/invitations`)],
  },
  {
    method: 'POST',
    path: '/fleets/:id/invitations',
    perm: 'fleets:read, fleetMembers:write',
    url: (w) => `${fl(w)}/invitations`,
    // One address per request: a fleet takes one invitation per address a day.
    body: () => ({ email: `matrix-fleet-invite-${String((inviteSeq += 1))}@example.com` }),
    status: 202,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/invitations`)],
  },
  {
    method: 'DELETE',
    path: '/fleets/:id/invitations/:invitationId',
    perm: 'fleets:read, fleetMembers:write',
    url: (w) => `${fl(w)}/invitations/fiv_000000000000`,
    status: 404,
    code: 'FLEET_INVITATION_NOT_FOUND',
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/invitations/fiv_000000000000`)],
  },
  {
    method: 'DELETE',
    path: '/fleets/:id/drivers/:driverId',
    perm: 'fleets:read, fleetMembers:write',
    url: (w) => `${fl(w)}/drivers/drv_000000000000`,
    status: 404,
    code: 'DRIVER_NOT_FOUND',
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/drivers/drv_000000000000`)],
  },
  {
    method: 'GET',
    path: '/fleets/:id/vehicles',
    perm: 'fleets:read',
    url: (w) => `${fl(w)}/vehicles`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/vehicles`)],
    shows: (w) => [w.vehicle],
  },
  {
    method: 'GET',
    path: '/fleets/:id/sessions',
    perm: 'fleets:read',
    url: (w) => `${fl(w)}/sessions?limit=100`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/sessions`)],
    shows: (_w, fx) => [fx.session, fx.paidSession],
  },
  {
    method: 'GET',
    path: '/fleets/:id/sessions/export',
    perm: 'fleets:read, sessions:read',
    url: (w) => `${fl(w)}/sessions/export`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/sessions/export`)],
    shows: (_w, fx) => [fx.paidSession],
  },
  {
    method: 'GET',
    path: '/fleets/:id/sessions/:sessionId',
    perm: 'fleets:read, sessions:read',
    url: (w, fx) => `${fl(w)}/sessions/${fx.paidSession}`,
    other: [
      fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/sessions/${fx.otherSession}`),
      { url: (w, fx) => `${fl(w)}/sessions/${fx.otherSession}`, code: 'SESSION_NOT_FOUND' },
      { url: (w, fx) => `${fl(w)}/sessions/${fx.memberSession}`, code: 'SESSION_NOT_FOUND' },
      // A session of a member that is not billed to the fleet.
      { url: (w) => `${fl(w)}/sessions/${w.A.session}`, code: 'SESSION_NOT_FOUND' },
    ],
    shows: (_w, fx) => [fx.paidSession],
  },
  {
    method: 'GET',
    path: '/fleets/metrics-summary',
    perm: 'fleets:read',
    url: (w) => `/fleets/metrics-summary?fleetId=${w.fleet}&days=90`,
    other: [fleetNotFound((_w, fx) => `/fleets/metrics-summary?fleetId=${fx.otherFleet}&days=90`)],
    shows: (_w, fx) => [fx.invoice],
  },
  {
    method: 'GET',
    path: '/fleets/dashboard-sessions',
    perm: 'fleets:read, sessions:read',
    url: (w) => `/fleets/dashboard-sessions?fleetId=${w.fleet}&limit=100`,
    other: [fleetNotFound((_w, fx) => `/fleets/dashboard-sessions?fleetId=${fx.otherFleet}`)],
    shows: (_w, fx) => [fx.paidSession],
  },
  {
    method: 'GET',
    path: '/fleets/:id/metrics',
    perm: 'fleets:read',
    url: (w) => `${fl(w)}/metrics`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/metrics`)],
  },
  {
    method: 'GET',
    path: '/fleets/:id/energy-history',
    perm: 'fleets:read',
    url: (w) => `${fl(w)}/energy-history?days=90`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/energy-history`)],
  },
  {
    method: 'GET',
    path: '/fleets/:id/billing/unbilled',
    perm: 'invoices:read',
    url: (w) => `${fl(w)}/billing/unbilled`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/billing/unbilled`)],
    // The preview totals per driver: the member of last month's fleet session.
    shows: (w) => [w.driver],
    hidden: ['members', 'excluded', 'excludedCount'],
  },
  {
    method: 'GET',
    path: '/fleets/:id/invoices',
    perm: 'invoices:read',
    url: (w) => `${fl(w)}/invoices?limit=100`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/invoices`)],
    shows: (_w, fx) => [fx.invoice],
  },
  {
    method: 'GET',
    path: '/fleets/:id/credit-limit',
    perm: 'fleets:read, payments:read',
    url: (w) => `${fl(w)}/credit-limit`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/credit-limit`)],
  },
  {
    method: 'GET',
    path: '/fleets/:id/usage-limits',
    perm: 'fleets:read',
    url: (w) => `${fl(w)}/usage-limits`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/usage-limits`)],
  },
  {
    method: 'PATCH',
    path: '/fleets/:id/usage-limits',
    perm: 'fleets:read, fleetBilling:write',
    url: (w) => `${fl(w)}/usage-limits`,
    body: () => ({ usageAlertPercent: 75 }),
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/usage-limits`)],
  },
  {
    method: 'GET',
    path: '/invoices/:id',
    perm: 'invoices:read',
    url: (_w, fx) => `/invoices/${fx.invoice}`,
    other: unreadableInvoices(''),
    shows: (_w, fx) => [fx.invoice],
  },
  {
    method: 'GET',
    path: '/invoices/:id/pdf',
    perm: 'invoices:read',
    url: (_w, fx) => `/invoices/${fx.invoice}/pdf`,
    other: unreadableInvoices('/pdf'),
    pdf: true,
  },
  {
    method: 'GET',
    path: '/invoices/:id/einvoice',
    perm: 'invoices:read',
    url: (_w, fx) => `/invoices/${fx.invoice}/einvoice`,
    // The fixture invoice has no e-invoice decided at issue: the own-fleet answer says so.
    status: 404,
    code: 'EINVOICE_NOT_AVAILABLE',
    other: unreadableInvoices('/einvoice'),
  },
  {
    method: 'GET',
    path: '/invoices/:id/download',
    perm: 'invoices:read',
    url: (_w, fx) => `/invoices/${fx.invoice}/download`,
    other: unreadableInvoices('/download'),
    shows: (_w, fx) => [fx.invoice],
  },
  {
    method: 'GET',
    path: '/fleets/:id/cards',
    perm: 'fleets:read, fleetCards:read',
    url: (w) => `${fl(w)}/cards?limit=100`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/cards`)],
    shows: (_w, fx) => [fx.card, fx.cardValue],
    cardRoute: true,
  },
  {
    method: 'GET',
    path: '/fleets/:id/cards/:tokenId/history',
    perm: 'fleets:read, fleetCards:read',
    url: (w, fx) => `${fl(w)}/cards/${fx.card}/history`,
    other: [
      fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/cards/${fx.otherCard}/history`),
      { url: (w, fx) => `${fl(w)}/cards/${fx.otherCard}/history`, code: 'TOKEN_NOT_FOUND' },
    ],
    cardRoute: true,
  },
  {
    method: 'GET',
    path: '/fleets/:id/card-sites',
    perm: 'fleets:read, fleetCards:write',
    url: (w) => `${fl(w)}/card-sites`,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/card-sites`)],
    cardRoute: true,
  },
  {
    method: 'POST',
    path: '/fleets/:id/cards',
    perm: 'fleets:read, fleetCards:write',
    url: (w) => `${fl(w)}/cards`,
    body: () => {
      fleetCardSeq += 1;
      return { idToken: `FLEETSCOPE-NEW-${String(Date.now())}-${String(fleetCardSeq)}` };
    },
    status: 201,
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/cards`)],
    cardRoute: true,
  },
  {
    method: 'POST',
    path: '/fleets/:id/cards/import',
    perm: 'fleets:read, fleetCards:write',
    url: (w) => `${fl(w)}/cards/import`,
    body: () => {
      fleetCardSeq += 1;
      return { csv: `idToken\nFLEETSCOPE-IMPORT-${String(Date.now())}-${String(fleetCardSeq)}\n` };
    },
    other: [fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/cards/import`)],
    cardRoute: true,
  },
  {
    method: 'PATCH',
    path: '/fleets/:id/cards/:tokenId',
    perm: 'fleets:read, fleetCards:write',
    url: (w, fx) => `${fl(w)}/cards/${fx.card}`,
    body: () => ({ label: 'Van 12' }),
    other: [
      fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/cards/${fx.otherCard}`),
      { url: (w, fx) => `${fl(w)}/cards/${fx.otherCard}`, code: 'TOKEN_NOT_FOUND' },
    ],
    shows: (_w, fx) => [fx.card],
    cardRoute: true,
  },
  // The fleet user's own API keys: each key keeps the user's fleet scope and the
  // fleet user permissions; a key of another user answers 404.
  {
    method: 'GET',
    path: '/api-keys',
    perm: 'settings.apiKeys:read',
    url: () => '/api-keys',
    other: [],
    noFleet: { status: 200 },
    shows: (_w, fx) => [`"id":${String(apiKeysOf(fx).patch)}`],
  },
  {
    method: 'POST',
    path: '/api-keys',
    perm: 'settings.apiKeys:write',
    url: () => '/api-keys',
    body: () => {
      apiKeySeq += 1;
      return {
        name: `fleet-scope-${String(Date.now())}-${String(apiKeySeq)}`,
        permissions: ['fleets:read'],
        proof: { kind: 'password', password: 'TestPassword1' },
      };
    },
    status: 201,
    other: [],
    noFleet: { status: 201 },
  },
  {
    method: 'PATCH',
    path: '/api-keys/:id',
    perm: 'settings.apiKeys:write',
    url: (_w, fx) => `/api-keys/${String(apiKeysOf(fx).patch)}`,
    body: () => ({ permissions: ['fleets:read'] }),
    other: [otherUserKey],
    noFleet: { status: 404, code: 'API_KEY_NOT_FOUND' },
  },
  {
    method: 'DELETE',
    path: '/api-keys/:id',
    perm: 'settings.apiKeys:write',
    // Each request revokes another key of the pool: a revoked key answers 404.
    url: (_w, fx) => {
      const pool = apiKeysOf(fx).revoke;
      const id = pool[apiKeyRevokeSeq % pool.length] ?? 0;
      apiKeyRevokeSeq += 1;
      return `/api-keys/${String(id)}`;
    },
    other: [otherUserKey],
    noFleet: { status: 404, code: 'API_KEY_NOT_FOUND' },
  },
  {
    // A fleet user suspends a card (PATCH); only an operator deactivates it for good.
    method: 'DELETE',
    path: '/fleets/:id/cards/:tokenId',
    perm: 'fleets:read, fleetCards:write',
    url: (w, fx) => `${fl(w)}/cards/${fx.spareCard}`,
    status: 403,
    code: 'FORBIDDEN',
    other: [
      fleetNotFound((w, fx) => `${otherFleetUrl(w, fx)}/cards/${fx.otherCard}`),
      { url: (w, fx) => `${fl(w)}/cards/${fx.otherCard}`, code: 'TOKEN_NOT_FOUND' },
    ],
    cardRoute: true,
  },
];
