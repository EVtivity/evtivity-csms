// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

export * from './schema/index.js';
export { db, client } from './config.js';
export { sessionSiteIdSql } from './lib/session-site.js';
export {
  invoiceOutstandingCentsSql,
  invoicePaymentStateSql,
  invoicePaymentMethodSql,
  invoicePaidByMethodSql,
} from './lib/invoice-payment-state-sql.js';
export {
  INVOICE_RECIPIENT_TYPES,
  invoiceDriverNameSql,
  invoiceDriverOrFleetNameSql,
  invoiceRecipientNameSql,
  invoiceRecipientTypeIs,
  invoiceRecipientTypeSql,
} from './lib/invoice-list-sql.js';
export type { InvoiceRecipientType } from './lib/invoice-list-sql.js';
export {
  controllerMembersLiveDrawKwSql,
  siteLiveDrawKwSql,
  SITE_LIVE_DRAW_WINDOW_SECONDS,
} from './lib/site-live-draw.js';
export { siteCapacityKwSql } from './lib/site-capacity.js';
export { standingPaymentSql } from './lib/standing-payment.js';
export { toDate, toDateOrNull, toIsoOrNull } from './lib/raw-timestamp.js';
export {
  latestSessionPowerW,
  overallReadingsSql,
  sessionPowerReadings,
} from './lib/overall-readings.js';
export type { RawTimestamp } from './lib/raw-timestamp.js';
export { PgEventPersistence } from './event-persistence.js';
export {
  pgErrorCode,
  pgConstraintName,
  pgConnectionErrorKind,
  isPgUnreachable,
  isPgLockTimeout,
  PG_LOCK_NOT_AVAILABLE,
  PG_UNIQUE_VIOLATION,
  PG_FOREIGN_KEY_VIOLATION,
} from './lib/pg-errors.js';
export { withLockTimeout } from './lib/pg-lock-timeout.js';
export type { PgConnectionErrorKind } from './lib/pg-errors.js';
export { guardPgConnectionRejections } from './lib/pg-connection-rejections.js';
export type { PgConnectionRejectionLogger } from './lib/pg-connection-rejections.js';
export { isRoamingEnabled, clearRoamingCache } from './lib/roaming-setting.js';
export {
  isPncEnabled,
  getOcspAllowedPrivateHosts,
  clearPncSettingsCache,
  PNC_SETTINGS_CACHE_TTL_MS,
} from './lib/pnc-setting.js';
export {
  getWebhookAllowedPrivateHosts,
  clearWebhookSettingsCache,
  WEBHOOK_ALLOWED_PRIVATE_HOSTS_KEY,
} from './lib/webhook-settings.js';
export { configTemplateInForce } from './lib/config-template-in-force.js';
export { isSiteFreeVendEnabledByStation, clearFreeVendCache } from './lib/free-vend-setting.js';
export {
  loadElectricityRatePeriodsForSite,
  sessionElectricityCost,
} from './lib/electricity-rate.js';
export {
  isReservationEnabled,
  getReservationSettings,
  invalidateReservationSettingsCache,
} from './lib/reservation-setting.js';
export type { ReservationSettings } from './lib/reservation-setting.js';
export {
  currentReservationFeeTerms,
  feeTermsSnapshot,
  snapshotReservationFeeTerms,
  resolveReservationFeeTerms,
} from './lib/reservation-fee-terms.js';
export type { ReservationFeeSnapshot, ReservationFeeTerms } from './lib/reservation-fee-terms.js';
export { isSupportEnabled, clearSupportCache } from './lib/support-setting.js';
export {
  isDriverRfidSelfServiceEnabled,
  clearDriverRfidSelfServiceCache,
  RFID_SELF_SERVICE_SETTING_KEY,
} from './lib/rfid-self-service-setting.js';
export {
  getSessionsAtOncePerCard,
  clearSessionsAtOnceCache,
  SESSIONS_AT_ONCE_SETTING_KEY,
} from './lib/sessions-at-once-setting.js';
export { getListPageSizes, clearListPageSizeCache } from './lib/list-page-size-setting.js';
export {
  getCurrentLegalVersions,
  clearLegalVersionsCache,
  publishLegalDocumentVersion,
  setLegalDocumentRequirement,
  saveLegalDocumentDraft,
  discardLegalDocumentDraft,
  getLegalDocument,
  listLegalDocumentVersions,
  getLegalDocumentVersion,
  listLegalDocuments,
  createLegalDocument,
  updateLegalDocument,
  reorderLegalDocuments,
  archiveLegalDocument,
  unarchiveLegalDocument,
  legalNamesOf,
  LegalDocumentNotFoundError,
  LegalDocumentDraftChangedError,
  LegalDocumentLimitError,
  LegalDocumentArchivedError,
  LegalDocumentSystemError,
  LegalDocumentKeyTakenError,
  LegalDocumentNamesError,
  LegalDocumentOrderError,
} from './lib/legal-documents.js';
export type {
  LegalDocumentListRow,
  CurrentLegalDocument,
  CurrentLegalVersion,
  LegalDocumentActor,
  LegalDocumentRow,
  LegalDocumentVersionRow,
  PublishLegalVersionInput,
} from './lib/legal-documents.js';
export {
  scrubDriverLegalAcceptanceEvidence,
  acceptLegalDocumentVersion,
  recordRegistrationLegalAcceptances,
  guestLegalAcceptanceRecord,
  owedLegalDocumentsForDriver,
  owedLegalDocumentsForNewcomer,
  currentLegalDocumentStates,
  driverLegalAcceptanceFacts,
  listDriverLegalAcceptances,
  legalVersionAcceptanceCounts,
  seedDemoDriverLegalAcceptances,
  LegalDocumentVersionStaleError,
  LegalAcceptanceSessionEndedError,
  LegalAcceptanceRequiredError,
} from './lib/legal-acceptances.js';
export type {
  LegalAcceptanceChannel,
  LegalAcceptanceEvidence,
  GuestLegalAcceptance,
  DriverLegalAcceptanceRow,
} from './lib/legal-acceptances.js';
export { legalPublishImpact } from './lib/legal-publish-impact.js';
export type { LegalPublishChange, LegalPublishImpact } from './lib/legal-publish-impact.js';
export {
  isStationUnitsFeatureEnabled,
  clearStationUnitsFeatureCache,
  stationUnitsFeatureOnInTx,
  countStationsUsingUnits,
  writeStationUnitsSetting,
  STATION_UNITS_SETTING_KEY,
} from './lib/station-units-setting.js';
export type { StationUnitsSettingWrite } from './lib/station-units-setting.js';
export {
  isCsmsUpdateCheckEnabled,
  clearCsmsUpdateCheckSettingCache,
  readCsmsUpdateCheck,
  recordCsmsUpdateCheck,
} from './lib/csms-update-check.js';
export type { CsmsUpdateCheckState } from './lib/csms-update-check.js';
export { getPlatformFeePercent, clearPlatformFeeCache } from './lib/payment-settings.js';
export { writeReservationAudit, reservationDiffChanged } from './lib/reservation-audit.js';
export { writeCsmsSessionAudit } from './lib/session-csms-audit.js';
export type { AuditPool } from './lib/audit.js';
export type { CsmsSessionAuditArgs } from './lib/session-csms-audit.js';
export type {
  ReservationAuditAction,
  ReservationAuditActor,
  WriteReservationAuditArgs,
} from './lib/reservation-audit.js';
export { announceInvoiceChange, announceLedgerChange } from './lib/invoice-events.js';
export {
  insertAudits,
  writeAudit,
  writeAuditIn,
  reportLostAuditNotes,
  announceAuditChange,
  redactAuditPayload,
  runWithAuditViaAi,
  currentAuditViaAi,
} from './lib/audit.js';
export {
  claimCdrPushRetry,
  createCreditCdr,
  creditCdrData,
  negateOcpiPrice,
  supersedeCreditedSessionCdrs,
} from './lib/ocpi-credit-cdr.js';
export {
  chargeAndCreditIds,
  loadCdrChains,
  lockCdrChain,
  nextCdrStep,
  settleCreditOutside,
  type CdrStep,
  type ChainCdr,
  type SettleCreditResult,
} from './lib/ocpi-cdr-chain.js';
export type {
  CreditCdrResult,
  ReissueCdrRequest,
  ReissueCdrResult,
  RetryCdrPushResult,
} from './lib/ocpi-credit-cdr.js';
export { ocpiLocationAudience } from './lib/ocpi-location-audience.js';
export {
  issueOcpiRegistrationToken,
  isOcpiRegistrationTokenExpired,
  OCPI_REGISTRATION_TOKEN_TTL_MS,
} from './lib/ocpi-registration-token.js';
export type { OcpiLocationAudience } from './lib/ocpi-location-audience.js';
export {
  endsRunningRegistration,
  registrationRefusal,
  type RegistrationRefusal,
} from './lib/ocpi-registration-guard.js';
export { resolveOcpiTokenOwner, publishOcpiSessionPush } from './lib/ocpi-token-owner.js';
export {
  OCPI_START_CONTEXT_MINUTES,
  isOwnTokenNumber,
  isStartableOcpiToken,
} from './lib/ocpi-token-startable.js';
export type {
  OcpiCpoAuthMethod,
  OcpiTokenOwner,
  OcpiTokenOwnerResult,
} from './lib/ocpi-token-owner.js';
export {
  OCPI_REMOVED_EVSE_RETENTION_DAYS,
  recordRemovedOcpiEvses,
  removedOcpiEvses,
  pruneRemovedOcpiEvses,
} from './lib/ocpi-removed-evses.js';
export type { RemovedOcpiEvse, RemovedEvseConnector } from './lib/ocpi-removed-evses.js';
export {
  loadSessionPricing,
  sessionIdleMinutesAt,
  eventTimeAtMostNow,
  sessionHoldingMinutes,
  withBookedReservationFee,
  priceSession,
  priceSessionAt,
  zeroCostBreakdown,
  faultUnbilledSession,
  storeRunningCost,
  storeFinalCost,
  snapshotSessionTariff,
  openFirstTariffSegment,
  closeSegmentsAt,
  segmentsAt,
  switchTariffSegment,
  repriceSessionForChargingKind,
  repriceSessionForDriver,
} from './lib/session-pricing.js';
export type { SessionPricingRow, TariffPriceSnapshot } from './lib/session-pricing.js';
export {
  decideStartAtGiveUp,
  judgeSessionTime,
  measureSession,
  measureSessionEnd,
  previewSession,
  setRemoteStartClock,
} from './lib/session-measurement.js';
export type {
  Implausible,
  ImplausibleDetails,
  MeasuredReading,
  RegisterSample,
  SessionMessage,
} from './lib/session-measurement.js';
export {
  SESSION_STOP_REPEAT_SECONDS,
  claimSessionStopRepeat,
  recordSessionStopRequested,
} from './lib/session-stop-request.js';
export type { SessionStopRepeat } from './lib/session-stop-request.js';
export { applySessionMeterSummary } from './lib/session-meter-summary.js';
export type { SessionMeterSummaryReading } from './lib/session-meter-summary.js';
export { recordReportedPhaseCount, recordSessionPhases } from './lib/session-phases.js';
export {
  SESSION_REBILL_LEASE_SECONDS,
  claimSessionRebill,
  releaseSessionRebill,
  previewRebill,
  priceRebill,
  completeRebilledSession,
} from './lib/session-rebill.js';
export type { RebillPreview, RebillPricing, SessionRebillOutcome } from './lib/session-rebill.js';
export {
  loadStationPricing,
  loadStationPricingChain,
  loadStationPricingChains,
  loadGroupPricingAtStation,
  pickFromChain,
  hasPaidTariff,
  sessionGroupHasPaidTariff,
  listPricingGroupsWithoutDefault,
  resolveStationTariff,
  resolveStationPricing,
  resolveGroupTariffs,
  pickTariff,
  isStationChargingFree,
  getPricingHolidays,
  clearTariffResolutionCache,
  resolveDriverPricingSource,
  tariffsInScope,
} from './lib/tariff-resolution.js';
export {
  loadEvseChargingKind,
  loadStationEvseKinds,
  loadStationsEvseKinds,
  resolvableKind,
  stampSessionChargingKind,
  startChargingKinds,
  evseStartKinds,
  stationDisplayKind,
} from './lib/charging-kind.js';
export {
  resolveStationDisplayPricing,
  resolveStationsDisplayPricing,
} from './lib/station-display-pricing.js';
export type { StationDisplayPricing } from './lib/station-display-pricing.js';
export {
  ACCOUNT_BILLING_MIN_VERSION,
  MEMBER_INVOICE_MIN_VERSION,
  resolveAccountBilling,
  loadBillingMemberships,
  pickAccountBilling,
  stampSessionBilling,
  resolveFleetCardBilling,
  stampFleetCardBilling,
  sessionBillingColumns,
  toSessionBilling,
  moveSessionBillingRecipient,
  listMovableFleetSessions,
} from './lib/fleet-billing.js';
export type {
  AccountBilling,
  BillingMembership,
  SessionBilling,
  SessionBillingMove,
  SessionBillingMoveOutcome,
} from './lib/fleet-billing.js';
export {
  FLEET_INVITATION_TTL_DAYS,
  fleetInvitationExpiry,
  invitationIsOpen,
  effectiveInvitationStatus,
  expireFleetInvitations,
} from './lib/fleet-invitations.js';
export type { ExpiredFleetInvitation } from './lib/fleet-invitations.js';
export {
  DEFAULT_CREDIT_LIMIT_WARNING_PERCENT,
  fleetCreditLevel,
  loadFleetCreditExposure,
  checkFleetCreditLimit,
  readFleetCreditLimit,
  loadDriverAccountCredit,
  loadFleetCardAccountCredit,
  claimFleetCreditLimitNotice,
  loadFleetBillingContacts,
  fleetCreditNoticesClaimed,
} from './lib/fleet-credit-limit.js';
export {
  FLEET_MANAGER_NOTICE_PERMISSION,
  loadFleetManagerRecipients,
  FLEET_MANAGER_INVOICE_NOTICE_PERMISSION,
  claimFleetManagerInvoiceNotice,
} from './lib/fleet-managers.js';
export type { FleetManagerRecipient } from './lib/fleet-managers.js';
export type {
  FleetCreditExposure,
  FleetCreditLevel,
  FleetCreditCheck,
  FleetBillingContacts,
  DriverAccountCredit,
  FleetCreditTransaction,
} from './lib/fleet-credit-limit.js';
export {
  readCardMonthlyLimit,
  cardsMonthSpend,
  claimCardMonthlyLimitNotice,
} from './lib/card-monthly-limit.js';
export {
  applyLimitsToRunningSessions,
  chargeUnderLimits,
  lockCardFleets,
  raiseUnderLimits,
  readBillableCents,
  readStartRefusal,
  startUnderLimits,
} from './lib/running-session-limits.js';
export type {
  ChangedLimit,
  LimitedCharge,
  LimitedStart,
  SessionLimitPush,
  StartRefusal,
} from './lib/running-session-limits.js';
export { CEILING_TOLERANCE_CENTS, NO_CEILING_CENTS } from './lib/limit-room.js';
export type { MoneyLimitKind } from './lib/limit-room.js';
export type {
  CardMonthlyLimitCheck,
  CardMonthlyLimitNoticeTarget,
} from './lib/card-monthly-limit.js';
export {
  readUsageLimits,
  checkUsageLimits,
  energyLeftWh,
  energyLimitReached,
  claimFleetUsageLimitNotice,
} from './lib/fleet-usage-limits.js';
export type {
  UsageSubject,
  UsageOptions,
  UsageLimitsCheck,
  UsageLimitNoticeClaim,
} from './lib/fleet-usage-limits.js';
export {
  loadCardChargePlace,
  loadMemberChargePlace,
  cardsOutsideScopeAtStation,
} from './lib/fleet-card-scope.js';
export type { CardChargePlace } from './lib/fleet-card-scope.js';
export {
  FLEET_CREDIT_RESERVATION_KEY,
  DEFAULT_FLEET_CREDIT_RESERVATION_CENTS,
  MAX_FLEET_CREDIT_RESERVATION_CENTS,
  parseFleetCreditReservationCents,
  getFleetCreditReservationCents,
  clearFleetCreditSettingsCache,
} from './lib/fleet-credit-settings.js';
export {
  allocateInvoiceNumber,
  findInvoiceNumberOverlap,
  invoiceNumberTakenError,
  invoiceNumberingInvalidError,
  lockInvoiceNumberSeries,
  nextInvoiceNumber,
  storedNumbering,
} from './lib/invoice-number.js';
export {
  INVOICE_ISSUE_ALERT_RETENTION_DAYS,
  countInvoiceIssueAlertsSince,
  pruneInvoiceIssueAlerts,
  raiseInvoiceIssueAlert,
  recordInvoiceIssueAlert,
} from './lib/invoice-issue-alerts.js';
export type { InvoiceIssueAlertInput } from './lib/invoice-issue-alerts.js';
export type {
  AllocatedInvoiceNumber,
  InvoiceNumberExecutor,
  InvoiceNumberOverlap,
} from './lib/invoice-number.js';
export {
  sessionFeeGrossCents,
  siteMaxSessionFeeGrossCents,
  stationStartWorthCents,
} from './lib/session-fee-floor.js';
export type {
  PricingGroupSource,
  ResolvedPricingGroup,
  GroupTariff,
  StationTariff,
  StationPricing,
  TariffQuery,
  DriverPricingSource,
} from './lib/tariff-resolution.js';
export {
  recomputeStationAvailability,
  setStationDisabled,
  setStationFirmwareState,
  clearStationFirmwareInstalling,
  setStationReportedStatus,
  startStatusOrderingEpoch,
  applyConnectorStatus,
  applyEvseChargingState,
} from './lib/station-status.js';
export {
  isStationLevelUnavailable,
  STARTABLE_STATUSES as STARTABLE_CONNECTOR_STATUSES,
  IN_TRANSACTION_STATUSES,
} from '@evtivity/lib/charger-status';
export type { StationLevelState, StationStatusReason } from '@evtivity/lib/charger-status';
export {
  stationAvailabilitySql,
  stationStatusReasonSql,
  stationLevelUnavailableSql,
  stationOpenToDriversSql,
  evseReservedSql,
  evseOpenToDriversSql,
  evseAvailableSql,
  availableEvseCountSql,
  inServiceEvseCountSql,
} from '@evtivity/lib/charger-status/sql';
export {
  OFFLINE_SWEEP_REASON,
  findStaleOnlineStations,
  markStationOfflineIfStale,
} from './lib/station-offline.js';
export type { StaleOnlineStation, StationMarkedOffline } from './lib/station-offline.js';
export {
  LEGACY_OCPP_HEALTH_ID,
  OCPP_HEALTH_PRUNE_MS,
  OCPP_HEALTH_SNAPSHOT_INTERVAL_MS,
  OCPP_HEALTH_STALE_MS,
  aggregateOcppHealth,
  deleteOcppInstanceHealth,
  everyOcppProcessTrusts,
  fleetServedHosts,
  getOcppFleetHealth,
  pruneStaleOcppHealth,
  writeOcppInstanceHealth,
} from './lib/ocpp-server-health.js';
export type {
  OcppFleetHealth,
  OcppInstanceHealth,
  OcppInstanceHealthSnapshot,
  OcppProcessConfig,
  OcppServerCertificate,
} from './lib/ocpp-server-health.js';
export {
  STATION_WATCH_JOB_NAME,
  findDueStationWatch,
  alertStationWatchersIfAvailable,
  claimStationWatches,
} from './lib/station-watch.js';
export type { ClaimedStationWatch } from './lib/station-watch.js';
export type {
  StationAvailability,
  StationDisabledReason,
  StationFirmwareState,
  AvailabilityChange,
  StationReportedStatusChange,
  ConnectorStatusInput,
  ConnectorStatusResult,
} from './lib/station-status.js';
export type {
  AuditActor,
  AuditChange,
  AuditViaAi,
  SameAuditFields,
  WriteAuditArgs,
  AuditDb,
} from './lib/audit.js';
export {
  FIRMWARE_UPDATE_TERMINAL_STATUSES,
  FIRMWARE_UPDATE_REFUSED_RESPONSES,
  FIRMWARE_STATUS_TO_CAMPAIGN_STATION,
  isTerminalFirmwareUpdateStatus,
  applyFirmwareCampaignStationStatus,
  completeFirmwareCampaignIfDone,
  rejectFirmwareUpdate,
  failCanceledFirmwareCampaignUpdates,
  failBlockedStationFirmwareCampaigns,
  endUnsentCampaignUpdate,
  isFirmwareCampaignActive,
  markFirmwareUpdateTimedOut,
  markFirmwareUpdateAccepted,
  failTimedOutFirmwareUpdates,
} from './lib/firmware-updates.js';
export type {
  FirmwareCampaignStationStatus,
  CampaignStationUpdate,
  FirmwareSql,
  EndedFirmwareCampaignStation,
} from './lib/firmware-updates.js';
export {
  dropQueuedCampaignFirmwareUpdates,
  dropCancelledFirmwareOfStation,
  sendsCancelledCampaignFirmware,
  endCancelledFirmwareCampaignStations,
  endLostFirmwareCommands,
  completeFinishedFirmwareCampaigns,
  recordLateFirmwareReport,
} from './lib/firmware-campaign-endings.js';
export { publishFirmwareCampaignChanges } from './lib/firmware-campaign-notice.js';
export {
  dispatchPendingFirmwareCampaigns,
  dispatchPublishedFirmwareCampaignMembers,
  dispatchUnsentPublishedMembers,
  newFirmwareRequestId,
} from './lib/firmware-campaign-dispatch.js';
export {
  FIRMWARE_PUBLICATION_TERMINAL_STATUSES,
  FIRMWARE_PUBLICATION_FAILED_STATUSES,
  isFailedFirmwarePublicationStatus,
  publicationHttpsLocation,
  createFirmwareCampaignPublications,
  recordFirmwarePublicationStatus,
  failFirmwarePublicationMembers,
} from './lib/firmware-campaign-publications.js';
export type {
  FirmwarePublication,
  PublicationStatusChange,
} from './lib/firmware-campaign-publications.js';
export {
  loseUnsentCommands,
  markLoadManagementStale,
  applyStationLimitEvent,
  applyStationLimitEvents,
  type StationLimitEventItem,
  type StationLimitEventResult,
  stationEntryAfterEvent,
  allocationsAfterStationEvent,
  bootAddsEntry,
  type StationLimitEvent,
  recordPhaseToUseRefused,
  writeLoadManagementRecords,
  recordStationRateUnit,
  clearControllerRateUnits,
  setStationLoadLimitMethod,
  setStationLoadBalancingMode,
  setStationLoadSettings,
  type StationLoadSettingsWrite,
  type BalancingModeWrite,
} from './lib/load-management-state.js';
export {
  loadManagementCycleStart,
  markLoadManagementRecomputeRequested,
  recomputeRequestedSince,
  requestLoadManagementRecompute,
  storeLoadManagementRecompute,
  addLoadManagementRecomputeJobs,
} from './lib/load-management-recompute.js';
export type { LoadManagementRecomputeTarget } from './lib/load-management-recompute.js';
export {
  claimAndLogAllocations,
  recentCreditProfileIds,
  recordAllocationEntryReply,
  markAllocationEntriesNotSent,
} from './lib/load-allocation-log.js';
export {
  currentLoadManagementFence,
  loadManagementFenceHolds,
  runWithLoadManagementFence,
  takeLoadManagementFence,
} from './lib/load-management-fence.js';
export type { LoadManagementFence } from './lib/load-management-fence.js';
export type {
  LoadAllocationEntryInput,
  LoadAllocationHeader,
  LoadAllocationNotSent,
  LoadAllocationReply,
} from './lib/load-allocation-log.js';
export {
  createCircuit,
  createPanel,
  createTransformer,
  deleteCircuit,
  deletePanel,
  deleteTransformer,
  assignStationCircuit,
  LoadTreeValidationError,
  readSiteCountry,
  recomputeSiteContinuousCapacity,
  setPanelLocalController,
  siteHasLoadManagementTree,
  updateCircuit,
  updatePanel,
  updateTransformer,
} from './lib/load-management-tree.js';
export type {
  CircuitChanges,
  CircuitRow,
  CircuitValues,
  LoadTreeWriteContext,
  PanelChanges,
  PanelRow,
  PanelValues,
  TransformerChanges,
  TransformerRow,
  TransformerValues,
} from './lib/load-management-tree.js';
export {
  clearLocalControllerSettingCache,
  isLocalControllerEnabled,
} from './lib/local-controller-setting.js';
export {
  LocalControllerPlacementError,
  stationPlacementProblem,
} from './lib/local-controller-placement.js';
export type { StationMembership } from './lib/local-controller-placement.js';
export {
  circuitPhaseDefault,
  clearUnitLoadBudget,
  readUnitLoadBudgets,
  readUnitsWithoutRatings,
  setUnitLoadBudget,
  unitChargingKind,
  unitLoadBudgetView,
} from './lib/load-management-unit-budgets.js';
export type {
  UnitBudgetClearResult,
  UnitBudgetRefusal,
  UnitBudgetWriteResult,
  UnitLoadBudgetChange,
  UnitLoadBudgetRow,
  UnitLoadBudgetView,
  UnitLoadBudgetReading,
  UnitWithoutRatings,
} from './lib/load-management-unit-budgets.js';
export {
  parseUnboundBreach,
  recordSiteLimitHealth,
  recordUnboundBreach,
} from './lib/load-management-held-stations.js';
export {
  currentSiteSimulationRun,
  finishExpiredSiteSimulationRuns,
  startSiteSimulationRun,
  stopAllRunningSiteSimulationRuns,
  stopSiteSimulationRun,
  SITE_SIMULATION_MAX_CARS,
  SITE_SIMULATION_MAX_MINUTES,
  SITE_SIMULATION_MIN_MINUTES,
} from './lib/site-simulation-runs.js';
export type {
  SiteSimulationRun,
  SiteSimulationStatus,
  StartSiteSimulationResult,
} from './lib/site-simulation-runs.js';
export type { UnboundBreach, UnboundBreachRecord } from './lib/load-management-held-stations.js';
export {
  createEnergyAsset,
  deleteEnergyAsset,
  recordEnergyAssetReading,
  updateEnergyAsset,
} from './lib/site-energy-assets.js';
export type {
  EnergyAssetChanges,
  EnergyAssetReadingInput,
  EnergyAssetReadingRow,
  EnergyAssetRow,
  EnergyAssetValues,
  EnergyAssetWriteOptions,
} from './lib/site-energy-assets.js';
export { isFleetEnabled, clearFleetCache } from './lib/fleet-setting.js';
export {
  isFleetChargingEnabled,
  clearFleetChargingSettingCache,
} from './lib/fleet-charging-setting.js';
export {
  isVdv463Enabled,
  clearVdv463SettingCache,
  VDV463_ENABLED_KEY,
} from './lib/vdv463-setting.js';
export {
  guardVersion,
  isOlderRelease,
  LEGACY_CLEAN_MS,
  oldProcessCheck,
  parseWatchState,
  PROCESS_VERSION_WATCH_KEY,
  recordProcessWatch,
  releaseUpgradePending,
  WATCH_FRESH_MS,
} from './lib/process-versions.js';
export type {
  OldProcessCheck,
  ProcessWatchState,
  ProcessWatchStore,
  ReleaseUpgradePending,
} from './lib/process-versions.js';
export { isPortalRegistrationEnabled } from './lib/portal-registration-setting.js';
export { touchExpiredDriverTokens } from './lib/driver-token-expiry.js';
export {
  isGuestChargingEnabled,
  clearGuestChargingCache,
  getGuestVelocityLimits,
  clearGuestVelocityCache,
  parseGuestVelocityLimit,
  GUEST_STARTS_PER_IP_PER_HOUR_KEY,
  GUEST_DECLINES_PER_IP_PER_HOUR_KEY,
  DEFAULT_GUEST_STARTS_PER_IP_PER_HOUR,
  DEFAULT_GUEST_DECLINES_PER_IP_PER_HOUR,
  MAX_GUEST_VELOCITY_LIMIT,
} from './lib/guest-setting.js';
export type { GuestVelocityLimits } from './lib/guest-setting.js';
export {
  AUTOCHARGE_ENABLED_KEY,
  clearAutochargeCache,
  findAutochargeVehicle,
  findBlockedVehicle,
  findVehicleIdOwners,
  isAutochargeEnabled,
  isAutochargeEnabledForStation,
  isAutochargeOffered,
  type AutochargeVehicleMatch,
} from './lib/autocharge.js';
export { stationTokenMatch, pickStationTokenRows } from './lib/station-token-match.js';
export type { StationTokenColumns } from './lib/station-token-match.js';
export {
  COMPANY_PORTAL_URL_KEY,
  clearCompanyPortalUrlCache,
  getCompanyPortalUrl,
  resolvePortalUrl,
} from './lib/portal-url-setting.js';
export { getIdlingGracePeriodMinutes, clearIdlingSettingCache } from './lib/idling-setting.js';
export {
  PREPAID_LOW_CREDIT_THRESHOLD_KEY,
  DEFAULT_PREPAID_LOW_CREDIT_THRESHOLD_CENTS,
  MAX_PREPAID_LOW_CREDIT_THRESHOLD_CENTS,
  parsePrepaidLowCreditThresholdCents,
  getPrepaidLowCreditThresholdCents,
  clearPrepaidSettingsCache,
} from './lib/prepaid-settings.js';
export { getWebPaymentSettings, clearWebPaymentSettingsCache } from './lib/web-payment-settings.js';
export {
  INVOICE_PAYMENT_TERMS_DAYS_KEY,
  DEFAULT_INVOICE_PAYMENT_TERMS_DAYS,
  MAX_INVOICE_PAYMENT_TERMS_DAYS,
  parseInvoicePaymentTermsDays,
  getInvoicePaymentTermsDays,
  FLEET_INVOICE_RUN_DAY_KEY,
  DEFAULT_FLEET_INVOICE_RUN_DAY,
  MAX_FLEET_INVOICE_RUN_DAY,
  parseFleetInvoiceRunDay,
  getFleetInvoiceRunDay,
  clearInvoiceSettingsCache,
  getInvoiceAttachPdfToDriverEmail,
} from './lib/invoice-settings.js';
export { isZeroTaxRateInUse } from './lib/zero-tax-rate.js';
export { getStaleSessionTimeoutHours } from './lib/session-settings.js';
export {
  REMOTE_START_TIMEOUT_CHANNEL,
  EV_CONNECTION_TIMEOUT_SETTING,
  DEFAULT_EV_CONNECTION_TIMEOUT_SECONDS,
  REMOTE_START_TIMEOUT_MARGIN_SECONDS,
  EV_CONNECT_TIMEOUT_REASON,
  REMOTE_START_TIMEOUT_REASON,
  REMOTE_START_REJECTED_REASON,
  getEvConnectionTimeoutDefaultSeconds,
  clearEvConnectionTimeoutCache,
  getStationConnectionTimeoutSeconds,
  remoteStartTimeoutDelayMs,
  failUnstartedRemoteSession,
} from './lib/remote-start-timeout.js';
export type {
  RemoteStartTimeoutMessage,
  RemoteStartTimeoutTarget,
  UnstartedSession,
  UnstartedSessionOutcome,
} from './lib/remote-start-timeout.js';
export {
  SESSION_END_REQUEST_CHANNEL,
  CSMS_SESSION_END_REASONS,
  SESSION_END_FAILED_REASON,
  recordSessionEndRequest,
} from './lib/session-end-request.js';
export type { CsmsSessionEndReason, SessionEndRequestMessage } from './lib/session-end-request.js';
export {
  getSystemTimezone,
  getDriverDefaults,
  getCompanyCurrency,
  getCompanyPriceDisplay,
  getCompanyTaxBasis,
  getCompanyWeekStart,
  getCompanyCountry,
  getCompanyName,
  getCompanySupportPhone,
  DEFAULT_COMPANY_NAME,
  getInvoicePaymentSettings,
  readInvoicePaymentSettings,
  clearSystemSettingsCache,
} from './lib/system-settings.js';
export type { InvoicePaymentSettings } from './lib/system-settings.js';
export {
  getRecaptchaConfig,
  isRecaptchaComplete,
  getMfaConfig,
  readMfaConfig,
  getPasswordPolicy,
  getSessionLifetimes,
  clearSecuritySettingsCache,
} from './lib/security-settings.js';
export type { RecaptchaConfig, MfaConfig, MfaConfigReading } from './lib/security-settings.js';
export { isSplitBillingEnabled, clearPricingSettingsCache } from './lib/pricing-settings.js';
export {
  buildStationAuthorizeTariff,
  buildStationOcppTariff,
  sendSessionTariffChange,
  stationHasSeveralKinds,
  stationTariffCapabilities,
} from './lib/ocpp-session-tariff.js';
export type {
  StationTariffCapabilities,
  StationTariffQuery,
  TariffChangeOutcome,
} from './lib/ocpp-session-tariff.js';
export {
  isStationMessageEnabled,
  getStationMessagePricingFormat,
  getStationMessageRefreshSeconds,
  getStationMessageEventTtlSeconds,
  getStationMessageBrandLine,
  getStationMessageLanguage,
  clearStationMessageSettingsCache,
} from './lib/station-message-settings.js';
export {
  getDataPlanValues,
  clearDataPlanValuesCache,
  getOfflineCommandTtlHours,
  isIso15118Enabled,
  getDefaultMaxPowerW,
  OCPP_SETTINGS_CACHE_TTL_MS,
} from './lib/ocpp-settings.js';
export {
  getRegistrationPolicy,
  clearRegistrationPolicyCache,
} from './lib/registration-settings.js';
export { isAutoDisableOnCriticalEnabled } from './lib/auto-disable-setting.js';
export { getSentryConfig } from './lib/sentry-settings.js';
export {
  getAiSettings,
  isChatbotAiEnabled,
  isSupportAiEnabled,
  getOpsAiSettings,
  isOpsAiEnabled,
  getDriverAiSettings,
  isDriverAiEnabled,
  getAiInsightSettings,
  getInsightAiSettings,
  getAiWorkerSettings,
  getAiMcpSettings,
  isAiMcpEnabled,
  isAiInsightsEnabled,
  clearAiSettingsCache,
} from './lib/ai-settings.js';
export { computeInsightScopeCounts, insightSiteScopeCounts } from './lib/insight-scope.js';
export type { InsightScopeInput } from './lib/insight-scope.js';
export {
  AI_USAGE_THRESHOLD_EVENT,
  aiBudgetLevel,
  aiUsageBySiteAndSurface,
  aiUsageMonth,
  aiUsageMonthOf,
  aiUsageOfUser,
  aiUsageTopUsers,
  aiUsageUtcDay,
  checkAiBudgets,
  clearAiUsageCache,
  evaluateAiBudgets,
  getCompanyAiBudgetStatus,
  getSiteMonthlyTokenBudget,
  isAiUsageMonth,
  recordAiUsage,
} from './lib/ai-usage.js';
export type {
  AiBudgetContext,
  AiBudgetNotice,
  CompanyAiBudgetStatus,
  AiBudgetLimits,
  AiBudgetSumKey,
  AiUsageMonth,
  AiUsagePeriod,
  AiUsageRecord,
  AiUsageSums,
} from './lib/ai-usage.js';
export {
  AI_PROVIDER_PROBE_INTERVAL_MS,
  claimAiProviderAlertNotice,
  claimAiProviderProbe,
  clearAiProviderAlert,
  clearAiProviderAlertsCache,
  getActiveAiProviderAlerts,
  recordAiProviderQuotaFailure,
} from './lib/ai-provider-alerts.js';
export type { AiProviderAlert } from './lib/ai-provider-alerts.js';
export { getSsoConfig, clearSsoSettingsCache } from './lib/sso-settings.js';
export type { SsoConfig } from './lib/sso-settings.js';
export {
  getSimProviderSettings,
  getSimGeneralSettings,
  isSimProviderSwitchOn,
  clearSimSettingsCache,
  parseSimSettings,
} from './lib/sim-settings.js';
export type { SimSettings, SimHologramSettings, SimOneNceSettings } from './lib/sim-settings.js';
export {
  attachmentOutcome,
  findOrCreateSimRecord,
  getSim,
  getSimByIccid,
  updateSimFields,
  setSimStatus,
  deleteSim,
  openStationAttachment,
  openSimAttachment,
  attachSimToStation,
  assertMayEndAttachment,
  assertMayDeleteSimHolder,
  closeAttachment,
  handOffStationSimAttachments,
  raiseStationSimHistoryFloor,
  raiseTerminalSimHistoryFloor,
  openTerminalAttachment,
  attachSimToPaymentTerminal,
  confirmAttachment,
  recordSimLookup,
  clearSimLookupMisses,
  recordSimStatus,
  recordSimSessionsSynced,
  recordSimAlertsSynced,
  compareRecordIds,
} from './lib/sim-inventory.js';
export type {
  AttachSimResult,
  AttachSimToTerminalResult,
  AttachmentDecision,
  AttachmentOutcomeInput,
  ConfirmAttachmentOutcome,
  ConfirmAttachmentResult,
  DeleteSimResult,
  OpenAttachmentView,
  RecordSimLookupResult,
  SetSimStatusResult,
  Sim,
  SimAttachment,
  SimAuditActor,
  SimDb,
  SimHolder,
  SimFields,
  SimLookupMissReason,
  SimProviderMeta,
  StoredSimStatus,
} from './lib/sim-inventory.js';
export {
  getPaymentTerminalSettings,
  clearPaymentTerminalSettingsCache,
  parsePaymentTerminalSettings,
} from './lib/payment-terminal-settings.js';
export type { PaymentTerminalSettings } from './lib/payment-terminal-settings.js';
export {
  OPEN_TERMINAL_TXN_STATES,
  createTerminal,
  getTerminal,
  updateTerminal,
  pairTerminal,
  unpairTerminal,
  setTerminalStatus,
  recordTerminalDeviceStatus,
  deleteTerminal,
  activeTerminalsOfStations,
  terminalHasOpenTransaction,
  claimTerminalOfflineAlerts,
} from './lib/payment-terminals.js';
export type {
  ClosedTerminalSim,
  CreateTerminalInput,
  CreateTerminalResult,
  DeleteTerminalResult,
  DeviceStatusInput,
  DeviceStatusResult,
  PairTerminalResult,
  PairingCheck,
  PaymentTerminal,
  PaymentTerminalDb,
  SetTerminalStatusResult,
  TerminalFieldChanges,
  TerminalPairing,
  UnpairTerminalResult,
  UpdateTerminalResult,
} from './lib/payment-terminals.js';
export {
  bindDepartureSessions,
  cancelScheduledDepartures,
  claimDepartureNotice,
  completePassedDepartures,
  deleteDepartureSchedule,
  deleteUnusedScheduleOccurrences,
  futureScheduleOccurrences,
  getDeparture,
  getDepartureSchedule,
  getDepartureSite,
  getDepartureVehicle,
  getSitePlan,
  getSitePlanSettings,
  getSitePlanStaleAt,
  getVehicleBatteryCapacity,
  insertDeparture,
  insertDepartureSchedule,
  insertScheduleOccurrences,
  listExpandableScheduleIds,
  listPlanDepartures,
  listPlanSessions,
  markSitePlanStale,
  mergeLockedPlanEntries,
  patchSitePlanEntries,
  pruneEndedDepartures,
  readinessUpdateSql,
  updateDepartureSchedule,
  updateScheduledDeparture,
  vehicleDayDepartureCounts,
  vehicleDepartureMinutes,
  departureMinute,
  writeSitePlan,
  setDeparturePreconditioning,
  getDeparturePreconditioning,
  lockDepotSystemDepartures,
  lockDepotSystemVehicleHolds,
  otherSystemVehicleIds,
  supersedableDepartures,
  releaseDepotSystemDepartures,
} from './lib/vehicle-departures.js';
export {
  listDepotSystems,
  getDepotSystem,
  getDepotSystemByPresystemId,
  insertDepotSystem,
  updateDepotSystem,
  deleteDepotSystem,
  depotSystemSiteIds,
  depotSystemSiteIdMap,
  setDepotSystemSites,
  depotSiteCandidates,
  recordDepotSystemAuthFailure,
  recordDepotSystemConnected,
  recordDepotSystemConnection,
  recordDepotSystemBoot,
  recordDepotSystemMessage,
  listDepotSystemRefusals,
  lastDepotSystemRefusalNoticeAt,
  replaceDepotSystemRefusals,
  type DepotConnectionEvent,
} from './lib/depot-systems.js';
export type {
  DepotSystem,
  NewDepotSystem,
  DepotSystemChanges,
  DepotSystemDb,
  DepotSystemRefusal,
} from './lib/depot-systems.js';
export {
  listDriverEventSettings,
  getDriverEventSettingRow,
  setDriverEventSwitch,
  setDriverEventMandatory,
  readDriverNotificationState,
  applyDriverNotificationPreferences,
  deleteDriverNotificationPreferences,
} from './lib/driver-notification-settings.js';
export type {
  DriverNotificationDb,
  DriverEventSettingRow,
  DriverChannelSwitches,
  DriverNotificationState,
  DriverEventChoice,
} from './lib/driver-notification-settings.js';
export type {
  DeparturePreconditioning,
  DeparturePreconditioningValues,
  PlanPreconditioning,
  CompletedDeparture,
  DepartureChanges,
  DepartureDb,
  DepartureReadinessWrite,
  DepartureVehicle,
  NewVehicleDeparture,
  NewVehicleDepartureSchedule,
  PlanDepartureRow,
  PlanSessionRow,
  ScheduleChanges,
  SitePlanSettings,
  SitePlanWrite,
  SitePlanWriteResult,
  StoredSitePlan,
  VehicleDeparture,
  VehicleDepartureSchedule,
} from './lib/vehicle-departures.js';
export { getAttestationConfig, clearAttestationConfigCache } from './lib/attestation-settings.js';
export type { AttestationConfig } from './lib/attestation-settings.js';
export {
  getMobileAppConfig,
  getMobileAppLinkConfig,
  clearMobileAppConfigCache,
} from './lib/mobile-app-settings.js';
export {
  CONFORMANCE_STATION_ID_PREFIX,
  CONFORMANCE_CS_STATION_ID_PREFIX,
  operatorStationSql,
  operatorStationIdSql,
  countedStationSql,
  countedStationIdSql,
  isCountedStation,
  inCountedStation,
  isOperatorStation,
  inOperatorStation,
  CONFORMANCE_DELETE_BATCH,
  deleteConformanceStations,
  deleteConformanceTestDriver,
  conformanceTestDriverInUse,
} from './lib/conformance-stations.js';
export type {
  ConformanceStationDeleteOptions,
  ConformanceDriverDeleteResult,
} from './lib/conformance-stations.js';
export {
  insightScopeSelectedSql,
  insightSubjectInScope,
  siteInsightScopeReasonSql,
  siteInsightsInScope,
  siteInsightsInScopeSql,
  stationIdsInInsightScope,
  stationInsightScopeReasonSql,
  stationInsightsInScopeSql,
} from './lib/ai-insight-scope.js';
export {
  SITE_INSIGHT_SUPPRESSION_SOURCES,
  STATION_INSIGHT_SUPPRESSION_SOURCES,
  siteInsightsOperatorSuppressedSql,
  siteInsightsSuppressedSql,
  siteInsightSuppressionSourcesSql,
  siteUnderActiveMaintenanceSql,
  stationInsightsOperatorSuppressedSql,
  stationInsightsSuppressedSql,
  stationInsightSuppressionSourcesSql,
  stationSiteInsightsSuppressedSql,
  stationUnderActiveMaintenanceSql,
} from './lib/ai-insight-suppression.js';
export type {
  SiteInsightSuppressionSource,
  StationInsightSuppressionSource,
} from './lib/ai-insight-suppression.js';
export {
  dataPlanSourceSql,
  dataPlanSourceSqlText,
  effectiveDataPlanSql,
  effectiveDataPlanSqlText,
  hasConfirmedSimSqlText,
  listSiteStationIds,
  readStationDataPlans,
  setSiteDataPlan,
  setStationDataPlan,
} from './lib/station-data-plan.js';
export type { DataPlanChange, DataPlanDb, StationDataPlanState } from './lib/station-data-plan.js';
export {
  ChargerPlacementSiteTypeError,
  markStationMoved,
  readLayoutPowerEquipment,
  readSiteLayout,
  readStationLayoutKinds,
  setSiteType,
} from './lib/station-layout.js';
export type { SiteLayout, SiteTypeChange } from './lib/station-layout.js';
export { convertSiteLayout, convertSiteLayouts } from './lib/site-layout-conversion.js';
export type { LayoutConversionReport } from './lib/site-layout-conversion.js';
export {
  SITE_LAYOUT_DESIGN_MAX_REVISION,
  SITE_LAYOUT_FLOOR_PLAN_CAP,
  SITE_LAYOUT_FLOOR_PLAN_GRACE_HOURS,
  SiteLayoutDesignInvalidError,
  SiteLayoutDesignStaleError,
  SiteLayoutFloorPlanCapError,
  confirmSiteLayoutFloorPlan,
  countSiteLayoutFloorPlans,
  designDrawing,
  isSiteLayoutDesignRetry,
  isSiteLayoutFloorPlanId,
  readSiteLayoutDesign,
  withoutPowerEquipment,
  readSiteLayoutDesignType,
  readSiteLayoutFloorPlan,
  readSiteLayoutFloorPlanObjects,
  recordSiteLayoutFloorPlan,
  saveSiteLayoutDesign,
  stationStyleFit,
  stationStyleProblem,
} from './lib/site-layout-design.js';
export type {
  DesignDrawing,
  SavedSiteLayoutDesign,
  SiteLayoutDesignDb,
  SiteLayoutDesignRow,
  SiteLayoutFloorPlanObject,
  SiteLayoutFloorPlanRow,
  SiteLayoutFloorPlanValues,
  StationStyleFit,
  StationStyleProblem,
} from './lib/site-layout-design.js';
export {
  STATION_UNITS_MAX,
  STATION_UNIT_NAME_MAX,
  STATION_UNIT_SERIAL_MAX,
  STATION_UNIT_MODEL_MAX,
  createStationUnit,
  deleteStationUnit,
  readStationUnits,
  readUnitsOfStations,
  setEvseUnit,
  setStationUsesUnits,
  updateStationUnit,
} from './lib/station-units.js';
export type {
  StationUnitRow,
  StationUnitTx,
  UsesUnitsResult,
  StationUnitView,
  UnitSnapshot,
  UnitDetailsInput,
  UnitField,
  UnitWriteFailure,
  UnitWriteResult,
} from './lib/station-units.js';
export {
  deleteUserDashboardLayout,
  anyLoadManagementSite,
  existingDashboardSiteIds,
  getUserDashboardLayout,
  saveUserDashboardLayout,
} from './lib/dashboard-layout.js';
export {
  INVOICE_SNAPSHOT_BACKFILL_STATEMENTS,
  backfillInvoiceSnapshots,
} from './lib/invoice-snapshot-backfill.js';
export {
  LETTERHEAD_PRUNE_AGE_HOURS,
  pruneUnreferencedLetterheads,
} from './lib/invoice-letterhead-prune.js';
