// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { mapCssToOcppConnectorType } from './css-connector-types.js';
import type { CssConnectorType } from './css-connector-types.js';
import type { OcppProtocol } from './ocpp-version.js';

export interface CssConfigDefaultsEvse {
  evseId: number;
  connectorId: number;
  connectorType: CssConnectorType;
  maxPowerW: number;
  phases: number;
}

export interface CssConfigDefaultsInput {
  ocppProtocol: OcppProtocol;
  stationId: string;
  vendorName: string;
  model: string;
  serialNumber: string;
  firmwareVersion: string;
  securityProfile: number;
  targetUrl: string;
  evses: readonly CssConfigDefaultsEvse[];
}

export interface CssConfigDefault {
  key: string;
  value: string;
  readonly: boolean;
}

// Simulator-only (vendor) variable: how a 2.1 simulator reports connector status.
// NotifyEvent mimics an OCPP 2.1 Edition 2 station that no longer sends the
// deprecated StatusNotification.
export const CSS_STATUS_REPORTING_KEY = 'SimulatorCtrlr.StatusReporting';
export const CSS_STATUS_REPORTING_VALUES = ['Both', 'StatusNotification', 'NotifyEvent'] as const;
export type CssStatusReporting = (typeof CSS_STATUS_REPORTING_VALUES)[number];
export const CSS_STATUS_REPORTING_DEFAULT: CssStatusReporting = 'Both';

// File transfer protocols the simulator uploads logs and downloads firmware with
// (ReadOnly: OCPP 2.x OCPPCommCtrlr.FileTransferProtocols, 1.6 SupportedFileTransferProtocols,
// whose value list has no SFTP). The simulator sets them at every boot.
export const CSS_FILE_TRANSFER_PROTOCOLS_2X = 'FTP,FTPS,HTTP,HTTPS,SFTP';
export const CSS_FILE_TRANSFER_PROTOCOLS_16 = 'FTP,FTPS,HTTP,HTTPS';

// A simulator fleet spreads its reconnects after a CSMS restart over this window
// (seconds), so the server does not take every station at once. 1.6 stations add a
// random delay up to it to their first attempt (OcppClient reconnectSpreadMs).
export const CSS_RECONNECT_SPREAD_S = 15;

/** The simulated modem's signal strength (dBm, DataLink.SignalStrength), 2.x only. */
export const CSS_SIGNAL_STRENGTH_KEY = 'DataLink.SignalStrength';
export const CSS_SIGNAL_STRENGTH_DEFAULT_DBM = -71;

// Factory reconnect back-off of a 2.1 simulator (OCPPCommCtrlr.RetryBackOff*, 2.1
// Part 4 5.4): the first attempt after 2 s plus a random part up to 15 s, the wait
// doubled after a failed attempt at most 3 times. The random range is the fleet
// spread, so a 2.1 station spreads through its own device model, as the spec intends.
export const CSS_RETRY_BACK_OFF_DEFAULTS = {
  waitMinimumS: 2,
  randomRangeS: CSS_RECONNECT_SPREAD_S,
  repeatTimes: 3,
} as const;

// OCPP 2.1 SecurityCtrlr variables for certificate signing (A02, A00.FR.509).
// Exported so a station provisioned before they existed gets them on boot.
export function cssSecurityCtrlrDefaults(vendorName: string): CssConfigDefault[] {
  return [
    { key: 'SecurityCtrlr.OrganizationName', value: vendorName, readonly: false },
    { key: 'SecurityCtrlr.CertSigningWaitMinimum', value: '60', readonly: false },
    { key: 'SecurityCtrlr.CertSigningRepeatTimes', value: '3', readonly: false },
    { key: 'SecurityCtrlr.AdditionalRootCertificateCheck', value: 'false', readonly: true },
    { key: 'SecurityCtrlr.MaxCertificateChainSize', value: '10000', readonly: true },
  ];
}

export function buildCssConfigDefaults(input: CssConfigDefaultsInput): CssConfigDefault[] {
  const t = (key: string, value: string, readonly: boolean): CssConfigDefault => ({
    key,
    value,
    readonly,
  });

  if (input.ocppProtocol === 'ocpp1.6') {
    return [
      t('NumberOfConnectors', String(input.evses.length), true),
      t('HeartbeatInterval', '300', false),
      t('MeterValueSampleInterval', '10', false),
      t('MeterValuesSampledData', 'Energy.Active.Import.Register,Power.Active.Import', false),
      t('AuthorizationCacheEnabled', 'true', false),
      t('LocalPreAuthorize', 'false', false),
      t('LocalAuthorizeOffline', 'true', false),
      t('AllowOfflineTxForUnknownId', 'false', false),
      // The simulator starts a remotely started transaction without an Authorize.req.
      t('AuthorizeRemoteTxRequests', 'false', true),
      t('ClockAlignedDataInterval', '900', false),
      t('ConnectionTimeOut', '60', false),
      t('LocalAuthListEnabled', 'true', false),
      t('LocalAuthListMaxLength', '100', true),
      t('MeterValuesAlignedData', 'Energy.Active.Import.Register,Voltage', false),
      t('ResetRetries', '3', false),
      t('TransactionMessageAttempts', '3', false),
      t('TransactionMessageRetryInterval', '30', false),
      t('StopTransactionOnEVSideDisconnect', 'true', false),
      t('StopTransactionOnInvalidId', 'true', false),
      t('WebSocketPingInterval', '30', false),
      t(
        'SupportedFeatureProfiles',
        'Core,FirmwareManagement,LocalAuthListManagement,Reservation,SmartCharging,RemoteTrigger',
        true,
      ),
      t('SupportedFileTransferProtocols', CSS_FILE_TRANSFER_PROTOCOLS_16, true),
      t('ChargeProfileMaxStackLevel', '5', true),
      t('ChargingScheduleAllowedChargingRateUnit', 'Current,Power', true),
      t('ChargingScheduleMaxPeriods', '24', true),
      t('MaxChargingProfilesInstalled', '10', true),
      t('ConnectorPhaseRotation', '1.RST', true),
      t('GetConfigurationMaxKeys', '50', true),
      // OCPP 1.6 Security Whitepaper configuration keys.
      t('AdditionalRootCertificateCheck', 'false', true),
      t('AuthorizationKey', '', false),
      t('CertificateSignedMaxChainSize', '10000', true),
      t('CertificateStoreMaxLength', '10', true),
      t('CpoName', input.vendorName, false),
      t('SecurityProfile', String(input.securityProfile), false),
      // ISO 15118 Plug and Charge over DataTransfer (OCA application note for 1.6, section 9).
      t('ISO15118PnCEnabled', 'true', false),
      t('ContractValidationOffline', 'false', false),
      t('CentralContractValidationAllowed', 'false', false),
      t('ChargePointVendor', input.vendorName, true),
      t('ChargePointModel', input.model, true),
      t('ChargePointSerialNumber', input.serialNumber, true),
      t('FirmwareVersion', input.firmwareVersion, true),
    ];
  }

  const sp = String(input.securityProfile);
  // NetworkConfiguration OcppVersion: 2.0.1 stations name their version OCPP20.
  const ocppVersion = input.ocppProtocol === 'ocpp2.0.1' ? 'OCPP20' : 'OCPP21';
  // OcppInterface Any is a 2.1 value; the CSMS sends the slot's interface back in
  // SetNetworkProfile, which a 2.0.1 station refuses with Any.
  const ocppInterface = input.ocppProtocol === 'ocpp2.0.1' ? 'Wired0' : 'Any';
  const base: CssConfigDefault[] = [
    t('OCPPCommCtrlr.HeartbeatInterval', '300', false),
    t('OCPPCommCtrlr.NetworkConfigurationPriority', '1', false),
    t('OCPPCommCtrlr.OfflineThreshold', '60', false),
    // Station-side values the data plan templates set (instanced where OCPP
    // defines an instance), so each template push is Accepted. MessageTimeout
    // exists only with its Default instance (2.1 appendix).
    t('OCPPCommCtrlr.MessageTimeout#Default', '30', false),
    t('OCPPCommCtrlr.MessageAttempts#TransactionEvent', '3', false),
    t('OCPPCommCtrlr.MessageAttemptInterval#TransactionEvent', '60', false),
    t('OCPPCommCtrlr.WebSocketPingInterval', '30', false),
    t('OCPPCommCtrlr.QueueAllMessages', 'false', false),
    t(
      'OCPPCommCtrlr.RetryBackOffWaitMinimum',
      String(CSS_RETRY_BACK_OFF_DEFAULTS.waitMinimumS),
      false,
    ),
    t(
      'OCPPCommCtrlr.RetryBackOffRandomRange',
      String(CSS_RETRY_BACK_OFF_DEFAULTS.randomRangeS),
      false,
    ),
    t(
      'OCPPCommCtrlr.RetryBackOffRepeatTimes',
      String(CSS_RETRY_BACK_OFF_DEFAULTS.repeatTimes),
      false,
    ),
    t('OCPPCommCtrlr.NetworkProfileConnectionAttempts', '3', false),
    t('OCPPCommCtrlr.PublicKeyWithSignedMeterValue', 'Never', false),
    t('OCPPCommCtrlr.FileTransferProtocols', CSS_FILE_TRANSFER_PROTOCOLS_2X, true),
    t('ChargingStation.AllowNewSessionsPendingFirmwareUpdate', 'true', false),
    t('ChargingStation.VendorName', input.vendorName, true),
    t('ChargingStation.Model', input.model, true),
    t('ChargingStation.SerialNumber', input.serialNumber, true),
    t('ChargingStation.FirmwareVersion', input.firmwareVersion, true),
    t('ChargingStation.AvailabilityState', 'Available', false),
    // ReadOnly in OCPP 2.1 (Part 2 2.2.5): profiles change via SetNetworkProfile (A05).
    t('SecurityCtrlr.SecurityProfile', sp, true),
    t('SecurityCtrlr.Identity', input.stationId, false),
    t('SecurityCtrlr.BasicAuthPassword', '', false),
    t('SecurityCtrlr.AllowSecurityProfileDowngrade', 'false', false),
    ...cssSecurityCtrlrDefaults(input.vendorName),
    t('NetworkConfiguration.OcppCsmsUrl#1', input.targetUrl, false),
    t('NetworkConfiguration.OcppInterface#1', ocppInterface, false),
    t('NetworkConfiguration.OcppTransport#1', 'JSON', false),
    t('NetworkConfiguration.OcppVersion#1', ocppVersion, false),
    t('NetworkConfiguration.MessageTimeout#1', '30', false),
    t('NetworkConfiguration.SecurityProfile#1', sp, false),
    t('NetworkConfiguration.BasicAuthPassword#1', '', false),
    t('NetworkConfiguration.VpnEnabled#1', 'false', false),
    t('NetworkConfiguration.ApnEnabled#1', 'false', false),
    t('NetworkConfiguration.OcppCsmsUrl#2', '', false),
    t('NetworkConfiguration.OcppInterface#2', ocppInterface, false),
    t('NetworkConfiguration.OcppTransport#2', 'JSON', false),
    t('NetworkConfiguration.OcppVersion#2', ocppVersion, false),
    t('NetworkConfiguration.MessageTimeout#2', '30', false),
    t('NetworkConfiguration.SecurityProfile#2', sp, false),
    t('NetworkConfiguration.BasicAuthPassword#2', '', false),
    t('NetworkConfiguration.VpnEnabled#2', 'false', false),
    t('NetworkConfiguration.ApnEnabled#2', 'false', false),
    t('AuthCtrlr.Enabled', 'true', false),
    t('AuthCtrlr.AuthorizeRemoteStart', 'true', false),
    t('AuthCtrlr.DisableRemoteAuthorization', 'false', false),
    t('AuthCtrlr.LocalAuthorizeOffline', 'true', false),
    t('AuthCtrlr.LocalPreAuthorize', 'false', false),
    t('AuthCacheCtrlr.Enabled', 'true', false),
    t('AuthCacheCtrlr.DisablePostAuthorize', 'false', false),
    t('LocalAuthListCtrlr.DisablePostAuthorize', 'false', false),
    t('AuthCacheCtrlr.LifeTime', '86400', false),
    t('ClockCtrlr.TimeSource', 'NTP', true),
    t('Connector.Available', 'true', false),
    t('SampledDataCtrlr.TxUpdatedInterval', '10', false),
    t('SampledDataCtrlr.TxEndedInterval', '0', false),
    t('SampledDataCtrlr.TxStartedMeasurands', 'Energy.Active.Import.Register', false),
    t('SampledDataCtrlr.RegisterValuesWithoutPhases', 'false', false),
    t('SampledDataCtrlr.TxEndedMeasurands', 'Energy.Active.Import.Register', false),
    t('SampledDataCtrlr.SignReadings', 'false', false),
    t(
      'SampledDataCtrlr.TxUpdatedMeasurands',
      'Energy.Active.Import.Register,Power.Active.Import,Voltage,Current.Import',
      false,
    ),
    t('TxCtrlr.EVConnectionTimeOut', '60', false),
    // Required by OCPP 2.x; free vend sets it to EVConnected.
    t('TxCtrlr.TxStartPoint', 'PowerPathClosed', false),
    t('TxCtrlr.StopTxOnInvalidId', 'true', false),
    t('TxCtrlr.MaxEnergyOnInvalidId', '0', false),
    t('TxCtrlr.StopTxOnEVSideDisconnect', 'true', false),
    t('TxCtrlr.ResumptionTimeout', '0', false),
    t('TxCtrlr.AllowEnergyTransferResumption', 'false', false),
    t('TxCtrlr.SupportedLimits', 'MaxEnergy,MaxTime,MaxCost', true),
    t('MonitoringCtrlr.Enabled', 'true', false),
    t('SmartChargingCtrlr.Enabled', 'true', false),
    // Required by OCPP 2.x (2.10.4): a Local Controller places its limit at this level.
    t('SmartChargingCtrlr.ProfileStackLevel', '5', true),
    t('SmartChargingCtrlr.RateUnit', 'A,W', true),
    t('SmartChargingCtrlr.SupportedAdditionalPurposes', '', true),
    t('SmartChargingCtrlr.SupportsFeature#UseLocalTime', 'false', true),
    t('SmartChargingCtrlr.SupportsFeature#RandomizedDelay', 'false', true),
    t('SmartChargingCtrlr.SupportsFeature#LimitAtSoC', 'false', true),
    t('SmartChargingCtrlr.SupportsFeature#EvseSleep', 'false', true),
    t('SmartChargingCtrlr.SupportsFeature#DynamicProfiles', 'false', true),
    t('DisplayMessageCtrlr.Available', 'true', true),
    t('DisplayMessageCtrlr.Enabled', 'true', false),
    t('DisplayMessageCtrlr.SupportedFormats', 'ASCII,UTF8', true),
    t('DisplayMessageCtrlr.SupportedPriorities', 'AlwaysFront,InFront,NormalCycle', true),
    t('DisplayMessageCtrlr.SupportedStates', 'Charging,Faulted,Idle,Unavailable', true),
    t('DisplayMessageCtrlr.Language', 'en', false),
    t('MonitoringCtrlr.OfflineQueuingSeverity', '5', false),
    t('DeviceDataCtrlr.ItemsPerMessage', '50', true),
    t('DeviceDataCtrlr.ItemsPerMessage#GetReport', '50', true),
    t('DeviceDataCtrlr.ItemsPerMessage#NotifyReport', '50', true),
    t('DeviceDataCtrlr.ItemsPerMessage#SetVariables', '50', true),
    t('DeviceDataCtrlr.ItemsPerMessage#GetVariables', '50', true),
    t('DeviceDataCtrlr.BytesPerMessage', '65536', true),
    t('DeviceDataCtrlr.BytesPerMessage#GetReport', '65536', true),
    t('DeviceDataCtrlr.BytesPerMessage#NotifyReport', '65536', true),
    t('AlignedDataCtrlr.Interval', '900', false),
    t('AlignedDataCtrlr.Measurands', 'Energy.Active.Import.Register,Voltage', false),
    t('AlignedDataCtrlr.TxEndedInterval', '0', false),
    t('AlignedDataCtrlr.SendDuringIdle', 'false', false),
    t('AlignedDataCtrlr.TxEndedMeasurands', 'Energy.Active.Import.Register', false),
    t('AlignedDataCtrlr.SignReadings', 'false', false),
    t('CustomizationCtrlr.CustomTriggers', 'DiagnosticsLog,SecurityAudit', true),
    t('TariffCostCtrlr.Enabled', 'true', false),
    t('TariffCostCtrlr.TariffFallbackMessage', 'See operator for pricing', false),
    t('TariffCostCtrlr.Currency', 'EUR', false),
    t('TariffCostCtrlr.MaxElements#Tariff', '10', true),
    t('TariffCostCtrlr.ConditionsSupported#Tariff', 'false', true),
    // C25 dynamic QR codes. URLParameters is ReadOnly: the query parameters the
    // EV driver can enter. The WriteOnly SharedSecret is random per station, so the
    // simulator generates it on first boot (not a deterministic default).
    t('WebPaymentsCtrlr.Enabled', 'false', false),
    t('WebPaymentsCtrlr.URLTemplate', '', false),
    t('WebPaymentsCtrlr.URLParameters', 'maxtime,maxenergy,maxcost', true),
    t('WebPaymentsCtrlr.TOTPVersion', 'v1', false),
    t('WebPaymentsCtrlr.ValidityTime', '60', false),
    t('WebPaymentsCtrlr.Length', '8', false),
    t(CSS_STATUS_REPORTING_KEY, CSS_STATUS_REPORTING_DEFAULT, false),
    // The cellular modem (DataLink, 2.0.1 and 2.1 Referenced Components). The
    // signal strength is in dBm and can be monitored (the CSMS low signal alert).
    t('DataLink.Enabled', 'true', false),
    t('DataLink.Active', 'true', true),
    t('DataLink.Fallback', 'false', true),
    t('DataLink.Problem', 'false', true),
    t('DataLink.NetworkAddress', '10.170.0.2', true),
    t(CSS_SIGNAL_STRENGTH_KEY, String(CSS_SIGNAL_STRENGTH_DEFAULT_DBM), true),
  ];

  for (const evse of input.evses) {
    const evseScope = `[${String(evse.evseId)}]`;
    const connectorScope = `[${String(evse.evseId)},${String(evse.connectorId)}]`;
    const ocppType = mapCssToOcppConnectorType(evse.connectorType);
    base.push(
      t(`Connector${connectorScope}.ConnectorType`, ocppType, true),
      t(`Connector${connectorScope}.SupplyPhases`, String(evse.phases), true),
      t(`EVSE${evseScope}.AvailabilityState`, 'Available', false),
      t(`EVSE${evseScope}.Power`, String(evse.maxPowerW), true),
    );
    // SupplyPhases is 0 for DC. A three-phase AC EVSE can move a single-phase
    // car to the phase the CSMS names (phaseToUse, K01.FR.20).
    const ac = evse.connectorType === 'ac_type1' || evse.connectorType === 'ac_type2';
    const acPhases = evse.phases >= 3 ? 3 : 1;
    base.push(t(`EVSE${evseScope}.SupplyPhases`, ac ? String(acPhases) : '0', true));
    if (ac) {
      base.push(
        t(`EVSE${evseScope}.PhaseRotation`, acPhases === 3 ? 'RST' : 'Rxx', true),
        t(
          `SmartChargingCtrlr${evseScope}.ACPhaseSwitchingSupported`,
          acPhases === 3 ? 'true' : 'false',
          true,
        ),
      );
    }
  }

  return base;
}
