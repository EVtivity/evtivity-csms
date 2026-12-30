// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { customAlphabet } from 'nanoid';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const ID_LENGTH = 12;

const nanoid = customAlphabet(ALPHABET, ID_LENGTH);

export const ID_PREFIXES = {
  role: 'rol',
  user: 'usr',
  site: 'sit',
  vendor: 'vnd',
  station: 'sta',
  evse: 'evs',
  connector: 'con',
  session: 'ses',
  driver: 'drv',
  driverToken: 'dtk',
  vehicle: 'veh',
  fleet: 'flt',
  tariff: 'trf',
  pricingGroup: 'pgr',
  reservation: 'rsv',
  supportCase: 'cas',
  invoice: 'inv',
  invoiceTemplate: 'ivt',
  invoiceTemplateRevision: 'ivr',
  invoiceNumberSeries: 'ins',
  receivedPayment: 'rpy',
  legalDocument: 'ldc',
  legalDocumentVersion: 'ldv',
  ocpiPartner: 'opr',
  report: 'rpt',
  firmwareCampaign: 'fwc',
  configTemplate: 'ctm',
  configTemplatePush: 'ctp',
  userSiteAssignment: 'usa',
  userFleetAssignment: 'ufa',
  fleetInvitation: 'fiv',
  fleetReservation: 'frs',
  cssStation: 'css',
  cssEvse: 'cev',
  cssTransaction: 'ctx',
  cssConfigVar: 'ccv',
  cssChargingProfile: 'ccp',
  cssLocalAuth: 'cla',
  cssCertificate: 'ccr',
  cssDisplayMessage: 'cdm',
  cssReservation: 'crv',
  cssVariableMonitor: 'cvm',
  cssCustomerData: 'ccd',
  cssOfflineMessage: 'com',
  cssAuthCache: 'cac',
  cpTemplate: 'cpt',
  cpPush: 'cpp',
  stationLimitCheck: 'slc',
  panel: 'pnl',
  circuit: 'cir',
  transformer: 'tfm',
  energyAsset: 'ena',
  maintenanceEvent: 'mne',
  aiConversation: 'aic',
  aiMessage: 'aim',
  aiToolCall: 'atc',
  aiPendingAction: 'apa',
  aiProposal: 'apr',
  aiMcpCall: 'amc',
  aiInsight: 'ain',
  sim: 'sim',
  paymentTerminal: 'ptm',
  paymentTerminalTransaction: 'ptx',
  departureSchedule: 'vds',
  departure: 'vdp',
  depotSystem: 'dms',
  unit: 'unt',
  siteSimulationRun: 'ssr',
  siteFloorPlan: 'sfp',
  chargerCertificateAuthority: 'cca',
  chargerServerRoot: 'srt',
  certificateInstall: 'cin',
  certificateBatch: 'cba',
} as const;

export type EntityType = keyof typeof ID_PREFIXES;

export function createId(entity: EntityType): string {
  return `${ID_PREFIXES[entity]}_${nanoid()}`;
}
