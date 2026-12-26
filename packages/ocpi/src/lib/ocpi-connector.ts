// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one map from a connector of ours to its OCPI fields, for Locations and
// CDRs. The stored type is a CSMS spelling (`CONNECTOR_TYPES`) or the station's
// own OCPP 2.1 ConnectorEnumType value (cNACS, cMCS, sType3), so types are
// compared lowercase without separators.

import { isDcConnector } from '@evtivity/lib/connector-power';
import type {
  OcpiConnectorFormat,
  OcpiConnectorType,
  OcpiPowerType,
  OcpiVersion,
} from '../types/ocpi.js';

export interface ConnectorSource {
  connectorType: string | null;
  maxPowerKw: string | number | null;
}

export interface OcpiConnectorKind {
  standard: OcpiConnectorType;
  format: OcpiConnectorFormat;
  powerType: OcpiPowerType;
}

const STANDARDS: Readonly<Record<string, OcpiConnectorType>> = {
  ccs1: 'IEC_62196_T1_COMBO',
  cccs1: 'IEC_62196_T1_COMBO',
  ccs2: 'IEC_62196_T2_COMBO',
  cccs2: 'IEC_62196_T2_COMBO',
  chademo: 'CHADEMO',
  cg105: 'CHADEMO',
  cg1052019: 'CHADEMO',
  cchaoji: 'CHAOJI',
  cultrachaoji: 'CHAOJI',
  type1: 'IEC_62196_T1',
  ctype1: 'IEC_62196_T1',
  stype1: 'IEC_62196_T1',
  type2: 'IEC_62196_T2',
  ctype2: 'IEC_62196_T2',
  stype2: 'IEC_62196_T2',
  stype3: 'IEC_62196_T3C',
  cgbtdc: 'GBT_DC',
  tesla: 'TESLA_S',
  ctesla: 'TESLA_S',
  nacs: 'SAE_J3400',
  cnacs: 'SAE_J3400',
  j3400: 'SAE_J3400',
  mcs: 'MCS',
  cmcs: 'MCS',
  oppcharge: 'PANTOGRAPH_TOP_DOWN',
  pan: 'PANTOGRAPH_BOTTOM_UP',
  s3091p16a: 'IEC_60309_2_single_16',
  s3093p16a: 'IEC_60309_2_three_16',
  s3093p32a: 'IEC_60309_2_three_32',
  sbs1361: 'DOMESTIC_G',
  scee77: 'DOMESTIC_F',
};

/** AC of these is single-phase: SAE J1772 and the North American plugs, and single-phase sockets. */
const SINGLE_PHASE = new Set<OcpiConnectorType>([
  'IEC_62196_T1',
  'SAE_J3400',
  'TESLA_S',
  'IEC_60309_2_single_16',
  'DOMESTIC_F',
  'DOMESTIC_G',
]);

/** AC plugs that hang on a cable of the station, whatever the type is spelled like. */
const CABLE_ONLY = new Set<OcpiConnectorType>(['IEC_62196_T1', 'SAE_J3400', 'TESLA_S', 'GBT_AC']);

/** The North American plugs: 240 V AC, unlike a European socket. */
const SPLIT_PHASE_240 = new Set<OcpiConnectorType>(['IEC_62196_T1', 'SAE_J3400', 'TESLA_S']);

/** MCS exists in 2.3.0 only, and no 2.2.1 plug fits it: a 2.2.1 location leaves it out. */
export function connectorIsPublishable(connector: ConnectorSource, version: OcpiVersion): boolean {
  return version === '2.3.0' || standardOf(connector) !== 'MCS';
}

/**
 * The standard in the version's enum. 2.2.1 has no SAE_J3400: TESLA_S is the
 * same plug (OCPI 2.3.0 8.4.4 calls it mechanically compatible). A CDR must
 * name a standard, so an MCS session has the DC default there.
 */
export function connectorStandardIn(
  standard: OcpiConnectorType,
  version: OcpiVersion,
): OcpiConnectorType {
  if (version === '2.3.0') return standard;
  if (standard === 'SAE_J3400') return 'TESLA_S';
  return standard === 'MCS' ? 'IEC_62196_T2_COMBO' : standard;
}

function standardOf(connector: ConnectorSource): OcpiConnectorType {
  const dc = isDcConnector(connector);
  const key = (connector.connectorType ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  // GB/T has an AC and a DC plug; the stored type names both.
  if (key === 'gbt' || key === 'cgbtac') return dc ? 'GBT_DC' : 'GBT_AC';
  return STANDARDS[key] ?? (dc ? 'IEC_62196_T2_COMBO' : 'IEC_62196_T2');
}

/** Standard, format and power type of a connector (DC by `isDcConnector`, the rule billing uses). */
export function ocpiConnectorKind(
  connector: ConnectorSource,
  version: OcpiVersion,
): OcpiConnectorKind {
  const dc = isDcConnector(connector);
  const standard = standardOf(connector);
  const powerType = dc ? 'DC' : SINGLE_PHASE.has(standard) ? 'AC_1_PHASE' : 'AC_3_PHASE';
  // Beside those, what the station itself calls a cable (cType2).
  const cable =
    dc ||
    CABLE_ONLY.has(standard) ||
    connector.connectorType == null ||
    /^c[A-Z]/.test(connector.connectorType);
  return {
    standard: connectorStandardIn(standard, version),
    format: cable ? 'CABLE' : 'SOCKET',
    powerType,
  };
}

/** The supply voltage of three-phase AC when the site's own is not known. */
const DEFAULT_LINE_TO_NEUTRAL_V = 230;

/**
 * Voltage and, without a rated current, the current the power needs. OCPI
 * counts an AC voltage line to neutral and the current per phase (2.3.0
 * 8.3.3). `siteLineToNeutralV`: what the site's three-phase panels have (120
 * for 208Y/120, 277 for 480Y/277).
 */
export function connectorElectrical(
  connector: ConnectorSource,
  siteLineToNeutralV: number | null = null,
): { voltage: number; amperage: number } {
  const { standard, powerType } = ocpiConnectorKind(connector, '2.3.0');
  const watts = (connector.maxPowerKw != null ? Number(connector.maxPowerKw) : 22) * 1000;
  const threePhase = powerType === 'AC_3_PHASE';
  const voltage =
    powerType === 'DC'
      ? 400
      : threePhase
        ? (siteLineToNeutralV ?? DEFAULT_LINE_TO_NEUTRAL_V)
        : SPLIT_PHASE_240.has(standard)
          ? 240
          : 230;
  return { voltage, amperage: Math.round(watts / (voltage * (threePhase ? 3 : 1))) };
}
