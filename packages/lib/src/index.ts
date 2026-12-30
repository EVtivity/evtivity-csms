// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

export { createBullMQConnection, logBullMQErrors } from './bullmq.js';

export {
  connectionName,
  processVersion,
  CONNECTION_NAME_PREFIX,
  LEGACY_CONNECTION_NAME,
} from './connection-name.js';

export { withLock } from './redis-lock.js';
export { isAllowedSimulatorTarget } from './simulator-target.js';
export { SIMULATOR_CLIENT_CERTIFICATE_PROBE } from './simulator-commands.js';
export { canonicalJson } from './canonical-json.js';
export { aiArgsHash } from './ai-args-hash.js';
export type { WithLockOptions, WithLockResult } from './redis-lock.js';

export { createLogger, logFormatOptions } from './logger.js';
export type { Logger, ServiceLogger } from './logger.js';

export {
  AppError,
  RefusedError,
  StationRefusedError,
  ValidationError,
  NotFoundError,
  AuthError,
  ForbiddenError,
  OcppError,
} from './errors.js';

export { InMemoryEventBus } from './events.js';
export { createInFlightTracker } from './in-flight.js';
export type { InFlightTracker } from './in-flight.js';
export type { DomainEvent, EventHandler, EventPersistence, EventBus } from './events.js';

export { generateId, ID_PREFIXES } from './id.js';
export type { EntityType } from './id.js';

export {
  DEFAULT_TIMEZONE,
  formatDateTime,
  formatDate,
  formatRelativeTime,
  isValidTimezone,
  zonedMidnight,
  zonedDay,
  zonedDayRange,
  addZonedDays,
} from './timezone.js';

export { encryptString, decryptString, decryptSettingOrNull } from './encryption.js';

export { keyedSubjectHash, authorizationSubjectId } from './insight-subject.js';

export {
  assertTemplateAllowed,
  compileAllowedTemplate,
  EMAIL_BODY_TEMPLATE,
  EMAIL_LAYOUT_TEMPLATE,
  EmailLayoutContentMissingError,
  TemplateNotAllowedError,
  type AllowedTemplateOptions,
  type TemplateRenderer,
} from './template-safety.js';

export { csvEscape, buildCsv, unescapeCsvFormula } from './csv-escape.js';
export { escapeLikePattern } from './like-pattern.js';

export { verifyRecaptcha } from './recaptcha.js';
export type { RecaptchaResult } from './recaptcha.js';

export { generateTotpSecret, generateTotpUri, verifyTotpCode, matchTotpStep } from './totp.js';

export {
  createCappedMfaChallenge,
  createMfaChallenge,
  isMfaChallengeLimited,
  verifyMfaChallenge,
  MFA_CHALLENGE_MAX_ATTEMPTS,
  MFA_CHALLENGE_PURPOSES,
} from './mfa.js';
export type {
  CreateChallengeResult,
  MfaChallengeLimited,
  MfaChallengeOptions,
  MfaChallengePurpose,
  MfaChallengeResult,
  MfaSendCap,
} from './mfa.js';

export type { PubSubClient, Subscription } from './pubsub.js';
export {
  publishOcppCommand,
  OCPP_COMMANDS_CHANNEL,
  OCPP_COMMAND_RESULTS_CHANNEL,
  OCPP_VERSION_MISMATCH,
} from './ocpp-command-publish.js';
export type { OcppCommand } from './ocpp-command-publish.js';
export { buildOcppKindTariff, buildOcppTariff, ocppTariffConditions } from './ocpp-tariff.js';
export type {
  OcppKindTariff,
  OcppTariff,
  OcppTariffConditions,
  OcppTariffInput,
  OcppTariffSource,
  OcppTariffStationSupport,
} from './ocpp-tariff.js';
export { awaitPubSubReply, isSentMarker } from './pubsub-reply.js';
export type { AwaitReplyOptions, SentMarker } from './pubsub-reply.js';
export { PNC_COMMANDS_CHANNEL, PNC_COMMAND_RESULTS_CHANNEL } from './pnc-commands.js';
export type { PncCommand, PncCommandResult } from './pnc-commands.js';
export { RedisPubSubClient } from './pubsub-redis.js';
export { logRedisErrors } from './redis-errors.js';
export { createRedisClient, redisTlsOptions, REDIS_PROTOCOL } from './redis-client.js';

export { RedisConnectionRegistry } from './connection-registry.js';
export type { ConnectionRegistry } from './connection-registry.js';
export {
  LIVENESS_WRITE_INTERVAL_SECONDS,
  MIN_HEARTBEAT_TIMEOUT_MS,
  OFFLINE_SWEEP_SLACK_MS,
  SERVER_SHUTDOWN_DISCONNECT_REASON,
  heartbeatTimeoutFor,
  offlineSweepThresholdMs,
  shouldMarkStationOffline,
  isStationLiveForSegmentSwitch,
} from './station-liveness.js';

export {
  DEFAULT_CURRENCY,
  SUPPORTED_CURRENCIES,
  isSupportedCurrency,
  formatCurrencyAmount,
  formatUnitPrice,
  formatUnitPriceWithLabel,
  formatFlatPrice,
  formatTariffSummary,
  centsToMajorInput,
  parseMajorInputToCents,
} from './currency.js';
export type { SupportedCurrency, TariffSummaryLabels, TariffSummaryPrices } from './currency.js';
export {
  CHARGER_PLATE_COLOR_KEYS,
  DEFAULT_THEME_COLOR,
  isChargerPlateColorKey,
  isHexColor,
  normalizeChargerPlateColor,
  resolveBrandColor,
  resolveChargerPlateColor,
} from './charger-plate-colors.js';
export type { ChargerPlateColorKey } from './charger-plate-colors.js';
export {
  ISO3166_ALPHA2_TO_ALPHA3,
  toIso3166Alpha2,
  toIso3166Alpha3,
  isKnownCountry,
} from '@evtivity/load-rules/country';
export {
  PRICE_DISPLAYS,
  DEFAULT_PRICE_DISPLAY,
  isPriceDisplay,
  resolvePriceDisplay,
  TAX_BASES,
  DEFAULT_TAX_BASIS,
  isTaxBasis,
  resolveTaxBasis,
  netUnitPrice,
  grossUnitPrice,
  grossPriceCents,
  kwhCents,
  priceForDisplay,
  unitPriceForDisplay,
  taxRateFraction,
  tariffPriceView,
  formatTaxRatePercent,
  costContainsTax,
  sessionCostTax,
  taxOnNet,
  multiplyCents,
  taxLineFromNet,
  netFromGross,
  splitGrossByTaxRate,
  taxBreakdownByRate,
  taxBreakdownWithGross,
  taxTotals,
  allocateCents,
  reconcileTaxLines,
  revenueFromGrossGroups,
  dimensionTaxCents,
  COST_DIMENSIONS,
  vatPercentFromFraction,
  splitDimensionByTaxLines,
  dimensionAmounts,
  taxLineForAmount,
  taxPerRate,
  chargedCostBreakdown,
  reconcileCostBreakdown,
  capCostBreakdown,
  componentTaxLines,
  parseSessionCostBreakdown,
} from './price-display.js';
export type {
  PriceDisplay,
  TariffPriceView,
  TaxBasis,
  SessionCostTax,
  SessionCostBreakdown,
  CostComponentGroup,
  TaxLine,
  TaxBreakdownLine,
  CostTaxLine,
  CostDimension,
  TaxTotals,
  GrossAmountGroup,
  RatedAmount,
} from './price-display.js';
export {
  STATION_PASSWORD_CHARSET,
  stationPasswordRules,
  validateStationPassword,
  generateStationPassword,
  toAuthorizationKeyHex,
  STATION_PASSWORD_HASH_OPTIONS,
} from './station-password.js';
export {
  CACHE_INVALIDATE_CHANNEL,
  STATION_AUTH_INVALIDATION_KIND,
  stationAuthInvalidationPayload,
  parseStationAuthInvalidation,
  publishStationAuthInvalidation,
  STATION_DISCONNECT_KIND,
  stationDisconnectPayload,
  parseStationDisconnect,
  publishStationDisconnect,
  CHARGER_TRUST_KIND,
  chargerTrustPayload,
  isChargerTrustMessage,
  publishChargerTrustChanged,
} from './station-auth-invalidation.js';
export type { StationOcppProtocol, StationPasswordError } from './station-password.js';
export {
  PNC16_VENDOR_ID,
  PNC16_MESSAGE_IDS,
  isPnc16MessageId,
  wrapPnc16,
  unwrapPnc16Data,
  unwrapPnc16Answer,
  type Pnc16MessageId,
} from './iso15118-pnc16.js';
export {
  DEFAULT_PASSWORD_POLICY,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH_CEILING,
  PASSWORD_MIN_LENGTH_FLOOR,
  PASSWORD_RULE_IDS,
  activePasswordRules,
  passwordRuleResults,
  missingPasswordRules,
  normalizePasswordPolicy,
} from './password-policy.js';
export type { PasswordPolicy, PasswordRule, PolicyRule } from './password-policy.js';
export {
  DEFAULT_SESSION_LIFETIMES,
  SESSION_LIFETIME_LIMITS,
  normalizeSessionLifetimes,
} from './session-lifetimes.js';
export type { SessionLifetimes } from './session-lifetimes.js';
export {
  DEFAULT_MFA_CONFIG,
  MFA_REQUIRED_MODES,
  isMfaRequiredForRole,
  isMfaRequiredMode,
  normalizeMfaConfig,
  normalizeMfaRequiredRoles,
} from './mfa-config.js';
export type { MfaConfig, MfaRequiredMode } from './mfa-config.js';
export { UI_LANGUAGES, isUiLanguage, toUiLanguage } from './languages.js';
export type { UiLanguage } from './languages.js';
export {
  DEFAULT_DISTANCE_UNIT,
  DEFAULT_DRIVER_LANGUAGE,
  DISTANCE_UNITS,
  SYSTEM_DISTANCE_UNIT_KEY,
  SYSTEM_DRIVER_LANGUAGE_KEY,
  SYSTEM_TIMEZONE_KEY,
  isDistanceUnit,
  newDriverPreferences,
  readDriverDefaults,
} from './driver-defaults.js';
export type { DistanceUnit, DriverDefaults } from './driver-defaults.js';
export {
  REQUIRED_DRIVER_EVENT_TYPES,
  isRequiredDriverEventType,
  FLEET_DRIVER_EVENT_TYPES,
  isFleetDriverEventType,
  OCPP_NOTIFICATION_EVENTS,
  OCPP_NOTIFICATION_EVENT_TYPES,
  ocppNotificationEventsFor,
  SECURITY_TEMPLATE_EVENTS,
  isSecurityTemplateEventType,
} from './notification-events.js';
export type {
  OcppNotificationVersion,
  OcppNotificationEventType,
  SecurityTemplateSecrets,
} from './notification-events.js';
export {
  securityTemplateSaveProblems,
  securityTemplateRenderProblem,
} from './security-template.js';
export type { SecurityTemplateDraft, SecurityTemplateRendered } from './security-template.js';
export {
  LOAD_ALLOCATION_STRATEGIES,
  PANEL_VOLTAGES,
  NEC_CONTINUOUS_LOAD_PERCENT,
  IEC_CONTINUOUS_LOAD_PERCENT,
  CONTINUOUS_LOAD_PERCENT_RANGE,
  IEC_CONTINUOUS_LOAD_COUNTRIES,
  isContinuousLoadPercentAllowed,
  countryContinuousLoadPercent,
  continuousLoad,
  continuousRating,
  isPanelVoltageAllowed,
  circuitConductorPhases,
  computeMaxContinuousKw,
  conductorFactor,
  isCircuitVoltageAllowed,
  effectiveCircuitVoltageV,
  SUB_PANEL_PHASE_CONNECTIONS,
  isSubPanelPhaseConnectionAllowed,
  TRANSFORMER_KINDS,
  TRANSFORMER_PHASES,
  TRANSFORMER_RATED_KVA_RANGE,
  TRANSFORMER_POWER_FACTOR_RANGE,
  TRANSFORMER_LOADING_LIMIT_RANGE,
  computeTransformerCapacityKw,
  LOAD_LIMIT_METHODS,
  isLoadLimitMethod,
  isEvseDefaultsMethod,
  evseDefaultsStackLevel,
  evseDefaultsOnly,
} from '@evtivity/load-rules/load-allocation';
export type {
  LoadAllocationStrategy,
  ContinuousLoad,
  ContinuousLoadSource,
  LoadLimitMethod,
  LoadLimitMethodChoice,
  TransformerKind,
} from '@evtivity/load-rules/load-allocation';
export {
  ENERGY_ASSET_TYPES,
  ENERGY_ASSET_GRID_CHARGING,
  ENERGY_ASSET_TELEMETRY,
  ENERGY_ASSET_READING_SOURCES,
  ENERGY_ASSET_READING_TTL_RANGE,
  ENERGY_ASSET_CREDIT_MIN_TTL_SECONDS,
  ENERGY_ASSET_RESERVE_RANGE,
  ENERGY_ASSET_RATING_RANGE,
  ENERGY_ASSET_READING_POWER_RANGE,
  ENERGY_ASSET_FUTURE_SKEW_MS,
  isEnergyAssetReadingFresh,
  energyAssetReadingFreshUntilMs,
  energyAssetSupply,
} from '@evtivity/load-rules/energy-supply';
export type {
  EnergyAssetType,
  EnergyAssetGridCharging,
  EnergyAssetTelemetry,
  EnergyAssetReadingSource,
  EnergyAssetSupplyInput,
  EnergyAssetSupply,
} from '@evtivity/load-rules/energy-supply';
export {
  HAURWITZ,
  STC_IRRADIANCE_W_M2,
  PVWATTS_DEFAULT_LOSSES,
  PVWATTS_INVERTER_EFFICIENCY,
  SIMULATED_BATTERY_WINDOWS,
  simulatedBatteryDispatch,
  SIMULATED_ROUND_TRIP_EFFICIENCY,
  SIMULATED_SOC_WINDOW,
  SIMULATED_BATTERY_STEP_MINUTES,
  SIMULATED_BATTERY_SPAN_HOURS,
  localSolarHour,
  solarElevationDeg,
  clearSkyGhiWm2,
  simulatedSolarKw,
  simulatedSolarReading,
  siteHour,
  simulatedBatteryMode,
  simulatedBatteryReading,
} from './energy-asset-simulation.js';
export type {
  SimulatedReading,
  SimulatedBatteryInput,
  SimulatedBatteryDispatch,
} from './energy-asset-simulation.js';
export { OCPI_PULL_MODULES, OCPI_TARIFF_SETTING_KEYS } from './ocpi-modules.js';
export type { OcpiPullModule } from './ocpi-modules.js';
export {
  OCPI_TOKEN_TYPE_BY_DRIVER_TYPE,
  isNewOcpiToken,
  ocpiTokenTypeOf,
} from './ocpi-token-types.js';
export type { OcpiTokenTypeName } from './ocpi-token-types.js';
export { certificateBlocks, holdsOtherPem, holdsPrivateKey } from './pem.js';
export {
  FIRMWARE_SIGNING_CERTIFICATE_MAX_LENGTH,
  FIRMWARE_SIGNATURE_MAX_LENGTH,
  isBase64,
  isPemCertificate,
  FIRMWARE_SIGNATURE_REASONS,
  validateFirmwareSignature,
} from './firmware-signature.js';
export type { FirmwareSignatureError } from './firmware-signature.js';
export {
  FIRMWARE_RETRIES_MAX,
  FIRMWARE_RETRY_INTERVAL_MAX_SECONDS,
  FIRMWARE_CAMPAIGN_NAME_MAX_LENGTH,
  FIRMWARE_VERSION_MAX_LENGTH,
  FIRMWARE_URL_MAX_LENGTH,
  FIRMWARE_URL_PATTERN,
  isFirmwareUrl,
  buildCampaignUpdateFirmware,
} from './firmware-campaign.js';
export type { FirmwareCampaignCommandSource } from './firmware-campaign.js';
export {
  TOTP_VERSION_V1,
  matchTotpV1Interval,
  totpV1,
  totpV1ForInterval,
  verifyTotpV1,
} from './web-payment-totp.js';
export type { TotpParameters } from './web-payment-totp.js';
export {
  calculateSessionCost,
  calculateSplitSessionCost,
  calculateSessionCostAt,
  toSessionCostBreakdown,
} from './cost-calculator.js';
export type {
  TariffInput,
  CostBreakdown,
  SplitCostBreakdown,
  TariffSegment,
  SessionSegmentInput,
  LimitPause,
  SessionPricingInput,
} from './cost-calculator.js';

export { isTariffFree } from './payment-helpers.js';

export {
  platformFeeCents,
  incrementalPlatformFeeCents,
  netOfCharge,
  sessionChargeTax,
} from './platform-fee.js';
export type { ChargeTax } from './platform-fee.js';

export {
  ActorValue,
  LocalizedValue,
  MoneyValue,
  UnitPriceValue,
  TaxRateValue,
  TaxLinesValue,
  notificationMoney,
  notificationUnitPrice,
  notificationTaxRate,
  formatLocalizedVariables,
} from './notification-values.js';
export {
  receiptBilling,
  receiptCapturedCents,
  sessionReceiptVariables,
  sessionCostLines,
} from './session-receipt.js';
export type { SessionCostLine, SessionReceiptInput } from './session-receipt.js';

export {
  tariffRestrictionsSchema,
  derivePriority,
  tariffMatchesNow,
} from './tariff-restrictions.js';
export type { TariffRestrictions } from './tariff-restrictions.js';

export { validateNoOverlap } from './tariff-overlap.js';
export {
  checkGroupDefault,
  isDefaultCapableTariff,
  isUnrestrictedTariff,
} from './tariff-default.js';
export type { GroupDefaultTariff, GroupDefaultCheck } from './tariff-default.js';

export { resolveActiveTariff, compareTariffs } from './tariff-resolver.js';
export type { TariffWithRestrictions } from './tariff-resolver.js';

export {
  DEFAULT_EMAIL_WRAPPER,
  wrapEmailHtml,
  getNotificationSettings,
  getCompanySettings,
  getSystemTimezoneCached,
  resolveRecipients,
  loadTemplateFile,
  loadSubjectTemplate,
  loadDbTemplate,
  compileTemplate,
  renderTemplate,
  templateChannelsOf,
  sendEmail,
  sendSms,
  sendSmsWithReason,
  sendWebhook,
  dispatchDriverNotification,
  dispatchSystemNotification,
  clearNotificationSettingsCache,
  isFleetOnForDriverNotices,
  clearDriverEventSettingsCache,
  getDriverEventSettings,
  mandatoryChannelsOf,
  resolveDriverChannels,
  driverNotificationChannels,
  isDriverEventDisabled,
  recordNotificationAttempt,
  DATE_VARIABLE_NAMES,
  formatDateVariables,
  namesSiteTimezone,
  redactSensitiveNotificationContent,
  webhookSignature,
  WEBHOOK_SIGNING_SECRET_KEY,
  EMAIL_FAILURE_REASONS,
  emailFailureReason,
  smtpTransportOptions,
  DEFAULT_SMTP_PORT,
} from './notification-dispatch.js';
export type {
  SmtpConfig,
  TwilioConfig,
  SmsSendContext,
  NotificationSettings,
  Recipient,
  RenderedTemplate,
  EmailAttachment,
  DriverNotificationOptions,
  NotificationDelivery,
  NotificationDispatchResult,
  DriverEventSetting,
} from './notification-dispatch.js';

export {
  isPrivateUrl,
  parseAllowedPrivateHosts,
  MAX_ALLOWED_PRIVATE_HOSTS,
  validateAiBaseUrl,
} from './url-validation.js';
export {
  AI_PROVIDER_IDS,
  AI_EFFORTS,
  DEFAULT_AI_EFFORT,
  DEFAULT_OPS_AI_EFFORT,
  DEFAULT_DRIVER_AI_EFFORT,
  AI_SUPPORT_TONES,
  DEFAULT_AI_SUPPORT_TONE,
  AI_SURFACE_PREFIXES,
  AI_LIMIT_SETTINGS,
  AI_THRESHOLD_SETTINGS,
  AI_DRIVER_NUMBER_SETTINGS,
  AI_NUMBER_SETTINGS,
  AI_FLAG_SETTINGS,
  AI_SETTING_DEFAULTS,
  AI_SETTING_KEY_PREFIXES,
  AI_MCP_MAX_ALLOWED_ORIGINS,
  isAiFlagSettingKey,
  isAiNumberSettingKey,
  parseAiMcpAllowedOrigins,
  REMOVED_AI_SETTING_KEYS,
  isAiProviderId,
  isAiEffort,
  isAiSupportTone,
  isAiSettingKey,
  isAiBaseUrlSettingKey,
  isAiLimitSettingKey,
  parseAiLimitValue,
  aiProviderApiKeySettingKey,
  aiProviderBaseUrlSettingKey,
  normalizeAiSettingValue,
  buildAiSettings,
} from './ai-config.js';
export type {
  AiProviderId,
  AiEffort,
  AiSupportTone,
  AiSurface,
  AiLimitSettingKey,
  AiThresholdSettingKey,
  AiDriverNumberSettingKey,
  AiNumberSettingKey,
  AiSettings,
  AiSurfaceSettings,
  AiSupportSurfaceSettings,
  AiDriverSurfaceSettings,
  AiProviderSettings,
  AiLimits,
  AiFlagSettingKey,
  AiInsightSettings,
  AiWorkerSettings,
  AiMcpSettings,
} from './ai-config.js';
export {
  safeFetch,
  isNonPublicAddress,
  isUnroutableAddress,
  BlockedDestinationError,
  blockedDestinationOf,
  createGuardedLookup,
  createGuardedAgent,
} from './safe-fetch.js';
export type { GuardOptions, SafeFetchInit, SafeFetchResponse } from './safe-fetch.js';
export { readCappedBody, readBodyPrefix, ResponseTooLargeError } from './read-capped-body.js';
export {
  CSMS_VERSION_URL,
  UPDATE_CHECK_SETTING_KEY,
  UPDATE_CHECK_MIN_INTERVAL_MS,
  UPDATE_CHECK_MAX_BYTES,
  UPDATE_CHECK_TIMEOUT_MS,
  parseReleasedCsmsVersion,
} from './csms-update-check.js';

export { sendExpoPush, isExpoPushToken } from './push-send.js';
export type { ExpoPushMessage, ExpoPushResult, PushSendContext } from './push-send.js';
export {
  resolveNotificationTestSinkUrl,
  getNotificationTestSinkUrl,
  clearNotificationTestSinkCache,
  postToNotificationTestSink,
} from './notification-test-sink.js';
export type {
  NotificationTestSinkEnv,
  NotificationTestSinkMessage,
} from './notification-test-sink.js';

export { initSentry } from './sentry.js';
export type { SentryConfig } from './sentry.js';

export { calculateCo2AvoidedKg, GASOLINE_CO2_KG_PER_KWH } from './carbon.js';

export {
  FREE_VEND_OCPP_21_VARIABLES,
  FREE_VEND_OCPP_16_KEYS,
  FREE_VEND_RESTORE_TX_START_POINT,
  FREE_VEND_RESTORE_OCPP_16_DEFAULTS,
  freeVendRestoreVariables21,
  freeVendRestoreKeys16,
} from './free-vend-defaults.js';
export type { ConfigTemplateVariable, FreeVendRestoreKey16 } from './free-vend-defaults.js';

export {
  renderStationMessage,
  finishStationMessage,
  clearStationMessageCache,
  buildStationPriceContext,
  stationTaxNoteContext,
  formatStationIdleFeeRate,
  formatStationTime,
  formatStationElapsed,
  formatStationQuantity,
} from './station-message.js';
export type {
  StationMessageState,
  StationMessageContext,
  StationPriceContext,
} from './station-message.js';

export {
  STATION_MESSAGE_DEFAULTS,
  STATION_MESSAGE_LANGUAGES,
  DEFAULT_STATION_MESSAGE_LANGUAGE,
  isStationMessageLanguage,
  STATION_PRICE_SUMMARY_LABELS,
  STATION_PER_MINUTE_LABELS,
  STATION_SCREEN_WELCOME,
  stationScreenWelcome,
} from './station-message-defaults.js';
export type { StationMessageLanguage } from './station-message-defaults.js';
export {
  dispatchOneShotStationMessage,
  clearStationMessage,
  STATION_MESSAGE_NOT_IMPLEMENTED_SLOT,
  FIRST_STATION_MESSAGE_SLOT,
  LAST_STATION_MESSAGE_SLOT,
  isStationMessageSlot,
  nextDisplayMessageId,
} from './station-message-dispatch.js';
export type {
  OneShotStationMessageOptions,
  ClearStationMessageOptions,
} from './station-message-dispatch.js';

export {
  PermissionCatalog,
  createPermissionCatalog,
  permissionCatalog,
  AI_MCP_USE_PERMISSION,
  hasPermission,
  isSubsetOf,
  hasAnySettingsPermission,
  FLEET_USER_PERMISSIONS,
  FLEET_MANAGER_DEFAULTS,
  withinFleetUserPermissions,
  fleetUserPermissionsOutside,
  FINANCE_DEFAULTS,
  FINANCE_ALLOWED,
  financeRolePermissionsOutside,
  withinFinanceRolePermissions,
  STATION_DATA_REPORT_TYPES,
  roleCeilings,
  ceilingsReachDriverAccounts,
  withinRoleCeilings,
  ceilingsReachSiteSettings,
  ceilingsReachStationWrites,
  ceilingsReachStationData,
  reportTypeWithinCeilings,
} from './permissions.js';
export {
  USER_ACCESS_SCOPES,
  FLEET_MANAGER_ROLE_NAME,
  FINANCE_ROLE_NAME,
  requiresAllSites,
  accessScopeForRole,
  isUserAccessScope,
} from './user-access-scope.js';
export type { UserAccessScope } from './user-access-scope.js';
export type {
  Permission,
  PermissionAction,
  PermissionGroup,
  PermissionGroupDefinition,
  PermissionKind,
} from './permissions.js';

export {
  renderMaintenanceMessage,
  DEFAULT_MAINTENANCE_MESSAGE_TEMPLATE,
} from './maintenance-message.js';
export type { MaintenanceMessageVars } from './maintenance-message.js';

export {
  CSS_CONNECTOR_TYPES,
  mapConnectorTypeToCss,
  mapCssToOcppConnectorType,
  randomCssConnectorType,
} from './css-connector-types.js';
export type { CssConnectorType } from './css-connector-types.js';
export {
  cssEvseSupply,
  isNorthAmericanCountry,
  IEC_SINGLE_PHASE_SUPPLY,
  IEC_THREE_PHASE_SUPPLY,
  NA_DC_SUPPLY,
  NA_LEVEL_2_SUPPLY,
} from './css-evse-supply.js';
export type { CssEvseSupply } from './css-evse-supply.js';
export {
  SIMULATOR_DEVICE_PROFILE_IDS,
  isSimulatorDeviceProfileId,
} from './simulator-device-profiles.js';
export type { SimulatorDeviceProfileId } from './simulator-device-profiles.js';

export {
  buildCssConfigDefaults,
  CSS_RECONNECT_SPREAD_S,
  CSS_RETRY_BACK_OFF_DEFAULTS,
  CSS_STATUS_REPORTING_KEY,
  CSS_STATUS_REPORTING_VALUES,
  CSS_STATUS_REPORTING_DEFAULT,
  CSS_FILE_TRANSFER_PROTOCOLS_2X,
  CSS_FILE_TRANSFER_PROTOCOLS_16,
  CSS_SIGNAL_STRENGTH_KEY,
  CSS_SIGNAL_STRENGTH_DEFAULT_DBM,
  cssSecurityCtrlrDefaults,
} from './css-config-defaults.js';
export type {
  CssConfigDefaultsInput,
  CssConfigDefaultsEvse,
  CssConfigDefault,
  CssStatusReporting,
} from './css-config-defaults.js';

export {
  resolveElectricityRate,
  calculateElectricityCostCents,
  deriveElectricityRatePriority,
  electricityRateRestrictionsSchema,
  computeSessionElectricityCost,
  electricityRateChanges,
} from './electricity-rate.js';
export type {
  ElectricityRatePeriod,
  ElectricityRatePeriodRestrictions,
  SessionElectricityCost,
  SessionElectricityCostSkipReason,
  SessionEnergyReading,
} from './electricity-rate.js';
export {
  MOBILE_APP_URL_SCHEMES_KEY,
  MOBILE_APP_ANDROID_PACKAGES_KEY,
  MOBILE_APP_IOS_APP_IDS_KEY,
  MOBILE_APP_ANDROID_APP_LINKS_KEY,
  isAppUrlScheme,
  isAndroidPackageName,
  isIosAppId,
  isSha256CertFingerprint,
  isMobileAppSettingKey,
  parseMobileAppList,
  parseAndroidAppLinks,
  parseMobileAppSetting,
} from './mobile-app.js';
export type { MobileAppConfig, MobileAppLinkConfig, AndroidAppLink } from './mobile-app.js';

export {
  findTemplateTargetConfiguration,
  hasConfigDrift,
  configTemplateTarget,
  configTemplateMatchesStation,
} from './config-drift.js';
export {
  OCPP21_ONLY_COMPONENTS,
  OCPP21_ONLY_VARIABLES,
  isOcpp21OnlyVariable,
} from './ocpp21-only-variables.js';
export type { ReportedConfiguration, ConfigTemplateTarget } from './config-drift.js';

export { storedCostBreakdown, storedSessionCostTax } from './session-tax.js';

export {
  SIMULATOR_CONNECTION_HEADER,
  SIMULATOR_CONNECTION_HEADER_VALUE,
} from './simulator-connection.js';

export { OCTT_TEST_DRIVER_EMAIL, OCTT_PENDING_RESTORE_SETTING_KEY } from './octt-test-driver.js';

export { tryParseJson } from './safe-json.js';

export { normalizeIccid, isValidIccid, iccidsMatch, iccidChanged } from './iccid.js';

export {
  SIM_SETTING_KEYS,
  SIM_SETTING_KEY_LIST,
  SIM_RETENTION_DAYS,
  SIM_FETCH_DAYS,
  SIM_REFRESH_DAY_OPTIONS,
  SIM_RANGE_MAX_DAYS,
  SIM_SIGNAL_DBM,
  SIM_SIGNAL_DEFAULTS,
  SIM_OCPP16_SIGNAL_KEYS_LIMITS,
  SIM_HOLOGRAM_ORG_ID_MAX_DIGITS,
  isHologramOrgId,
  ONENCE_CLIENT_ID_MAX_LENGTH,
  isOneNceClientId,
  isSimRetentionDays,
  isSimFetchDays,
  isSimSignalDbm,
  parseOcpp16SignalKeys,
  normalizeSimGeneralSettings,
} from './sim-settings.js';
export {
  BOOLEAN_SETTING_KEYS,
  LIST_SETTING_KEYS,
  NUMBER_SETTING_KEYS,
  typedSettingValue,
  settingText,
  TEXT_SETTING_KEYS,
} from './setting-value-types.js';
export type { SimGeneralSettings } from './sim-settings.js';
export {
  IDTECH_ENVIRONMENTS,
  isIdtechEnvironment,
  isIdtechMerchantId,
  PAYMENT_TERMINAL_CARD_TIMEOUT_SECONDS,
  PAYMENT_TERMINAL_DEFAULT_HOLD_CENTS,
  PAYMENT_TERMINAL_MODELS,
  PAYMENT_TERMINAL_OFFLINE_ALERT_MINUTES,
  PAYMENT_TERMINAL_PROVIDERS,
  PAYMENT_TERMINAL_SETTING_KEY_LIST,
  PAYMENT_TERMINAL_SETTING_KEYS,
  PAYMENT_TERMINAL_START_TTL_MINUTES,
  terminalModelHasDisplay,
} from './payment-terminal-settings.js';
export type {
  IdtechEnvironmentSetting,
  PaymentTerminalProviderSetting,
} from './payment-terminal-settings.js';
export {
  allowsUnverifiedTerminalAdapters,
  resolvePaymentTerminalTestBaseUrl,
} from './payment-terminal-env.js';
export {
  DATA_RETENTION_GROUPS,
  DATA_RETENTION_KEYS,
  DATA_RETENTION_MAX_DAYS,
  DATA_RETENTION_SETTINGS,
  effectiveRetentionDays,
  isAllowedRetentionDays,
  isDataRetentionSettingKey,
  SECURITY_HISTORY_MIN_DAYS,
  shortensSecurityHistory,
} from './data-retention.js';
export type {
  DataRetentionDefinition,
  DataRetentionGroup,
  DataRetentionSettingKey,
} from './data-retention.js';
export {
  SIGNAL_ASU_UNKNOWN,
  SIGNAL_BAR_MIN_DBM,
  asuToDbm,
  gradeSignal,
  readSignalStrength,
  signalBars,
} from './signal-grade.js';
export type {
  SignalBars,
  SignalGrade,
  SignalReading,
  SignalThresholds,
  SignalUnit,
} from './signal-grade.js';

export { maskedIdToken, maskTokenNumbers } from './masked-id-token.js';
export { RESERVATION_CANCEL_CAUSES, reservationCancelCause } from './reservation-cancel-cause.js';
export type { ReservationCancelCause } from './reservation-cancel-cause.js';
export { reservationHoldingMinutes } from './reservation-holding.js';

export {
  centsFromMajorUnits,
  chargeSplit,
  priceEnergyCents,
  dimensionGrossCents,
  priceFee,
  priceSessionCost,
  priceTimedFee,
  pricedSessionFromBreakdown,
  sessionCostDimensions,
  sessionCostDimensionsByCharging,
} from './pricing-engine.js';
export type {
  ComponentTime,
  PricedAmount,
  PricedSegment,
  PricedSession,
  SessionCostInput,
} from './pricing-engine.js';
export { CostInputError } from './cost-calculator.js';
export {
  PDF_LOGO_KEY,
  PDF_FOOTER_KEY,
  DEFAULT_PDF_FOOTER,
  MAX_PDF_LOGO_BYTES,
  MAX_PDF_FOOTER_LENGTH,
  MAX_PDF_FOOTER_LINES,
  DEFAULT_PDF_LOGO_SVG,
  normalizePdfFooter,
  defaultPdfLogoDataUri,
} from './pdf-branding.js';
export { sanitizeSvg, decodePdfLogo, normalizePdfLogo } from './pdf-logo.js';
export {
  COMPANY_VAT_ID_KEY,
  COMPANY_TAX_NUMBER_KEY,
  COMPANY_VAT_ID_LABEL_KEY,
  COMPANY_TAX_NUMBER_LABEL_KEY,
  VAT_ID_PATTERN,
  REMOVED_INVOICE_SELLER_SETTING_KEYS,
  COMPANY_REGISTRATION_NUMBER_KEY,
  COMPANY_INVOICE_EMAIL_KEY,
  COMPANY_INVOICE_PHONE_KEY,
  COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
  COMPANY_EINVOICE_ENDPOINT_ID_KEY,
  EINVOICE_ENDPOINT_SCHEME_PATTERN,
  INVOICE_SELLER_MAX_LENGTHS,
  INVOICE_SELLER_SETTING_KEYS,
  isInvoiceSellerSettingKey,
  normalizeInvoiceSellerSetting,
  sellerTaxIdLine,
} from './invoice-seller.js';
export type { InvoiceSellerSettingKey } from './invoice-seller.js';
export {
  INVOICE_DISCOUNT_LABEL_MAX_LENGTH,
  INVOICE_DISCOUNT_MAX_FIXED_CENTS,
  applyInvoiceDiscount,
  negateDiscountedLines,
  parseInvoiceDiscountRule,
} from './invoice-discount.js';
export type { DiscountableLine, DiscountedLine, InvoiceDiscountRule } from './invoice-discount.js';
export {
  INVOICE_PAYMENT_STATES,
  RECEIVED_PAYMENT_METHODS,
  RECORDABLE_PAYMENT_METHODS,
  invoicePaymentState,
} from './invoice-payment-state.js';
export type {
  InvoicePaymentState,
  InvoicePaymentStateInput,
  InvoicePaymentStateResult,
  ReceivedPaymentMethod,
} from './invoice-payment-state.js';
export {
  COMPANY_BANK_ACCOUNT_HOLDER_KEY,
  COMPANY_IBAN_KEY,
  COMPANY_BIC_KEY,
  COMPANY_BANK_NAME_KEY,
  INVOICE_EPC_QR_ENABLED_KEY,
  INVOICE_PAYMENT_MAX_LENGTHS,
  INVOICE_PAYMENT_SETTING_KEYS,
  isInvoicePaymentSettingKey,
  normalizeInvoicePaymentSetting,
  normalizeIban,
  normalizeBic,
  formatIban,
  INVOICE_PAYMENT_QR_FALLBACK_KEY,
  INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY,
  PAYMENT_QR_FALLBACK_MAX_LENGTH,
  PAYMENT_QR_FALLBACK_VARIABLES,
  normalizePaymentQrFallback,
  paymentQrFallbackPayload,
  substitutePaymentQrFallback,
} from './invoice-payment.js';
export type { InvoicePaymentSettingKey, PaymentQrFallbackVariable } from './invoice-payment.js';
export {
  EPC_MAX_NAME_LENGTH,
  EPC_MAX_REMITTANCE_LENGTH,
  EPC_MAX_AMOUNT_CENTS,
  EPC_MAX_PAYLOAD_BYTES,
  buildEpcQrPayload,
} from './epc-qr.js';
export type { EpcQrInput } from './epc-qr.js';
export type { DecodedPdfLogo } from './pdf-logo.js';
export {
  CLEARABLE_PROFILE_PURPOSES,
  UNCLEARABLE_PROFILE_PURPOSES,
  chargingProfileClearCriteria,
  chargingProfileClearFilter,
} from './charging-profile-clear.js';
export type {
  ChargingProfileClearCriteria,
  ChargingProfileClearFilter,
} from './charging-profile-clear.js';
export {
  OCPP_PROTOCOLS,
  OCPP21_ONLY_ACTIONS,
  OCPP21_ONLY_MESSAGE_FORMATS,
  OCPP21_ONLY_MESSAGE_STATES,
  OCPP21_ONLY_MONITOR_TYPES,
  OCPP21_ONLY_PROFILE_PURPOSES,
  OCPP201_MESSAGE_CONTENT_MAX_LENGTH,
  OCPP201_NETWORK_INTERFACES,
  stationMessageContentFor,
  isOcpp2x,
  isOcpp21,
  isOcpp21OnlyAction,
  isOcpp21OnlyMessage,
  OCPP21_ONLY_SEND_MESSAGES,
  ocpp2xActionFitsProtocol,
  paidStartTokenType,
} from './ocpp-version.js';
export {
  OCPP21_ONLY_PERIOD_FIELDS,
  OCPP21_ONLY_PROFILE_FIELDS,
  OCPP21_ONLY_SCHEDULE_FIELDS,
  chargingProfileForOcpp201,
  ocpp201ChargingProfileRefusal,
} from './ocpp201-charging-profile.js';
export type { Ocpp201Refuse } from './ocpp201-charging-profile.js';
export type { Ocpp201NetworkInterface, OcppProtocol } from './ocpp-version.js';
export { hasAmbiguousPathEncoding } from './request-path.js';
export { canonicalPhone, normalizeE164 } from './phone.js';
export {
  BOOT_OWNED_STATION_SETTINGS,
  CHARGING_KINDS,
  DATA_PLANS,
  DATA_PLAN_DEFAULTS,
  DATA_PLAN_SETTING_KEYS,
  DATA_PLAN_SOURCES,
  DEFAULT_DATA_PLAN,
  OCPP16_MEASURANDS,
  OCPP201_MEASURANDS,
  OCPP21_MEASURANDS,
  STATION_DATA_PLAN_INVALIDATION_KIND,
  buildDataPlanCommands,
  dataPlanIntervalRange,
  dataPlanSettingKeys,
  dataPlanValuesFromSettings,
  isBootOwnedStationSetting,
  isDataPlan,
  isDataPlanSettingKey,
  measurandsForProtocol,
  normalizeMeasurandList,
  parseStationDataPlanInvalidation,
  resolveDataPlan,
  stationDataPlanInvalidationPayload,
  validateDataPlanSetting,
} from './station-data-plan.js';
export type {
  BuildDataPlanCommandsOptions,
  ChargingKind,
  ChargingReadings,
  DataPlan,
  DataPlanCommand,
  DataPlanSettingKeys,
  DataPlanSource,
  DataPlanValues,
} from './station-data-plan.js';
export {
  AC_MAX_POWER_KW,
  CONNECTOR_CURRENT_AMPS_DECIMALS,
  CONNECTOR_POWER_KW_DECIMALS,
  CONNECTOR_RATING_MIN,
  CONNECTOR_TYPES,
  OPERATOR_CONNECTOR_TYPES,
  hasAtMostDecimals,
  CONNECTOR_MAX_POWER_REQUIRED_MESSAGE,
  connectorNeedsMaxPower,
  hasNoRating,
  missesUnitRatingValue,
  evseChargingKind,
  isDcConnector,
  stationChargingKind,
} from './connector-power.js';
export {
  TARIFF_CHARGING_TYPES,
  TARIFF_SITE_SCOPES,
  chargingKindsOf,
  hasChargingTypeTariffs,
  ocpiKindTariffId,
  OCPI_KIND_TARIFF_BASE_ID_MAX,
  isSiteLimited,
  isUnscopedTariff,
  tariffAppliesTo,
  tariffScopeDominates,
  tariffScopesConflict,
  tariffScopesOverlap,
  tariffSpecificity,
} from './tariff-scope.js';
export type {
  TariffChargingType,
  TariffContext,
  TariffScope,
  TariffSiteScope,
} from './tariff-scope.js';
export type { ConnectorPowerInput, ConnectorType } from './connector-power.js';
export {
  CARD_MONTHLY_LIMIT_REASON,
  FLEET_CARD_MONTHLY_LIMIT_MAX_CENTS,
  FLEET_CARD_DEACTIVATE_REASON,
  FLEET_CARD_RELEASE_REASON,
  cardMonthlyRemainingCents,
  isUnassignedFleetCard,
  isUnbillableFleetCard,
} from './fleet-card.js';
export {
  CARD_CHARGE_SCOPE_REASON,
  FLEET_CARD_CHARGE_SCOPES,
  FLEET_CARD_CHARGE_SITES_MAX,
  USAGE_LIMIT_BOUNDS,
  USAGE_LIMIT_KINDS,
  USAGE_LIMIT_REASON,
  chargeScopeAllows,
  firstReachedLimit,
  isFleetCardChargeScope,
  usageAlertLevel,
  usageLimitAuthorizeStatus,
  usageRemaining,
} from './fleet-usage-limits.js';
export type {
  ChargePlace,
  FleetCardChargeScope,
  UsageLimitKind,
  UsageLimitScope,
  UsageLimitState,
} from './fleet-usage-limits.js';
export { SESSIONS_AT_ONCE_MAX, isSessionsAtOnceValue, sessionsAtOnce } from './sessions-at-once.js';
export type { SessionsAtOnceCard } from './sessions-at-once.js';
export { SETTING_KEY_PATTERN, isWellFormedSettingKey } from './setting-key.js';
export { isValidAbn, normalizeVatId, vatIdFormatProblem } from './vat-id-format.js';
export {
  FIRMWARE_UPDATE_TIMEOUT_GRACE_MS,
  OCPP_COMMAND_TIMEOUT_MS,
  OCPP_COMMAND_RESPONSE_TIMEOUT_MS,
} from './ocpp-command-timeout.js';
export { trimTrailingSlashes } from './trailing-slashes.js';
export { PUSH_INTERRUPTED, PUSH_REPLACED, PUSH_STATION_MOVED } from './push-reasons.js';
