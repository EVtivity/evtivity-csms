// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CABLE_ONLY_STATUSES, isStatusIn } from '@evtivity/lib/charger-status';
import { STATION_IDENTITY } from '@evtivity/lib/station-identity';
import { defaultSerialNumber } from '@evtivity/lib/station-serial-number';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq, and, or, count, sql, inArray, desc, isNull } from 'drizzle-orm';
import { db, isOperatorStation } from '@evtivity/database';
import {
  cssStations,
  cssEvses,
  cssConfigVariables,
  cssTransactions,
  chargingStations,
  evses,
  connectors,
  sites,
} from '@evtivity/database';
import { keepCertificatesOnly } from '../lib/certificate-only.js';
import { zodSchema } from '../lib/zod-schema.js';
import { itemResponse, paginatedResponse, errorWith } from '../lib/response-schemas.js';
import { stationChangeTimeoutResponse } from '../lib/command-failure.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { paginationQuery } from '../lib/pagination.js';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { VEHICLE_BODY_TYPES } from '@evtivity/lib/vehicle-appearance';
import { getSecuritySeverity, securityEventTypesFor } from '@evtivity/lib/security-severity';
import {
  bootReasonEnum,
  certificateActionEnum,
  certificateSigningUseEnum,
  certificateStatusSourceEnum,
  chargingLimitType,
  chargingNeedsType,
  chargingProfileType,
  chargingScheduleType,
  chargingStateEnum,
  derControlEnum,
  energyTransferModeEnum,
  eventDataType,
  firmwareStatusEnum,
  gridEventFaultEnum,
  hashAlgorithmEnum,
  messageInfoType,
  meterValueType,
  monitoringDataType,
  paymentStatusEnum,
  publishFirmwareStatusEnum,
  reasonEnum,
  sampledValueType,
  streamDataElementType,
  triggerReasonEnum,
  uploadLogStatusEnum,
} from '../lib/ocpp-zod-types-v21.js';
import {
  meterValueType as meterValueType16,
  sampledValueType as sampledValueType16,
  stopReasonEnum as stopReasonEnum16,
} from '../lib/ocpp-zod-types-v16.js';
import { OCPP21_CONFIG_DEFAULTS, OCPP16_CONFIG_DEFAULTS } from '../lib/css-config-defaults.js';
import { authorize } from '../middleware/rbac.js';
import { refuseSecurityProfileChange } from '../lib/security-profile-permission.js';
import { refuseSimulatorTarget } from '../lib/simulator-target.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { siteInScope } from '../lib/site-scope.js';
import type { JwtPayload } from '../plugins/auth.js';
import {
  generateStationPassword,
  isOcpp21,
  isOcpp2x,
  OCPP_PROTOCOLS,
  OCPP201_NETWORK_INTERFACES,
  SIMULATOR_CLIENT_CERTIFICATE_PROBE,
  tryParseJson,
} from '@evtivity/lib';
import { getAuditActor } from '../lib/audit-actor.js';
import {
  ReportedFieldLockedError,
  reportedFieldChange,
  type ReportedStationField,
} from '../lib/station-reported-fields.js';
import { auditStationChange } from '../lib/station-audit.js';
import { tokenAtSessionLimit } from '../lib/token-active-session.js';
import {
  initialStationPassword,
  changeStationPassword,
  changeSecurityProfile,
} from '../services/station-security.service.js';

// Multi-tenant access check for CSS endpoints. Looks up the paired
// charging_stations.siteId for the css_stations row and verifies the
// operator can read it per the same rules as charging_stations:
//   - full access (siteIds == null) wins
//   - no paired charging_stations row, or one with siteId=null, is visible
//     to all-site users only (matches stations.ts behavior for unsited rows).
//     So a site-restricted user cannot create a simulator for a new station
//     id (it would create an unsited station) or take over an unsited one.
//   - otherwise the paired siteId must be in the operator's allow-list
// Returns 404 (not 403) on denial to avoid leaking existence.
async function isCssStationAccessible(stationId: string, userId: string): Promise<boolean> {
  const siteIds = await getUserSiteIds(userId);
  if (siteIds == null) return true;
  const [cs] = await db
    .select({ siteId: chargingStations.siteId })
    .from(chargingStations)
    .where(eq(chargingStations.stationId, stationId))
    .limit(1);
  return siteInScope(siteIds, cs?.siteId);
}

/**
 * Audits a simulator change on the paired charging station. A simulator row
 * without a charging_stations row has no station entity to audit.
 */
async function auditCssStation(
  request: FastifyRequest,
  stationId: string,
  enabled: boolean | null,
  notes: string,
): Promise<void> {
  const [cs] = await db
    .select({ id: chargingStations.id })
    .from(chargingStations)
    .where(eq(chargingStations.stationId, stationId))
    .limit(1);
  if (cs == null) return;
  await auditStationChange(request, cs.id, 'simulator_toggled', {
    after: enabled == null ? { simulator: 'deleted' } : { simulatorEnabled: enabled },
    notes,
  });
}

/**
 * Turns a simulator on (the enable route and Come Online) and audits it. The
 * simulator manager starts an enabled row at its next poll, or at once on Come Online.
 */
async function enableCssStationRow(
  request: FastifyRequest,
  cssStationId: string,
  stationId: string,
  notes: string,
): Promise<typeof cssStations.$inferSelect | undefined> {
  const [updated] = await db
    .update(cssStations)
    .set({ enabled: true, updatedAt: new Date() })
    .where(eq(cssStations.id, cssStationId))
    .returning();
  if (updated == null) return undefined;
  await auditCssStation(request, stationId, true, notes);
  return updated;
}

// ---------------------------------------------------------------------------
// Action version compatibility map
// ---------------------------------------------------------------------------

// High-level actions available on all OCPP versions (no version prefix in URL)
export const HIGH_LEVEL_ACTIONS = [
  'plugIn',
  'authorize',
  'startCharging',
  'stopCharging',
  'unplug',
  'injectFault',
  'clearFault',
  'securityEvent',
  'suspendCharging',
  'resumeCharging',
  'evFull',
  'powerCycle',
  'goOffline',
  'comeOnline',
  'reservationReply',
] as const;

// Plug and Charge EV actions, registered under both v16/ and v21/ prefixes: a 1.6
// station runs them over DataTransfer (OCA application note "Using ISO 15118
// Plug & Charge with OCPP 1.6", ISO 15118-2 EVs only).
export const PNC_ACTIONS = [
  'createPncEv',
  'installPncContract',
  'updatePncContract',
  'authorizePnc',
  'startPncCharging',
] as const;

// Station-initiated messages registered under both v16/ and v21/ prefixes
export const STATION_MESSAGE_ACTIONS = [
  'sendBootNotification',
  'sendHeartbeat',
  'sendStatusNotification',
  'sendMeterValues',
  'sendAuthorize',
  'sendFirmwareStatusNotification',
  'sendDataTransfer',
] as const;

// OCPP 2.x simulator actions that change the simulated device and send no
// message of their own (the station reports through its monitors).
export const SIMULATED_DEVICE_ACTIONS: readonly string[] = ['setSignalStrength'];

export const ACTION_VERSIONS: Record<string, 'all' | 'ocpp1.6' | 'ocpp2.1'> = {
  // High-level actions (all versions, no version prefix)
  plugIn: 'all',
  authorize: 'all',
  startCharging: 'all',
  stopCharging: 'all',
  unplug: 'all',
  injectFault: 'all',
  clearFault: 'all',
  securityEvent: 'all',
  suspendCharging: 'all',
  resumeCharging: 'all',
  evFull: 'all',
  powerCycle: 'all',
  goOffline: 'all',
  comeOnline: 'all',
  reservationReply: 'all',

  // OCPP 2.1 only
  sendTransactionEvent: 'ocpp2.1',
  sendLogStatusNotification: 'ocpp2.1',
  sendSecurityEventNotification: 'ocpp2.1',
  sendNotifyEvent: 'ocpp2.1',
  setSignalStrength: 'ocpp2.1',
  sendNotifyReport: 'ocpp2.1',
  sendNotifyMonitoringReport: 'ocpp2.1',
  sendNotifyChargingLimit: 'ocpp2.1',
  sendNotifyEVChargingNeeds: 'ocpp2.1',
  sendClearedChargingLimit: 'ocpp2.1',
  sendReservationStatusUpdate: 'ocpp2.1',
  sendNotifyDisplayMessages: 'ocpp2.1',
  sendNotifyCustomerInformation: 'ocpp2.1',
  sendSignCertificate: 'ocpp2.1',
  sendGetCertificateStatus: 'ocpp2.1',
  sendGetTransactionStatus: 'ocpp2.1',
  sendReportChargingProfiles: 'ocpp2.1',
  sendNotifyEVChargingSchedule: 'ocpp2.1',
  sendNotifySettlement: 'ocpp2.1',
  sendNotifyPriorityCharging: 'ocpp2.1',
  sendNotifyAllowedEnergyTransfer: 'ocpp2.1',
  sendGet15118EVCertificate: 'ocpp2.1',
  sendGetCertificateChainStatus: 'ocpp2.1',
  sendPublishFirmwareStatusNotification: 'ocpp2.1',
  sendNotifyPeriodicEventStream: 'ocpp2.1',
  sendNotifyDERAlarm: 'ocpp2.1',
  sendNotifyDERStartStop: 'ocpp2.1',
  sendReportDERControl: 'ocpp2.1',
  sendBatterySwap: 'ocpp2.1',
  sendPullDynamicScheduleUpdate: 'ocpp2.1',
  sendVatNumberValidation: 'ocpp2.1',

  // OCPP 1.6 only
  sendStartTransaction: 'ocpp1.6',
  sendStopTransaction: 'ocpp1.6',
  sendDiagnosticsStatusNotification: 'ocpp1.6',
};

const ACTION_ROUTE_PREFIX: Record<'all' | 'ocpp1.6' | 'ocpp2.1', string> = {
  all: '',
  'ocpp1.6': 'v16/',
  'ocpp2.1': 'v21/',
};

// The 2.1 actions whose message OCPP 2.0.1 does not define; the others also run on 2.0.1.
export const OCPP21_ONLY_CSS_ACTIONS: ReadonlySet<string> = new Set([
  'sendNotifySettlement',
  'sendNotifyPriorityCharging',
  'sendNotifyAllowedEnergyTransfer',
  'sendGetCertificateChainStatus',
  'sendNotifyPeriodicEventStream',
  'sendNotifyDERAlarm',
  'sendNotifyDERStartStop',
  'sendReportDERControl',
  'sendBatterySwap',
  'sendPullDynamicScheduleUpdate',
  'sendVatNumberValidation',
]);

/** Whether a simulator action of an OCPP version runs on a station of a protocol. */
export function cssActionFitsProtocol(
  actionName: string,
  version: 'all' | 'ocpp1.6' | 'ocpp2.1',
  protocol: string | null,
): boolean {
  if (version === 'all') return true;
  if (version === 'ocpp1.6') return protocol === 'ocpp1.6';
  return OCPP21_ONLY_CSS_ACTIONS.has(actionName) ? isOcpp21(protocol) : isOcpp2x(protocol);
}

// ---------------------------------------------------------------------------
// Default config variables seeded per protocol
// ---------------------------------------------------------------------------

export { OCPP21_CONFIG_DEFAULTS, OCPP16_CONFIG_DEFAULTS } from '../lib/css-config-defaults.js';

// ---------------------------------------------------------------------------
// Request / response schemas
// ---------------------------------------------------------------------------

const createStationEvse = z.object({
  evseId: z.number().int().min(1).describe('EVSE ID'),
  connectorId: z.number().int().min(1).optional().describe('Connector ID (defaults to 1)'),
  connectorType: z
    .enum(['ac_type2', 'ac_type1', 'dc_ccs2', 'dc_ccs1', 'dc_chademo'])
    .optional()
    .describe('Connector type'),
  maxPowerW: z.number().int().optional().describe('Max power in watts'),
  phases: z.number().int().optional().describe('Number of phases'),
  voltage: z.number().int().optional().describe('Voltage'),
});

const createStationBody = z.object({
  stationId: z
    .string()
    .min(1)
    .regex(STATION_IDENTITY)
    .describe('Station identifier string: 1 to 128 letters, digits and * - _ = : + | @ .'),
  ocppProtocol: z.enum(OCPP_PROTOCOLS).optional().describe('OCPP protocol version'),
  securityProfile: z.number().int().min(0).max(3).optional().describe('Security profile (0-3)'),
  targetUrl: z
    .url()
    .describe(
      'Target OCPP WebSocket URL: ws or wss on the origin of the OCPP server, else 400 VALIDATION_ERROR',
    ),
  password: z.string().optional().describe('Basic auth password'),
  model: z.string().optional().describe('Station model'),
  serialNumber: z.string().optional().describe('Serial number'),
  firmwareVersion: z.string().optional().describe('Firmware version'),
  clientCert: z.string().optional().describe('Client certificate PEM'),
  clientKey: z.string().optional().describe('Client private key PEM'),
  caCert: z.string().optional().describe('CA certificate PEM'),
  sourceType: z.enum(['api', 'chaos', 'cli']).optional().describe('Source type'),
  evses: z.array(createStationEvse).min(1).max(50).describe('EVSE configurations'),
  siteId: z
    .string()
    .optional()
    .describe(
      'Site of the charging station created for a new station id. A site-restricted user must give one of its sites. Ignored when the charging station already exists (it keeps its site).',
    ),
});

/** Why a simulator without a certificate on its row cannot use profile 3; null when its deployment has one. */
async function missingClientCertificate(
  stationId: string,
): Promise<{ status: 409 | 504; body: { error: string; code: string } } | null> {
  const probeId = randomUUID();
  const probe = await waitForCssCommandResult(probeId, async () => {
    await getPubSub().publish(
      'css_commands',
      JSON.stringify({
        commandId: probeId,
        stationId,
        action: SIMULATOR_CLIENT_CERTIFICATE_PROBE,
        params: {},
      }),
    );
  });
  if (probe.timedOut) {
    return {
      status: 504,
      body: { error: 'Simulator did not respond within 30 seconds', code: 'CSS_ACTION_TIMEOUT' },
    };
  }
  if (probe.data?.['available'] === true) return null;
  return {
    status: 409,
    body: {
      error:
        'This simulator uses security profile 3 and has no client certificate, on its station record or in the simulator deployment, so it cannot connect',
      code: 'SIMULATOR_CLIENT_CERTIFICATE_REQUIRED',
    },
  };
}

const updateStationBody = z.object({
  ocppProtocol: z.enum(OCPP_PROTOCOLS).optional(),
  securityProfile: z.number().int().min(0).max(3).optional(),
  ocppInterface: z
    .enum(OCPP201_NETWORK_INTERFACES)
    .optional()
    .describe(
      'Network interface of the new network profile when an online OCPP 2.0.1 station moves to a higher security profile (required there, ignored otherwise)',
    ),
  confirmMayStillSwitch: z
    .boolean()
    .optional()
    .describe('As on PATCH /v1/stations/:id (409 CHARGER_MAY_STILL_SWITCH)'),
  confirmCertificateUnknown: z
    .boolean()
    .optional()
    .describe('As on PATCH /v1/stations/:id (409 STATION_CERTIFICATE_UNKNOWN)'),
  targetUrl: z
    .url()
    .optional()
    .describe(
      'Target OCPP WebSocket URL: ws or wss on the origin of the OCPP server, else 400 VALIDATION_ERROR',
    ),
  password: z.string().optional(),
  model: z.string().optional(),
  serialNumber: z.string().nullable().optional(),
  firmwareVersion: z.string().optional(),
  clientCert: z.string().nullable().optional(),
  clientKey: z.string().nullable().optional(),
  caCert: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
});

const stationIdParams = z.object({
  stationId: z.string().describe('CSS station ID'),
});

const stationItem = z
  .object({
    id: z.string().describe('Internal CSS station ID'),
    stationId: z.string().describe('Station identifier string used as the OCPP identity'),
    targetUrl: z.string().describe('Target OCPP WebSocket URL the simulator connects to'),
    hasPassword: z
      .boolean()
      .describe('Whether the simulator has a Basic Auth password. The password is never returned.'),
    clientCert: z.string().nullable().describe('Client certificate PEM (Security Profile 3)'),
    hasClientKey: z
      .boolean()
      .describe(
        'Whether the simulator has a client private key (Security Profile 3). The key is never returned.',
      ),
    caCert: z.string().nullable().describe('CA certificate PEM (Security Profile 3)'),
    status: z.string().describe('Connection status (connected, disconnected, etc.)'),
    availabilityState: z
      .string()
      .describe('Operative or Inoperative availability state reported by the simulator'),
    bootReason: z.string().nullable().describe('Most recent boot reason'),
    lastHeartbeatAt: z
      .string()
      .nullable()
      .describe('Timestamp of the most recent heartbeat received from the simulator'),
    lastBootAt: z
      .string()
      .nullable()
      .describe('Timestamp of the most recent boot notification from the simulator'),
    sourceType: z.string().describe('Origin of the simulator entry (api, chaos, cli, etc.)'),
    enabled: z.boolean().describe('Whether the simulator is enabled'),
    createdAt: z.string().describe('Timestamp when the simulator station was created'),
    updatedAt: z.string().describe('Timestamp when the simulator station was last updated'),
  })
  .loose();

const actionResponse = z
  .object({
    commandId: z.string().describe('Identifier for the dispatched simulator command'),
    data: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Optional structured data returned by the simulator action'),
  })
  .loose();

// ---------------------------------------------------------------------------
// Action body schemas
// ---------------------------------------------------------------------------

// --- High-level actions (all versions) ---

const plugInBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  ev: z
    .object({
      evccid: z
        .string()
        .min(1)
        .max(255)
        .optional()
        .describe(
          'EVCCID of the EV charging controller (ISO 15118-2: the MAC address). A 2.1 transaction start on the EVSE carries it in idToken.additionalInfo (type EVCCID)',
        ),
      vin: z.string().min(1).max(17).optional().describe('VIN of the EV'),
      autocharge: z
        .enum(['MacAddress', 'EVCCID', 'VIN'])
        .optional()
        .describe(
          'Autocharge: after the plug-in the station authorizes the EV by this id and starts the transaction when accepted (2.1 idToken type; 1.6 idTag). The result is in data.autocharge',
        ),
      idTagPrefix: z
        .string()
        .max(10)
        .optional()
        .describe('OCPP 1.6 idTag prefix (default VID: for a MAC address, none for a VIN)'),
      batteryKwh: z
        .number()
        .min(0.1)
        .max(2000)
        .optional()
        .describe(
          'Usable battery size of the EV in kWh; the state of charge rises by the delivered energy over it (default from the body type, else 60)',
        ),
      socPercent: z
        .number()
        .min(0)
        .max(100)
        .optional()
        .describe('State of charge of the EV at the plug-in, in percent (default a random 15-30)'),
      bodyType: z
        .enum(VEHICLE_BODY_TYPES)
        .optional()
        .describe(
          'Vehicle body type; picks the battery size when batteryKwh is not given (bus 400 kWh, semi truck 500, box truck 200, otherwise 60)',
        ),
      evPhases: z
        .union([z.literal(1), z.literal(3)])
        .optional()
        .describe(
          'Phases the EV charges on at an AC EVSE (default 3); a single-phase EV draws on L1 only and the station reports numberOfPhasesUsed 1',
        ),
      maxAcCurrentA: z
        .number()
        .min(6)
        .max(80)
        .optional()
        .describe(
          "The most current per phase the EV's onboard charger takes at an AC EVSE (6 to 80 A); the EV draws at most this, whatever the station allows. Not given: no car limit",
        ),
      maxDcPowerKw: z
        .number()
        .min(1)
        .max(1000)
        .optional()
        .describe(
          'The most DC power the EV takes (1 to 1000 kW); the EV draws at most this and tapers from it above 80 % state of charge. Not given: no car limit',
        ),
    })
    .optional()
    .describe('The EV plugged in (simulated vehicle ids)'),
});

const authorizeBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  idToken: z.string().describe('ID token value'),
  tokenType: z.string().optional().describe('Token type (default: ISO14443)'),
});

const startChargingBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  idToken: z.string().describe('ID token value'),
  tokenType: z.string().optional().describe('Token type (default: ISO14443)'),
});

const stopChargingBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  reason: z
    .enum([
      'DeAuthorized',
      'EmergencyStop',
      'EnergyLimitReached',
      'EVDisconnected',
      'GroundFault',
      'HardReset',
      'ImmediateReset',
      'Local',
      'LocalOutOfCredit',
      'MasterPass',
      'Other',
      'OvercurrentFault',
      'PowerLoss',
      'PowerQuality',
      'Reboot',
      'Remote',
      'ReqEnergyTransferRejected',
      'SOCLimitReached',
      'SoftReset',
      'StoppedByEV',
      'TimeLimitReached',
      'Timeout',
      'UnlockCommand',
    ])
    .optional()
    .describe(
      'Stop reason of the station OCPP version (1.6 StopTransaction reason, 2.1 ReasonEnumType). A reason of the other version is refused with 400 VALIDATION_ERROR.',
    ),
});

const unplugBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
});

const injectFaultBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  errorCode: z
    .enum([
      'ConnectorLockFailure',
      'EVCommunicationError',
      'GroundFailure',
      'HighTemperature',
      'InternalError',
      'LocalListConflict',
      'NoError',
      'OtherError',
      'OverCurrentFailure',
      'PowerMeterFailure',
      'PowerSwitchFailure',
      'ReaderFailure',
      'ResetFailure',
      'UnderVoltage',
      'OverVoltage',
      'WeakSignal',
    ])
    .describe(
      'Error code (1.6: GroundFailure, OverCurrentFailure, HighTemperature, InternalError, etc.)',
    ),
  mode: z
    .enum(['end', 'suspend'])
    .optional()
    .describe(
      'What happens to a running transaction: end (default) ends it with the fault stop reason (2.1: GroundFault, OvercurrentFault or Other, trigger AbnormalCondition; 1.6: Other), suspend keeps it suspended by the EVSE until clearFault and resumeCharging',
    ),
});

const clearFaultBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
});

const securityEventBody = z.object({
  type: z
    .string()
    .min(1)
    .max(50)
    .describe(
      'Security event type: one of the OCPP security events of the station version (2.0.1 and 2.1 list, or the 1.6 Security Whitepaper list) or a vendor tamper type (TiltDetected, CableCutDetected); any other answers 400 VALIDATION_ERROR',
    ),
  techInfo: z
    .string()
    .max(255)
    .optional()
    .describe('Technical information the station adds to the event (OCPP techInfo)'),
});

const suspendChargingBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  by: z
    .enum(['EV', 'EVSE'])
    .describe(
      'Who stops the energy transfer: EV (SuspendedEV) or EVSE (SuspendedEVSE). The transaction and the cable stay; meter values report power 0 with flat energy.',
    ),
});

const resumeChargingBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
});

const evFullBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
});

const powerCycleBody = z.object({
  powerOffMs: z
    .number()
    .int()
    .min(0)
    .max(600_000)
    .optional()
    .describe('How long the station stays without power, in milliseconds (default 0)'),
  preserveTransactions: z
    .boolean()
    .optional()
    .describe(
      'true (default): the station goes down without stopping its transactions. 2.1 resumes them with TxResumed when TxCtrlr.ResumptionTimeout is above 0 (default 0: they end with PowerLoss); 1.6 stops them with PowerLoss after the reboot. false: the transactions stop with PowerLoss first.',
    ),
});

// --- Plug and Charge (OCPP 2.1) ---

const createPncEvBody = z.object({
  evseId: z.number().int().describe('EVSE ID the EV is plugged into'),
  edition: z
    .union([z.literal(2), z.literal(20)])
    .optional()
    .describe(
      'ISO 15118 edition of the EV: 2 (ISO 15118-2, default) or 20 (ISO 15118-20, OCPP 2.1 stations only)',
    ),
});

const installPncContractBody = z.object({
  evseId: z.number().int().describe('EVSE ID of the EV created with createPncEv'),
});

const updatePncContractBody = z.object({
  evseId: z.number().int().describe('EVSE ID of the ISO 15118-2 EV with an installed contract'),
});

const authorizePncBody = z.object({
  evseId: z.number().int().describe('EVSE ID of the EV with an installed contract'),
});

const startPncChargingBody = z.object({
  evseId: z
    .number()
    .int()
    .describe('EVSE ID of the EV with an installed contract; the cable must be plugged in'),
});

const goOfflineBody = z.object({});

const comeOnlineBody = z.object({});

const reservationReplyBody = z.object({
  reply: z
    .enum(['Rejected', 'Occupied', 'NoReply', 'Accepted'])
    .describe(
      'Answer of the next ReserveNow only: Rejected or Occupied answer that status, NoReply sends no reply (the CSMS times out), Accepted clears the override',
    ),
});

// --- Station-initiated messages (all versions) ---

const sendBootNotificationBody = z.object({
  reason: bootReasonEnum
    .optional()
    .describe('Boot reason (2.1 only: PowerUp, Watchdog, ScheduledReset, etc.)'),
});

const sendHeartbeatBody = z.object({});

const sendStatusNotificationBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  connectorId: z.number().int().describe('Connector ID'),
  status: z
    .enum([
      'Available',
      'Occupied',
      'Reserved',
      'Unavailable',
      'Faulted',
      'Preparing',
      'Charging',
      'SuspendedEVSE',
      'SuspendedEV',
      'Finishing',
    ])
    .describe(
      'Connector status (2.1: Available, Occupied, Reserved, Unavailable, Faulted; 1.6: Available, Preparing, Charging, SuspendedEVSE, SuspendedEV, Finishing, Reserved, Unavailable, Faulted)',
    ),
  errorCode: z
    .enum([
      'ConnectorLockFailure',
      'EVCommunicationError',
      'GroundFailure',
      'HighTemperature',
      'InternalError',
      'LocalListConflict',
      'NoError',
      'OtherError',
      'OverCurrentFailure',
      'PowerMeterFailure',
      'PowerSwitchFailure',
      'ReaderFailure',
      'ResetFailure',
      'UnderVoltage',
      'OverVoltage',
      'WeakSignal',
    ])
    .optional()
    .describe(
      'Error code (1.6 only: NoError, ConnectorLockFailure, GroundFailure, HighTemperature, InternalError, OverCurrentFailure, etc.)',
    ),
});

const sendMeterValuesBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  sampledValues: z
    .array(sampledValueType)
    .optional()
    .describe('Sampled values array (auto-generated if omitted)'),
  transactionId: z.string().optional().describe('Transaction ID (1.6 only)'),
});

// OCPP 1.6 SampledValue: string value and a flat unit, not the 2.1 shape.
const sendMeterValuesBody16 = z.object({
  evseId: z.number().int().describe('Connector ID'),
  sampledValues: z
    .array(sampledValueType16)
    .optional()
    .describe('OCPP 1.6 sampled values (auto-generated if omitted)'),
  transactionId: z.string().optional().describe('Transaction ID'),
});

const sendAuthorizeBody = z.object({
  idToken: z.string().describe('ID token value'),
  tokenType: z.string().optional().describe('Token type (default: ISO14443)'),
});

const sendFirmwareStatusNotificationBody = z.object({
  status: firmwareStatusEnum.describe(
    'Firmware status (Downloading, Downloaded, DownloadFailed, Idle, InstallationFailed, Installing, Installed, etc.)',
  ),
  requestId: z.number().int().optional().describe('Request ID (2.1 only, defaults to 0)'),
});

const sendDataTransferBody = z.object({
  vendorId: z.string().describe('Vendor identifier'),
  messageId: z.string().optional().describe('Message identifier'),
  data: z.string().optional().describe('Data payload'),
});

// --- OCPP 2.1 only actions ---

const sendTransactionEventBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  eventType: z.enum(['Started', 'Updated', 'Ended']).describe('Transaction event type'),
  triggerReason: triggerReasonEnum.describe(
    'Trigger reason (Authorized, CablePluggedIn, ChargingStateChanged, RemoteStart, RemoteStop, StopAuthorized, etc.)',
  ),
  transactionId: z.string().describe('Transaction ID (UUID)'),
  chargingState: chargingStateEnum
    .optional()
    .describe('Charging state (EVConnected, Charging, SuspendedEV, SuspendedEVSE, Idle)'),
  stoppedReason: reasonEnum
    .optional()
    .describe(
      'Stopped reason (Local, Remote, DeAuthorized, EVDisconnected, EmergencyStop, EnergyLimitReached, etc.)',
    ),
  idToken: z.string().optional().describe('ID token value'),
  tokenType: z.string().optional().describe('Token type'),
  seqNo: z.number().int().optional().describe('Sequence number'),
  meterValue: z.array(meterValueType).optional().describe('Meter value array'),
});

const sendLogStatusNotificationBody = z.object({
  status: uploadLogStatusEnum.describe(
    'Log status (Idle, Uploaded, UploadFailure, Uploading, PermissionDenied, etc.)',
  ),
  requestId: z.number().int().optional().describe('Request ID (defaults to 0)'),
});

const sendSecurityEventNotificationBody = z.object({
  type: z
    .string()
    .min(1)
    .max(50)
    .describe(
      'Security event type: one of the OCPP security events of the station version or a vendor tamper type (TiltDetected, CableCutDetected); any other answers 400 VALIDATION_ERROR',
    ),
  timestamp: z.iso.datetime({ offset: true }).describe('ISO 8601 date-time with an offset'),
  techInfo: z
    .string()
    .max(255)
    .optional()
    .describe('Additional information about the security event (at most 255 characters)'),
});

const setSignalStrengthBody = z.object({
  dbm: z
    .number()
    .int()
    .min(-140)
    .max(-40)
    .describe('The new DataLink.SignalStrength in dBm; low signal monitors fire on a crossing'),
});

const sendNotifyEventBody = z.object({
  generatedAt: z.string().describe('ISO 8601 timestamp when the message was generated'),
  seqNo: z.number().int().describe('Sequence number (first message starts at 0)'),
  eventData: z
    .array(eventDataType)
    .min(1)
    .describe(
      'Event data array. Each item: { eventId, timestamp, trigger, actualValue, eventNotificationType, component: { name }, variable: { name } }',
    ),
  tbc: z.boolean().optional().describe('To be continued (default: false)'),
});

const sendNotifyReportBody = z.object({
  requestId: z
    .number()
    .int()
    .describe('Request ID from GetBaseReport or GetReport that triggered this report'),
});

const sendNotifyMonitoringReportBody = z.object({
  requestId: z.number().int().describe('Request ID'),
  seqNo: z.number().int().describe('Sequence number (first message starts at 0)'),
  generatedAt: z.string().describe('ISO 8601 timestamp when the message was generated'),
  monitor: z
    .array(monitoringDataType)
    .optional()
    .describe(
      'Monitor data array. Each item: { component: { name }, variable: { name }, variableMonitoring: [...] }',
    ),
  tbc: z.boolean().optional().describe('To be continued (default: false)'),
});

const sendNotifyChargingLimitBody = z.object({
  chargingLimit: chargingLimitType.describe(
    'Charging limit object (e.g. { chargingLimitSource, isGridCritical })',
  ),
  chargingSchedule: z.array(chargingScheduleType).optional().describe('Charging schedule array'),
});

const sendNotifyEVChargingNeedsBody = z.object({
  evseId: z.number().int().describe('EVSE ID'),
  chargingNeeds: chargingNeedsType.describe(
    'Charging needs object (e.g. { requestedEnergyTransfer, acChargingParameters, dcChargingParameters })',
  ),
});

const sendClearedChargingLimitBody = z.object({
  chargingLimitSource: z.string().describe('Charging limit source (CSO, SO, OEM, EMS, Other)'),
  evseId: z.number().int().optional().describe('EVSE ID'),
});

const sendReservationStatusUpdateBody = z.object({
  reservationId: z.number().int().describe('Reservation ID'),
  reservationUpdateStatus: z
    .enum(['Expired', 'Removed', 'NoTransaction'])
    .describe('Reservation update status'),
});

const sendNotifyDisplayMessagesBody = z.object({
  requestId: z.number().int().describe('Request ID'),
  messageInfo: z
    .array(messageInfoType)
    .optional()
    .describe(
      'Message info array. Each item: { id, priority, state, startDateTime, endDateTime, message: { content, format, language } }',
    ),
  tbc: z.boolean().optional().describe('To be continued (default: false)'),
});

const sendNotifyCustomerInformationBody = z.object({
  requestId: z.number().int().describe('Request ID'),
  data: z.string().describe('Customer information data string'),
  seqNo: z.number().int().describe('Sequence number (first message starts at 0)'),
  generatedAt: z.string().describe('ISO 8601 timestamp when the message was generated'),
  tbc: z.boolean().optional().describe('To be continued (default: false)'),
});

const sendSignCertificateBody = z.object({
  csr: z.string().describe('PEM-encoded Certificate Signing Request (CSR)'),
  certificateType: certificateSigningUseEnum
    .optional()
    .describe(
      'Certificate type (ChargingStationCertificate, V2GCertificate, V2G20Certificate; default: ChargingStationCertificate)',
    ),
});

const sendGetCertificateStatusBody = z.object({
  ocspRequestData: z
    .record(z.string(), z.unknown())
    .describe(
      'OCSP request data object: { hashAlgorithm, issuerNameHash, issuerKeyHash, serialNumber, responderURL }',
    ),
});

const sendGetTransactionStatusBody = z.object({
  transactionId: z.string().optional().describe('Transaction ID'),
});

const sendReportChargingProfilesBody = z.object({
  requestId: z.number().int().describe('Request ID'),
  chargingLimitSource: z.string().describe('Charging limit source (CSO, SO, OEM, EMS, Other)'),
  evseId: z.number().int().describe('EVSE ID'),
  chargingProfile: z.array(chargingProfileType).describe('Charging profile array'),
  tbc: z.boolean().optional().describe('To be continued (default: false)'),
});

const sendNotifyEVChargingScheduleBody = z.object({
  timeBase: z.string().describe('ISO 8601 timestamp for schedule time base'),
  evseId: z.number().int().describe('EVSE ID'),
  chargingSchedule: chargingScheduleType.describe(
    'Charging schedule object (e.g. { id, chargingRateUnit, chargingSchedulePeriod: [...] })',
  ),
});

const sendNotifySettlementBody = z
  .object({
    pspRef: z.string().describe('Payment service provider reference'),
    status: paymentStatusEnum.describe('Payment settlement status'),
    settlementAmount: z.number().describe('Settlement amount'),
    settlementTime: z.string().describe('ISO 8601 settlement timestamp'),
    transactionId: z.string().optional().describe('OCPP transaction ID'),
    statusInfo: z.string().optional().describe('Additional status information'),
    receiptId: z.string().optional().describe('Receipt identifier'),
    receiptUrl: z.string().optional().describe('Receipt URL'),
    vatNumber: z.string().optional().describe('VAT number for company receipt'),
    vatCompany: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('VAT company address: { name, address1, city, country, ... }'),
  })
  .loose();

const sendNotifyPriorityChargingBody = z.object({
  transactionId: z.string().describe('Transaction ID'),
  activated: z.boolean().describe('Whether priority charging is activated'),
});

const sendNotifyAllowedEnergyTransferBody = z.object({
  transactionId: z.string().describe('Transaction ID'),
  allowedEnergyTransfer: z
    .array(energyTransferModeEnum)
    .describe(
      'Allowed energy transfer types (AC_single_phase, AC_two_phase, AC_three_phase, DC, etc.)',
    ),
});

const sendGet15118EVCertificateBody = z.object({
  iso15118SchemaVersion: z
    .string()
    .describe('ISO 15118 schema version (e.g. urn:iso:15118:2:2013:MsgDef)'),
  action: certificateActionEnum.describe('Certificate action (Install, Update)'),
  exiRequest: z.string().describe('Base64-encoded EXI request'),
});

const sendGetCertificateChainStatusBody = z.object({
  certificateStatusRequests: z
    .array(
      z
        .object({
          source: certificateStatusSourceEnum.describe('Certificate status source (OCSP, CRL)'),
          urls: z.array(z.string()).describe('URL(s) of the source'),
          certificateHashData: z
            .object({
              hashAlgorithm: hashAlgorithmEnum.describe('Hash algorithm (SHA256, SHA384, SHA512)'),
              issuerNameHash: z.string().describe('Issuer name hash'),
              issuerKeyHash: z.string().describe('Issuer key hash'),
              serialNumber: z.string().describe('Certificate serial number'),
            })
            .loose()
            .describe('Certificate hash data'),
        })
        .loose(),
    )
    .min(1)
    .max(4)
    .describe('Certificate status request array (1-4 items)'),
});

const sendPublishFirmwareStatusNotificationBody = z.object({
  status: publishFirmwareStatusEnum.describe(
    'Publish firmware status (Idle, DownloadScheduled, Downloading, Downloaded, Published, etc.)',
  ),
  requestId: z.number().int().optional().describe('Request ID (defaults to 0)'),
});

const sendNotifyPeriodicEventStreamBody = z
  .object({
    id: z.number().int().describe('Event stream ID'),
    pending: z.number().int().describe('Number of pending event stream messages'),
    basetime: z.string().describe('ISO 8601 base time for the event stream data'),
    data: z.array(streamDataElementType).describe('Event stream data entries'),
  })
  .loose();

const sendNotifyDERAlarmBody = z
  .object({
    controlType: derControlEnum.describe('DER control type (EnterService, FreqDroop, etc.)'),
    timestamp: z.string().describe('ISO 8601 timestamp'),
    alarmEnded: z.boolean().optional().describe('True when alarm has ended'),
    gridEventFault: gridEventFaultEnum.optional().describe('Grid event fault type'),
    extraInfo: z.string().optional().describe('Extra information'),
  })
  .loose();

const sendNotifyDERStartStopBody = z
  .object({
    controlId: z.string().describe('Control ID (string, max 36 chars)'),
    started: z.boolean().describe('True if DER control started, false if stopped'),
    timestamp: z.string().describe('ISO 8601 timestamp'),
    supersededIds: z.array(z.string()).optional().describe('IDs of superseded controls'),
  })
  .loose();

const sendReportDERControlBody = z
  .object({
    requestId: z.number().int().describe('Request ID'),
    tbc: z.boolean().optional().describe('To be continued (default: false)'),
  })
  .loose();

const sendBatterySwapBody = z.object({
  eventType: z
    .enum(['BatteryIn', 'BatteryOut', 'BatteryOutTimeout'])
    .describe('Battery swap event type'),
  requestId: z.number().int().describe('Request ID to correlate BatteryIn/Out events'),
  idToken: z.object({ idToken: z.string(), type: z.string() }).loose().describe('ID token object'),
  batteryData: z
    .array(
      z
        .object({
          evseId: z.number().int().describe('Slot number'),
          serialNumber: z.string().describe('Battery serial number'),
          soC: z.number().describe('State of charge (0-100)'),
          soH: z.number().describe('State of health (0-100)'),
          productionDate: z.string().optional().describe('Production date'),
          vendorInfo: z.string().optional().describe('Vendor info'),
        })
        .loose(),
    )
    .describe('Battery data array'),
});

const sendPullDynamicScheduleUpdateBody = z.object({
  chargingProfileId: z.number().int().describe('Charging profile ID'),
});

const sendVatNumberValidationBody = z.object({
  vatNumber: z.string().describe('VAT number to validate'),
  evseId: z.number().int().optional().describe('EVSE ID'),
});

// --- OCPP 1.6 only actions ---

const sendStartTransactionBody = z.object({
  connectorId: z.number().int().describe('Connector ID'),
  idTag: z.string().describe('ID tag'),
  meterStart: z.number().int().describe('Starting meter value in Wh'),
  timestamp: z.string().describe('ISO 8601 timestamp'),
  reservationId: z.number().int().optional().describe('Reservation ID'),
});

const sendStopTransactionBody = z.object({
  transactionId: z.string().describe('Transaction ID (integer as string for 1.6)'),
  timestamp: z.string().describe('ISO 8601 timestamp'),
  meterStop: z.number().int().describe('Final meter value in Wh'),
  idTag: z.string().optional().describe('ID tag'),
  reason: z
    .enum([
      'EmergencyStop',
      'EVDisconnected',
      'HardReset',
      'Local',
      'Other',
      'PowerLoss',
      'Reboot',
      'Remote',
      'SoftReset',
      'UnlockCommand',
      'DeAuthorized',
    ])
    .optional()
    .describe(
      'Stop reason (EmergencyStop, EVDisconnected, HardReset, Local, Other, PowerLoss, Reboot, Remote, SoftReset, UnlockCommand, DeAuthorized)',
    ),
  transactionData: z.array(meterValueType16).optional().describe('Transaction meter data'),
});

const sendDiagnosticsStatusNotificationBody = z.object({
  status: z
    .enum(['Idle', 'Uploaded', 'UploadFailed', 'Uploading'])
    .describe('Diagnostics status (Idle, Uploaded, UploadFailed, Uploading)'),
});

// ---------------------------------------------------------------------------
// Action route helper
// ---------------------------------------------------------------------------

function actionRoute(
  app: FastifyInstance,
  actionName: string,
  version: 'all' | 'ocpp1.6' | 'ocpp2.1',
  summary: string,
  bodySchema: z.ZodObject<z.ZodRawShape>,
): void {
  const versionPrefix = ACTION_ROUTE_PREFIX[version];
  const tag =
    version === 'all'
      ? 'CSS Actions'
      : version === 'ocpp1.6'
        ? 'CSS OCPP 1.6 Actions'
        : 'CSS OCPP 2.1 Actions';

  const mergedBody = bodySchema.extend({
    stationId: z.string().min(1).describe('Station identifier string'),
  });

  app.post(
    `/css/actions/${versionPrefix}${actionName}`,
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: [tag],
        summary,
        operationId: `css_${versionPrefix.replace('/', '_')}${actionName}`,
        security: [{ bearerAuth: [] }],
        body: zodSchema(mergedBody),
        response: {
          200: itemResponse(actionResponse),
          400: errorWith('Bad request', [
            ERROR_CODES.CONNECTOR_NOT_AVAILABLE,
            ERROR_CODES.CSS_ACTION_REJECTED,
            ERROR_CODES.OCPP_VERSION_MISMATCH,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('Resource not found', [
            ERROR_CODES.EVSE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith('The request conflicts with the card or the simulator', [
            ERROR_CODES.SIMULATOR_CLIENT_CERTIFICATE_REQUIRED,
            ERROR_CODES.TOKEN_ALREADY_CHARGING,
          ]),
          504: errorWith('Css action timeout', [ERROR_CODES.CSS_ACTION_TIMEOUT]),
        },
      },
    },
    async (request, reply) => {
      const { stationId, ...params } = request.body as { stationId: string } & Record<
        string,
        unknown
      >;
      const { userId } = request.user as JwtPayload;

      if (!(await isCssStationAccessible(stationId, userId))) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const [station] = await db
        .select({
          id: cssStations.id,
          stationId: cssStations.stationId,
          ocppProtocol: chargingStations.ocppProtocol,
          chargingStationId: chargingStations.id,
          enabled: cssStations.enabled,
          securityProfile: chargingStations.securityProfile,
          hasClientCertificate: sql<boolean>`(${cssStations.clientCert} IS NOT NULL AND ${cssStations.clientKey} IS NOT NULL)`,
        })
        .from(cssStations)
        .innerJoin(chargingStations, eq(chargingStations.stationId, cssStations.stationId))
        .where(eq(cssStations.stationId, stationId))
        .limit(1);

      if (station == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      if (!cssActionFitsProtocol(actionName, version, station.ocppProtocol)) {
        return reply.status(400).send({
          error: `Action ${actionName} requires ${version}, station ${station.stationId} is ${station.ocppProtocol ?? 'unknown'}`,
          code: 'OCPP_VERSION_MISMATCH',
        });
      }

      // Come Online on a simulator that is turned off turns it on first. A
      // profile 3 station needs a client certificate on its row or in the
      // simulator deployment (env), which only the simulator can see.
      if (actionName === 'comeOnline' && !station.enabled) {
        if (station.securityProfile === 3 && !station.hasClientCertificate) {
          const lacking = await missingClientCertificate(station.stationId);
          if (lacking != null) return reply.status(lacking.status).send(lacking.body);
        }
        const enabled = await enableCssStationRow(
          request,
          station.id,
          station.stationId,
          'Simulator enabled by Come Online',
        );
        if (enabled == null) {
          return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        }
      }

      // A stop reason must belong to the station's OCPP version: the simulator would
      // otherwise send a StopTransaction or TransactionEvent that fails the schema.
      if (actionName === 'stopCharging') {
        const reason = (params as { reason?: string }).reason;
        const allowed: readonly string[] =
          station.ocppProtocol === 'ocpp1.6' ? stopReasonEnum16.options : reasonEnum.options;
        if (reason != null && !allowed.includes(reason)) {
          return reply.status(400).send({
            error: `Stop reason ${reason} is not valid for ${station.ocppProtocol ?? 'unknown'}`,
            code: 'VALIDATION_ERROR',
          });
        }
      }

      // A simulated security event uses a type of the station's OCPP version
      // (the 1.6 Security Whitepaper names differ from the 2.x names).
      if (actionName === 'securityEvent' || actionName === 'sendSecurityEventNotification') {
        const type = (params as { type?: string }).type ?? '';
        if (!securityEventTypesFor(station.ocppProtocol).includes(type)) {
          return reply.status(400).send({
            error: `Security event ${type} is not an event of ${station.ocppProtocol ?? 'unknown'}`,
            code: 'VALIDATION_ERROR',
          });
        }
      }

      // A card at its Sessions at Once Limit is refused before anything is sent,
      // as the station would get ConcurrentTx for it.
      if (actionName === 'startCharging' || actionName === 'authorize') {
        const { idToken, tokenType } = params as { idToken?: string; tokenType?: string };
        if (typeof idToken === 'string' && idToken !== '') {
          const type = isOcpp2x(station.ocppProtocol) ? (tokenType ?? 'ISO14443') : null;
          const { userId: callerId } = request.user as JwtPayload;
          if (await tokenAtSessionLimit(idToken, type, await getUserSiteIds(callerId))) {
            return reply.status(409).send({
              error: 'This RFID card already has an active charging session',
              code: 'TOKEN_ALREADY_CHARGING',
            });
          }
        }
      }

      // Pre-check connector status for startCharging so the dashboard Simulate
      // tab returns a fast, explicit 400 when the cable isn't plugged in. The
      // simulator no longer hard-rejects this case; without the API guard the
      // simulator would emit a Charging StatusNotification with no cable
      // connected, which is non-conforming on the wire.
      //
      // This path (POST /v1/css/actions/startCharging) drives sim.startCharging
      // directly, which calls beginTransaction immediately and has no
      // accept-and-wait flow. Only states that mean "cable physically
      // connected" are valid here. The portal flow goes through OCPP
      // RequestStartTransaction instead, which DOES accept-and-wait via
      // EVConnectionTimeOut and so legitimately allows status=available.
      // Mirror StationSimulate.tsx getValidActions() so the dashboard UI
      // gating and the API enforcement agree.
      if (actionName === 'startCharging') {
        const evseId = (params as { evseId?: number }).evseId;
        if (typeof evseId === 'number') {
          const [evse] = await db
            .select({ id: evses.id })
            .from(evses)
            .where(and(eq(evses.stationId, station.chargingStationId), eq(evses.evseId, evseId)))
            .limit(1);
          if (evse == null) {
            return reply.status(404).send({ error: 'EVSE not found', code: 'EVSE_NOT_FOUND' });
          }
          // The request names an EVSE, not a connector, and an EVSE can have
          // several connectors (the simulator plugs one of them). Read every
          // connector of the EVSE: the start is valid when any one of them has
          // a cable connected. Reading a single unordered row refused a start
          // on a two-connector EVSE whose plugged connector was not the row read.
          const evseConnectors = await db
            .select({ status: connectors.status })
            .from(connectors)
            .where(eq(connectors.evseId, evse.id));
          if (
            evseConnectors.length > 0 &&
            !evseConnectors.some((c) => isStatusIn(CABLE_ONLY_STATUSES, c.status))
          ) {
            return reply.status(400).send({
              error: 'Connector is not available for charging',
              code: 'CONNECTOR_NOT_AVAILABLE',
            });
          }
        }
      }

      const commandId = randomUUID();
      const pubsub = getPubSub();

      // Subscribe BEFORE publishing so we don't miss a fast result. The
      // SimulatorManager publishes {commandId, success, error?} on
      // css_command_results once dispatchAction completes (success or throw).
      const result = await waitForCssCommandResult(commandId, async () => {
        await pubsub.publish(
          'css_commands',
          JSON.stringify({
            commandId,
            stationId: station.stationId,
            action: actionName,
            params,
          }),
        );
      });

      if (result.timedOut) {
        return reply.status(504).send({
          error: 'Simulator did not respond within 30 seconds',
          code: 'CSS_ACTION_TIMEOUT',
        });
      }
      if (!result.success) {
        return reply.status(400).send({
          error: result.error ?? 'Simulator rejected the action',
          code: 'CSS_ACTION_REJECTED',
        });
      }
      await auditSimulatedStationEvent(request, station.chargingStationId, actionName, params);
      return reply.status(200).send({
        commandId,
        ...(result.data != null ? { data: result.data } : {}),
      });
    },
  );
}

/**
 * A simulated security event or fault leaves the same rows as a real one (a
 * security event can disable the station, a fault shows on the station), so
 * the request that made it is audited on the station in the caller's name.
 */
async function auditSimulatedStationEvent(
  request: FastifyRequest,
  chargingStationId: string,
  actionName: string,
  params: Record<string, unknown>,
): Promise<void> {
  if (actionName === 'securityEvent' || actionName === 'sendSecurityEventNotification') {
    const type = typeof params['type'] === 'string' ? params['type'] : '';
    const severity = getSecuritySeverity(type);
    await auditStationChange(request, chargingStationId, 'updated', {
      after: { simulatedSecurityEvent: { type, severity } },
      notes: `Simulated security event ${type} (${severity})`,
    });
    return;
  }
  if (actionName === 'injectFault') {
    const errorCode = typeof params['errorCode'] === 'string' ? params['errorCode'] : '';
    const evseId = typeof params['evseId'] === 'number' ? params['evseId'] : null;
    await auditStationChange(request, chargingStationId, 'updated', {
      after: { simulatedFault: { errorCode, evseId } },
      notes: `Simulated fault ${errorCode}${evseId != null ? ` on EVSE ${String(evseId)}` : ''}`,
    });
  }
}

interface CssCommandResultMessage {
  commandId: string;
  success: boolean;
  error?: string;
  data?: Record<string, unknown>;
}

interface CssCommandResult {
  timedOut: boolean;
  success: boolean;
  error?: string;
  data?: Record<string, unknown>;
}

// As long as the simulator waits for the CSMS to answer one of its messages
// (`OcppClient.CALL_TIMEOUT_MS`): a start is an Authorize and a TransactionEvent.
const CSS_RESULT_TIMEOUT_MS = 30_000;
const CSS_RESULTS_CHANNEL = 'css_command_results';

async function waitForCssCommandResult(
  commandId: string,
  publish: () => Promise<void>,
): Promise<CssCommandResult> {
  const pubsub = getPubSub();

  // Set up the awaited promise with explicit resolver, then subscribe and
  // publish synchronously in this scope so the .then microtask chain stays
  // simple and testable.
  let resolveResult!: (r: CssCommandResult) => void;
  const resultPromise = new Promise<CssCommandResult>((resolve) => {
    resolveResult = resolve;
  });

  const timeout = setTimeout(() => {
    resolveResult({ timedOut: true, success: false });
  }, CSS_RESULT_TIMEOUT_MS);

  let subscription: import('@evtivity/lib').Subscription | null = null;
  try {
    subscription = await pubsub.subscribe(CSS_RESULTS_CHANNEL, (raw: string) => {
      const parsed = tryParseJson(raw) as CssCommandResultMessage | null | undefined;
      if (parsed == null) return;
      if (parsed.commandId !== commandId) return;
      clearTimeout(timeout);
      resolveResult({
        timedOut: false,
        success: parsed.success,
        ...(parsed.error != null ? { error: parsed.error } : {}),
        ...(parsed.data != null ? { data: parsed.data } : {}),
      });
    });

    await publish();
    const result = await resultPromise;
    return result;
  } catch (err: unknown) {
    clearTimeout(timeout);
    const message = err instanceof Error ? err.message : String(err);
    return { timedOut: false, success: false, error: message };
  } finally {
    if (subscription != null) {
      void subscription.unsubscribe().catch(() => {});
    }
  }
}

// The simulator's Basic Auth password and client private key stay in
// css_stations for the simulator process, which reads them from the database.
// No API response carries them.
function publicCssStation<T extends { password: string | null; clientKey: string | null }>(
  row: T,
): Omit<T, 'password' | 'clientKey'> & { hasPassword: boolean; hasClientKey: boolean } {
  const { password, clientKey, ...rest } = row;
  return { ...rest, hasPassword: password != null, hasClientKey: clientKey != null };
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

export function cssRoutes(app: FastifyInstance): void {
  // (GET /css/actions removed -- Simulate tab knows which actions to show)

  // POST /css/stations - Create station
  app.post(
    '/css/stations',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['CSS Management'],
        summary: 'Create a CSS station',
        operationId: 'createCssStation',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createStationBody),
        response: {
          201: itemResponse(stationItem),
          400: errorWith('Invalid password or certificate', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.CERTIFICATE_ONLY,
          ]),
          404: errorWith('Station or site not found', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.SITE_NOT_FOUND,
          ]),
          409: errorWith(
            'Duplicate station id, security profile 3 without a certificate, a certificate is being installed, or another change of the station runs',
            [
              ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
              ERROR_CODES.DUPLICATE_STATION_ID,
              ERROR_CODES.SIMULATOR_CLIENT_CERTIFICATE_REQUIRED,
              ERROR_CODES.STATION_CHANGE_IN_PROGRESS,
            ],
          ),
          502: errorWith('The station did not accept the password', [
            ERROR_CODES.STATION_SECURITY_CHANGE_REJECTED,
            ERROR_CODES.OCPP_COMMAND_FAILED,
          ]),
          504: errorWith('The station or the simulator did not respond', [
            ERROR_CODES.CSS_ACTION_TIMEOUT,
            ERROR_CODES.STATION_CHANGE_UNCONFIRMED,
            ERROR_CODES.STATION_TIMEOUT,
          ]),
          500: errorWith('Internal server error', [ERROR_CODES.INTERNAL_ERROR]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof createStationBody>;
      // The station reads return both texts, the key has its own field.
      keepCertificatesOnly(body, 'clientCert', 'caCert');
      const { userId } = request.user as JwtPayload;
      // The simulator connects only to the OCPP server.
      if (await refuseSimulatorTarget(reply, body.targetUrl)) return;

      // An existing charging_stations row must be in the caller's sites: a
      // site-restricted user cannot take over an unsited or foreign real
      // station. A new station id creates a charging station in body.siteId,
      // which must exist and be one of the caller's sites; without a site the
      // new station is unsited, which only an all-site user may create.
      const callerSiteIds = await getUserSiteIds(userId);
      if (callerSiteIds != null || body.siteId != null) {
        const [pairedStation] = await db
          .select({ siteId: chargingStations.siteId })
          .from(chargingStations)
          .where(eq(chargingStations.stationId, body.stationId))
          .limit(1);
        if (pairedStation != null) {
          if (!siteInScope(callerSiteIds, pairedStation.siteId)) {
            return reply
              .status(404)
              .send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
          }
        } else if (body.siteId != null) {
          const [targetSite] = await db
            .select({ id: sites.id })
            .from(sites)
            .where(eq(sites.id, body.siteId))
            .limit(1);
          if (targetSite == null || !siteInScope(callerSiteIds, targetSite.id)) {
            return reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
          }
        } else {
          return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        }
      }

      // Check for duplicate stationId (read-only, safe outside the transaction).
      const [existing] = await db
        .select({ id: cssStations.id })
        .from(cssStations)
        .where(eq(cssStations.stationId, body.stationId))
        .limit(1);

      if (existing != null) {
        return reply.status(409).send({
          error: 'Station ID already exists',
          code: 'DUPLICATE_STATION_ID',
        });
      }

      const [existingCs] = await db
        .select({
          id: chargingStations.id,
          isSimulator: chargingStations.isSimulator,
          securityProfile: chargingStations.securityProfile,
        })
        .from(chargingStations)
        .where(eq(chargingStations.stationId, body.stationId))
        .limit(1);

      // The simulator and the CSMS must agree on the Basic Auth password, or
      // the simulator cannot connect. A new charging_stations row gets the
      // given or a generated password hashed on insert. An existing row gets
      // it through the station security service (the only writer of the
      // hash), before any write here, so a refused change creates nothing.
      let simulatorPassword: string | null;
      let newStationPasswordHash: string | null = null;
      if (existingCs == null) {
        if (body.securityProfile === 3 && (body.clientCert == null || body.clientKey == null)) {
          const lacking = await missingClientCertificate(body.stationId);
          if (lacking != null) return reply.status(lacking.status).send(lacking.body);
        }
        const initial = await initialStationPassword({
          ocppProtocol: body.ocppProtocol ?? 'ocpp1.6',
          securityProfile: body.securityProfile ?? 1,
          password: body.password,
        });
        simulatorPassword = initial.password;
        newStationPasswordHash = initial.passwordHash;
      } else {
        const usesPassword = existingCs.securityProfile === 1 || existingCs.securityProfile === 2;
        simulatorPassword = body.password ?? (usesPassword ? generateStationPassword() : null);
        if (simulatorPassword != null) {
          await changeStationPassword(existingCs.id, simulatorPassword, {
            actor: getAuditActor(request),
            log: request.log,
          });
        }
      }

      // Wrap all writes (chargingStations, cssStations, cssEvses, cssConfigVariables) in a
      // transaction so a partial failure cannot leave a chargingStations row with isSimulator=true
      // and an incomplete cssStations setup.
      const result = await db.transaction(async (tx) => {
        // Ensure a charging_stations row exists, marked as simulator.
        let chargingStationId = existingCs?.id ?? null;
        if (existingCs == null) {
          const [created] = await tx
            .insert(chargingStations)
            .values({
              stationId: body.stationId,
              siteId: body.siteId ?? null,
              model: body.model ?? 'CSS-1000',
              serialNumber: body.serialNumber ?? defaultSerialNumber(body.stationId),
              firmwareVersion: body.firmwareVersion ?? '1.0.0',
              securityProfile: body.securityProfile ?? 1,
              ocppProtocol: body.ocppProtocol ?? 'ocpp1.6',
              basicAuthPasswordHash: newStationPasswordHash,
              isSimulator: true,
              onboardingStatus: 'accepted',
            })
            .returning({ id: chargingStations.id });
          chargingStationId = created?.id ?? null;
        } else if (!existingCs.isSimulator) {
          await tx
            .update(chargingStations)
            .set({ isSimulator: true, simulatorConflictAt: null, updatedAt: new Date() })
            .where(eq(chargingStations.id, existingCs.id));
        }

        // Insert station
        const [station] = await tx
          .insert(cssStations)
          .values({
            stationId: body.stationId,
            targetUrl: body.targetUrl,
            password: simulatorPassword,
            clientCert: body.clientCert ?? null,
            clientKey: body.clientKey ?? null,
            caCert: body.caCert ?? null,
            sourceType: body.sourceType ?? 'api',
          })
          .returning();

        if (station == null) {
          throw new Error('Failed to create station');
        }

        // Insert EVSEs
        for (const evse of body.evses) {
          await tx.insert(cssEvses).values({
            cssStationId: station.id,
            evseId: evse.evseId,
            connectorId: evse.connectorId ?? 1,
            connectorType: evse.connectorType ?? 'ac_type2',
            maxPowerW: evse.maxPowerW ?? 22000,
            phases: evse.phases ?? 3,
            voltage: evse.voltage ?? 230,
          });
        }

        // Seed default config variables
        const protocol = body.ocppProtocol ?? 'ocpp1.6';
        const defaults = protocol === 'ocpp1.6' ? OCPP16_CONFIG_DEFAULTS : OCPP21_CONFIG_DEFAULTS;

        for (const [key, value] of Object.entries(defaults)) {
          await tx.insert(cssConfigVariables).values({
            cssStationId: station.id,
            key,
            value,
          });
        }

        // Re-fetch station with EVSEs inside the same transaction so the response reflects
        // the just-inserted rows.
        const evses = await tx.select().from(cssEvses).where(eq(cssEvses.cssStationId, station.id));

        return { station, evses, chargingStationId };
      });

      if (result.chargingStationId != null) {
        await auditStationChange(
          request,
          result.chargingStationId,
          existingCs == null ? 'created' : 'updated',
          {
            before: existingCs == null ? null : { isSimulator: existingCs.isSimulator },
            after: { isSimulator: true },
            facts: {
              stationId: body.stationId,
              simulator: {
                targetUrl: body.targetUrl,
                sourceType: body.sourceType ?? 'api',
                evseCount: result.evses.length,
              },
              ...(existingCs == null
                ? {
                    siteId: body.siteId ?? null,
                    model: body.model ?? 'CSS-1000',
                    ocppProtocol: body.ocppProtocol ?? 'ocpp1.6',
                    securityProfile: body.securityProfile ?? 1,
                  }
                : {}),
            },
            notes:
              existingCs == null ? 'Simulator station created' : 'Simulator paired to the station',
          },
        );
      }

      return reply.status(201).send({ ...publicCssStation(result.station), evses: result.evses });
    },
  );

  // GET /css/stations - List stations
  app.get(
    '/css/stations',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['CSS Management'],
        summary: 'List CSS stations',
        operationId: 'listCssStations',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(paginationQuery),
        response: {
          200: paginatedResponse(stationItem),
        },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof paginationQuery>;
      const { userId } = request.user as JwtPayload;
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) {
        return { data: [], total: 0 };
      }

      // Filter css_stations by the paired charging_stations.siteId. LEFT JOIN
      // because some css_stations rows have no charging_stations pair (legacy
      // seeded fixtures). Rows without a pair or with siteId=null are visible
      // to all-site users only, per site-access-control.md.
      // The simulators of conformance test stations are never listed.
      const accessCondition = and(
        or(isNull(chargingStations.id), isOperatorStation()),
        siteIds == null ? undefined : inArray(chargingStations.siteId, siteIds),
      );

      const [data, totalResult] = await Promise.all([
        db
          .select({
            id: cssStations.id,
            stationId: cssStations.stationId,
            targetUrl: cssStations.targetUrl,
            hasPassword: sql<boolean>`${cssStations.password} IS NOT NULL`,
            clientCert: cssStations.clientCert,
            hasClientKey: sql<boolean>`${cssStations.clientKey} IS NOT NULL`,
            caCert: cssStations.caCert,
            status: cssStations.status,
            availabilityState: cssStations.availabilityState,
            bootReason: cssStations.bootReason,
            lastHeartbeatAt: cssStations.lastHeartbeatAt,
            lastBootAt: cssStations.lastBootAt,
            sourceType: cssStations.sourceType,
            enabled: cssStations.enabled,
            createdAt: cssStations.createdAt,
            updatedAt: cssStations.updatedAt,
          })
          .from(cssStations)
          .leftJoin(chargingStations, eq(chargingStations.stationId, cssStations.stationId))
          .where(accessCondition)
          .orderBy(desc(cssStations.createdAt), desc(cssStations.id))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: count() })
          .from(cssStations)
          .leftJoin(chargingStations, eq(chargingStations.stationId, cssStations.stationId))
          .where(accessCondition),
      ]);

      return { data, total: totalResult[0]?.count ?? 0 };
    },
  );

  // GET /css/stations/:stationId - Get single station
  app.get(
    '/css/stations/:stationId',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['CSS Management'],
        summary: 'Get a CSS station by station ID',
        operationId: 'getCssStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        response: {
          200: itemResponse(stationItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const { userId } = request.user as JwtPayload;

      if (!(await isCssStationAccessible(stationId, userId))) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const [station] = await db
        .select()
        .from(cssStations)
        .where(eq(cssStations.stationId, stationId));

      if (station == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const [evses, [txCount]] = await Promise.all([
        db.select().from(cssEvses).where(eq(cssEvses.cssStationId, station.id)),
        db
          .select({ count: count() })
          .from(cssTransactions)
          .where(
            sql`${cssTransactions.cssStationId} = ${station.id} AND ${cssTransactions.status} = 'active'`,
          ),
      ]);

      return { ...publicCssStation(station), evses, activeTransactionCount: txCount?.count ?? 0 };
    },
  );

  // PATCH /css/stations/:stationId - Update station
  app.patch(
    '/css/stations/:stationId',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['CSS Management'],
        summary: 'Update a CSS station',
        operationId: 'updateCssStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        body: zodSchema(updateStationBody),
        response: {
          200: itemResponse(stationItem),
          403: errorWith('A security profile change needs settings.stationConfig:write', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          400: errorWith('Invalid security change', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.CERTIFICATE_ONLY,
            ERROR_CODES.PASSWORD_REQUIRED,
            ERROR_CODES.SECURITY_PROFILE_DOWNGRADE,
            ERROR_CODES.STATION_TLS_URL_NOT_CONFIGURED,
            ERROR_CODES.STATION_ENDPOINT_URL_UNKNOWN,
          ]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith(
            'The paired station reported its model or serial number at its boot, or a certificate is being installed on it',
            [
              ERROR_CODES.STATION_REPORTED_FIELD_LOCKED,
              ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
              ERROR_CODES.CHARGER_MAY_STILL_SWITCH,
              ERROR_CODES.STATION_CERTIFICATE_MISSING,
              ERROR_CODES.STATION_CERTIFICATE_UNKNOWN,
              ERROR_CODES.STATION_CHANGE_IN_PROGRESS,
            ],
          ),
          502: errorWith('The station did not accept the change', [
            ERROR_CODES.STATION_SECURITY_CHANGE_REJECTED,
            ERROR_CODES.OCPP_COMMAND_FAILED,
          ]),
          504: stationChangeTimeoutResponse,
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const body = request.body as z.infer<typeof updateStationBody>;
      keepCertificatesOnly(body, 'clientCert', 'caCert');
      const { userId } = request.user as JwtPayload;
      // A security profile change is station configuration.
      if (await refuseSecurityProfileChange(request, reply, body.securityProfile)) return;
      // The simulator connects only to the OCPP server.
      if (await refuseSimulatorTarget(reply, body.targetUrl)) return;

      if (!(await isCssStationAccessible(stationId, userId))) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const [existing] = await db
        .select({
          id: cssStations.id,
          targetUrl: cssStations.targetUrl,
          enabled: cssStations.enabled,
        })
        .from(cssStations)
        .where(eq(cssStations.stationId, stationId));

      if (existing == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const [pairedCs] = await db
        .select({
          id: chargingStations.id,
          ocppProtocol: chargingStations.ocppProtocol,
          model: chargingStations.model,
          serialNumber: chargingStations.serialNumber,
          modelReportedAt: chargingStations.modelReportedAt,
          serialNumberReportedAt: chargingStations.serialNumberReportedAt,
          firmwareVersion: chargingStations.firmwareVersion,
        })
        .from(chargingStations)
        .where(eq(chargingStations.stationId, stationId));

      // The model and serial number the paired station reported at its boot
      // are its own, here as on the station PATCH: a change answers 409 before
      // anything is written, and the write checks again on the locked row.
      const sendReportedFieldLocked = (field: ReportedStationField) =>
        reply.status(409).send({
          error: `The station reports its ${field === 'model' ? 'model' : 'serial number'} when it boots, so it cannot be changed here`,
          code: 'STATION_REPORTED_FIELD_LOCKED',
          field,
        });
      const writesReportedField = body.model !== undefined || body.serialNumber !== undefined;
      if (pairedCs != null && writesReportedField) {
        const lockedField = reportedFieldChange(pairedCs, body);
        if (lockedField != null) return sendReportedFieldLocked(lockedField);
      }

      // Password and security profile changes go through the station security
      // service (the only writer of the hash and profile), which also keeps an
      // offline simulator's css_stations password in step.
      if (pairedCs != null && (body.securityProfile != null || body.password != null)) {
        const securityCtx = { actor: getAuditActor(request), log: request.log };
        if (body.securityProfile != null) {
          await changeSecurityProfile(
            pairedCs.id,
            body.securityProfile,
            body.password,
            securityCtx,
            {
              ocppInterface: body.ocppInterface,
              confirmMayStillSwitch: body.confirmMayStillSwitch,
              confirmCertificateUnknown: body.confirmCertificateUnknown,
            },
          );
        } else if (body.password != null) {
          await changeStationPassword(pairedCs.id, body.password, securityCtx);
        }
      }

      // Route deduplicated fields to charging_stations where they now live.
      const csUpdates: Record<string, unknown> = {};
      if (body.ocppProtocol !== undefined) csUpdates['ocppProtocol'] = body.ocppProtocol;
      if (body.model !== undefined) csUpdates['model'] = body.model;
      if (body.serialNumber !== undefined) csUpdates['serialNumber'] = body.serialNumber;
      if (body.firmwareVersion !== undefined) csUpdates['firmwareVersion'] = body.firmwareVersion;

      const updates: Record<string, unknown> = { updatedAt: new Date() };
      if (body.targetUrl !== undefined) updates['targetUrl'] = body.targetUrl;
      // A simulator without a charging_stations row has no CSMS credentials to
      // keep in step, so its password is stored on the simulator row only.
      if (pairedCs == null && body.password !== undefined) updates['password'] = body.password;
      if (body.clientCert !== undefined) updates['clientCert'] = body.clientCert;
      if (body.clientKey !== undefined) updates['clientKey'] = body.clientKey;
      if (body.caCert !== undefined) updates['caCert'] = body.caCert;
      if (body.enabled !== undefined) updates['enabled'] = body.enabled;

      // When both tables get a write, run them atomically so a chargingStations success
      // followed by a cssStations failure cannot leave the two rows inconsistent.
      let updated;
      try {
        updated = await db.transaction(async (tx) => {
          if (writesReportedField) {
            const [locked] = await tx
              .select({
                model: chargingStations.model,
                serialNumber: chargingStations.serialNumber,
                modelReportedAt: chargingStations.modelReportedAt,
                serialNumberReportedAt: chargingStations.serialNumberReportedAt,
              })
              .from(chargingStations)
              .where(eq(chargingStations.stationId, stationId))
              .for('update');
            const lockedField = locked == null ? null : reportedFieldChange(locked, body);
            if (lockedField != null) throw new ReportedFieldLockedError(lockedField);
          }
          if (Object.keys(csUpdates).length > 0) {
            csUpdates['updatedAt'] = new Date();
            await tx
              .update(chargingStations)
              .set(csUpdates)
              .where(eq(chargingStations.stationId, stationId));
          }

          const [row] = await tx
            .update(cssStations)
            .set(updates)
            .where(eq(cssStations.id, existing.id))
            .returning();

          return row;
        });
      } catch (err) {
        if (err instanceof ReportedFieldLockedError) return sendReportedFieldLocked(err.field);
        throw err;
      }

      if (updated == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      // Changed fields only. The password and security profile are audited by
      // the station security service; certificates and keys are recorded as
      // changed, never by value.
      if (pairedCs != null) {
        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        const record = (key: string, prev: unknown, next: unknown): void => {
          if (next !== undefined && prev !== next) {
            before[key] = prev;
            after[key] = next;
          }
        };
        record('ocppProtocol', pairedCs.ocppProtocol, body.ocppProtocol);
        record('model', pairedCs.model, body.model);
        record('serialNumber', pairedCs.serialNumber, body.serialNumber);
        record('firmwareVersion', pairedCs.firmwareVersion, body.firmwareVersion);
        record('simulatorTargetUrl', existing.targetUrl, body.targetUrl);
        record('simulatorEnabled', existing.enabled, body.enabled);
        for (const key of ['clientCert', 'clientKey', 'caCert'] as const) {
          if (body[key] !== undefined) after[`${key}Changed`] = true;
        }
        if (Object.keys(after).length > 0) {
          await auditStationChange(request, pairedCs.id, 'updated', {
            before,
            after,
            notes: 'Simulator station updated',
          });
        }
      }
      return publicCssStation(updated);
    },
  );

  // DELETE /css/stations/:stationId - Delete station
  app.delete(
    '/css/stations/:stationId',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['CSS Management'],
        summary: 'Delete a CSS station',
        operationId: 'deleteCssStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        response: {
          204: { type: 'null' as const },
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const { userId } = request.user as JwtPayload;

      if (!(await isCssStationAccessible(stationId, userId))) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const [existing] = await db
        .select({ id: cssStations.id })
        .from(cssStations)
        .where(eq(cssStations.stationId, stationId));

      if (existing == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      await db.delete(cssStations).where(eq(cssStations.id, existing.id));
      await auditCssStation(request, stationId, null, 'Simulator removed from the station');

      return reply.status(204).send();
    },
  );

  // POST /css/stations/:stationId/enable - Enable station
  app.post(
    '/css/stations/:stationId/enable',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['CSS Management'],
        summary: 'Enable a CSS station',
        operationId: 'enableCssStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        response: {
          200: itemResponse(stationItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const { userId } = request.user as JwtPayload;

      if (!(await isCssStationAccessible(stationId, userId))) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const [existing] = await db
        .select({ id: cssStations.id })
        .from(cssStations)
        .where(eq(cssStations.stationId, stationId));

      if (existing == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const updated = await enableCssStationRow(
        request,
        existing.id,
        stationId,
        'Simulator enabled',
      );
      if (updated == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }
      return publicCssStation(updated);
    },
  );

  // POST /css/stations/:stationId/disable - Disable station
  app.post(
    '/css/stations/:stationId/disable',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['CSS Management'],
        summary: 'Disable a CSS station',
        operationId: 'disableCssStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        response: {
          200: itemResponse(stationItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const { userId } = request.user as JwtPayload;

      if (!(await isCssStationAccessible(stationId, userId))) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const [existing] = await db
        .select({ id: cssStations.id })
        .from(cssStations)
        .where(eq(cssStations.stationId, stationId));

      if (existing == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const [updated] = await db
        .update(cssStations)
        .set({ enabled: false, updatedAt: new Date() })
        .where(eq(cssStations.id, existing.id))
        .returning();

      if (updated == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }
      await auditCssStation(request, stationId, false, 'Simulator disabled');
      return publicCssStation(updated);
    },
  );

  // -------------------------------------------------------------------------
  // Action routes (49 individual endpoints)
  // -------------------------------------------------------------------------

  // --- High-level actions (all versions) ---
  actionRoute(app, 'plugIn', 'all', 'Plug in charging cable', plugInBody);
  actionRoute(app, 'authorize', 'all', 'Authorize with token', authorizeBody);
  actionRoute(app, 'startCharging', 'all', 'Start a charging session', startChargingBody);
  actionRoute(app, 'stopCharging', 'all', 'Stop a charging session', stopChargingBody);
  actionRoute(app, 'unplug', 'all', 'Unplug charging cable', unplugBody);
  actionRoute(app, 'injectFault', 'all', 'Inject a fault on an EVSE', injectFaultBody);
  actionRoute(app, 'clearFault', 'all', 'Clear a fault on an EVSE', clearFaultBody);
  actionRoute(
    app,
    'securityEvent',
    'all',
    'Send a security event (SecurityEventNotification) from the station',
    securityEventBody,
  );
  actionRoute(
    app,
    'suspendCharging',
    'all',
    'Suspend the energy transfer (EV or EVSE)',
    suspendChargingBody,
  );
  actionRoute(app, 'resumeCharging', 'all', 'Resume the energy transfer', resumeChargingBody);
  actionRoute(app, 'evFull', 'all', 'EV battery full: suspend, then end', evFullBody);
  actionRoute(app, 'powerCycle', 'all', 'Power cycle the station', powerCycleBody);
  actionRoute(
    app,
    'goOffline',
    'all',
    'Disconnect station from OCPP server, keeping its transactions and queueing their messages',
    goOfflineBody,
  );
  // The journey runner reads "replays queued" in this summary as the comeOnlineResume capability.
  actionRoute(
    app,
    'comeOnline',
    'all',
    'Reconnect station to OCPP server without a reboot: reports connector statuses and replays queued transaction messages. A simulator that is turned off is turned on and started',
    comeOnlineBody,
  );
  actionRoute(
    app,
    'reservationReply',
    'all',
    'Force the answer of the next ReserveNow (test control)',
    reservationReplyBody,
  );

  // --- Station-initiated messages (version-specific endpoints) ---
  for (const ver of ['ocpp1.6', 'ocpp2.1'] as const) {
    actionRoute(
      app,
      'sendBootNotification',
      ver,
      'Send BootNotification',
      sendBootNotificationBody,
    );
    actionRoute(app, 'sendHeartbeat', ver, 'Send Heartbeat', sendHeartbeatBody);
    actionRoute(
      app,
      'sendStatusNotification',
      ver,
      'Send StatusNotification',
      sendStatusNotificationBody,
    );
    actionRoute(
      app,
      'sendMeterValues',
      ver,
      'Send MeterValues',
      ver === 'ocpp1.6' ? sendMeterValuesBody16 : sendMeterValuesBody,
    );
    actionRoute(app, 'sendAuthorize', ver, 'Send Authorize request', sendAuthorizeBody);
    actionRoute(
      app,
      'sendFirmwareStatusNotification',
      ver,
      'Send FirmwareStatusNotification',
      sendFirmwareStatusNotificationBody,
    );
    actionRoute(app, 'sendDataTransfer', ver, 'Send DataTransfer', sendDataTransferBody);
  }

  // --- OCPP 2.1 only actions ---
  actionRoute(
    app,
    'sendTransactionEvent',
    'ocpp2.1',
    'Send TransactionEvent',
    sendTransactionEventBody,
  );
  actionRoute(
    app,
    'sendLogStatusNotification',
    'ocpp2.1',
    'Send LogStatusNotification',
    sendLogStatusNotificationBody,
  );
  actionRoute(
    app,
    'sendSecurityEventNotification',
    'ocpp2.1',
    'Send SecurityEventNotification',
    sendSecurityEventNotificationBody,
  );
  // --- Plug and Charge EV actions (both versions) ---
  for (const ver of ['ocpp1.6', 'ocpp2.1'] as const) {
    actionRoute(
      app,
      'createPncEv',
      ver,
      'Plug and Charge: create an EV with an OEM provisioning certificate (returns pcid and oemRootCertificate)',
      createPncEvBody,
    );
    actionRoute(
      app,
      'installPncContract',
      ver,
      'Plug and Charge: the EV installs a contract through Get15118EVCertificate (returns emaid)',
      installPncContractBody,
    );
    actionRoute(
      app,
      'updatePncContract',
      ver,
      'Plug and Charge: the EV updates its contract through Get15118EVCertificate Update (ISO 15118-2, returns emaid)',
      updatePncContractBody,
    );
    actionRoute(
      app,
      'authorizePnc',
      ver,
      'Plug and Charge: Authorize with the eMAID and certificate hash data without starting (returns status and certificateStatus)',
      authorizePncBody,
    );
    actionRoute(
      app,
      'startPncCharging',
      ver,
      'Plug and Charge: Authorize with the eMAID and certificate hash data, then start',
      startPncChargingBody,
    );
  }
  actionRoute(app, 'sendNotifyEvent', 'ocpp2.1', 'Send NotifyEvent', sendNotifyEventBody);
  actionRoute(
    app,
    'setSignalStrength',
    'ocpp2.1',
    'Change the simulated modem signal strength (DataLink.SignalStrength)',
    setSignalStrengthBody,
  );
  actionRoute(app, 'sendNotifyReport', 'ocpp2.1', 'Send NotifyReport', sendNotifyReportBody);
  actionRoute(
    app,
    'sendNotifyMonitoringReport',
    'ocpp2.1',
    'Send NotifyMonitoringReport',
    sendNotifyMonitoringReportBody,
  );
  actionRoute(
    app,
    'sendNotifyChargingLimit',
    'ocpp2.1',
    'Send NotifyChargingLimit',
    sendNotifyChargingLimitBody,
  );
  actionRoute(
    app,
    'sendNotifyEVChargingNeeds',
    'ocpp2.1',
    'Send NotifyEVChargingNeeds',
    sendNotifyEVChargingNeedsBody,
  );
  actionRoute(
    app,
    'sendClearedChargingLimit',
    'ocpp2.1',
    'Send ClearedChargingLimit',
    sendClearedChargingLimitBody,
  );
  actionRoute(
    app,
    'sendReservationStatusUpdate',
    'ocpp2.1',
    'Send ReservationStatusUpdate',
    sendReservationStatusUpdateBody,
  );
  actionRoute(
    app,
    'sendNotifyDisplayMessages',
    'ocpp2.1',
    'Send NotifyDisplayMessages',
    sendNotifyDisplayMessagesBody,
  );
  actionRoute(
    app,
    'sendNotifyCustomerInformation',
    'ocpp2.1',
    'Send NotifyCustomerInformation',
    sendNotifyCustomerInformationBody,
  );
  actionRoute(
    app,
    'sendSignCertificate',
    'ocpp2.1',
    'Send SignCertificate',
    sendSignCertificateBody,
  );
  actionRoute(
    app,
    'sendGetCertificateStatus',
    'ocpp2.1',
    'Send GetCertificateStatus',
    sendGetCertificateStatusBody,
  );
  actionRoute(
    app,
    'sendGetTransactionStatus',
    'ocpp2.1',
    'Send GetTransactionStatus',
    sendGetTransactionStatusBody,
  );
  actionRoute(
    app,
    'sendReportChargingProfiles',
    'ocpp2.1',
    'Send ReportChargingProfiles',
    sendReportChargingProfilesBody,
  );
  actionRoute(
    app,
    'sendNotifyEVChargingSchedule',
    'ocpp2.1',
    'Send NotifyEVChargingSchedule',
    sendNotifyEVChargingScheduleBody,
  );
  actionRoute(
    app,
    'sendNotifySettlement',
    'ocpp2.1',
    'Send NotifySettlement',
    sendNotifySettlementBody,
  );
  actionRoute(
    app,
    'sendNotifyPriorityCharging',
    'ocpp2.1',
    'Send NotifyPriorityCharging',
    sendNotifyPriorityChargingBody,
  );
  actionRoute(
    app,
    'sendNotifyAllowedEnergyTransfer',
    'ocpp2.1',
    'Send NotifyAllowedEnergyTransfer',
    sendNotifyAllowedEnergyTransferBody,
  );
  actionRoute(
    app,
    'sendGet15118EVCertificate',
    'ocpp2.1',
    'Send Get15118EVCertificate',
    sendGet15118EVCertificateBody,
  );
  actionRoute(
    app,
    'sendGetCertificateChainStatus',
    'ocpp2.1',
    'Send GetCertificateChainStatus',
    sendGetCertificateChainStatusBody,
  );
  actionRoute(
    app,
    'sendPublishFirmwareStatusNotification',
    'ocpp2.1',
    'Send PublishFirmwareStatusNotification',
    sendPublishFirmwareStatusNotificationBody,
  );
  actionRoute(
    app,
    'sendNotifyPeriodicEventStream',
    'ocpp2.1',
    'Send NotifyPeriodicEventStream',
    sendNotifyPeriodicEventStreamBody,
  );
  actionRoute(app, 'sendNotifyDERAlarm', 'ocpp2.1', 'Send NotifyDERAlarm', sendNotifyDERAlarmBody);
  actionRoute(
    app,
    'sendNotifyDERStartStop',
    'ocpp2.1',
    'Send NotifyDERStartStop',
    sendNotifyDERStartStopBody,
  );
  actionRoute(
    app,
    'sendReportDERControl',
    'ocpp2.1',
    'Send ReportDERControl',
    sendReportDERControlBody,
  );
  actionRoute(app, 'sendBatterySwap', 'ocpp2.1', 'Send BatterySwap', sendBatterySwapBody);
  actionRoute(
    app,
    'sendPullDynamicScheduleUpdate',
    'ocpp2.1',
    'Send PullDynamicScheduleUpdate',
    sendPullDynamicScheduleUpdateBody,
  );
  actionRoute(
    app,
    'sendVatNumberValidation',
    'ocpp2.1',
    'Send VatNumberValidation',
    sendVatNumberValidationBody,
  );

  // --- OCPP 1.6 only actions ---
  actionRoute(
    app,
    'sendStartTransaction',
    'ocpp1.6',
    'Send StartTransaction',
    sendStartTransactionBody,
  );
  actionRoute(
    app,
    'sendStopTransaction',
    'ocpp1.6',
    'Send StopTransaction',
    sendStopTransactionBody,
  );
  actionRoute(
    app,
    'sendDiagnosticsStatusNotification',
    'ocpp1.6',
    'Send DiagnosticsStatusNotification',
    sendDiagnosticsStatusNotificationBody,
  );
}
