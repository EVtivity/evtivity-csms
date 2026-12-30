// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { currentTimezone } from '@evtivity/lib/timezone-names';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { COMPANY_WEEK_START_KEY, WEEK_STARTS, isWeekStart } from '@evtivity/lib/report-period';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AI_INSIGHT_SCOPE_SETTING_KEY } from '@evtivity/lib/ai-insights';
import { isSessionsAtOnceValue } from '@evtivity/lib/sessions-at-once';
import { COMPANY_PORTAL_URL_KEY, normalizePortalUrl } from '@evtivity/lib/portal-url';
import {
  numberProblem,
  numberSettingError,
  numberSettingRule,
  parseNumberText,
} from '@evtivity/lib/number-settings';
import {
  COMPANY_IMAGE_KEYS,
  COMPANY_QR_ICON_KEY,
  normalizeCompanyImage,
  normalizeQrCodeIcon,
} from '@evtivity/lib/company-image';
import { BOOLEAN_SETTING_KEYS } from '@evtivity/lib/setting-value-types';
import { checkedTextSetting } from '@evtivity/lib/text-settings';
import { isListPageSizeSettingKey } from '@evtivity/lib/list-page-size';
import { isWebPaymentSettingKey } from '@evtivity/lib/web-payment-settings';
import { R2_REGION, effectiveStorageRegion } from '@evtivity/lib/object-storage-region';
import {
  EINVOICE_FORMATS,
  INVOICE_EINVOICE_DEFAULT_FORMAT_KEY,
  isEInvoiceFormat,
} from '@evtivity/lib/einvoice-countries';
import { invalidateAutochargeCaches } from '../lib/autocharge-invalidation.js';
import { and, eq, like, inArray, ne } from 'drizzle-orm';
import {
  getCurrentLegalVersions,
  db,
  chatbotAiConfigs,
  getReservationSettings,
  isReservationEnabled,
  isSupportEnabled,
  isDriverRfidSelfServiceEnabled,
  clearDriverRfidSelfServiceCache,
  clearCsmsUpdateCheckSettingCache,
  RFID_SELF_SERVICE_SETTING_KEY,
  SESSIONS_AT_ONCE_SETTING_KEY,
  clearSessionsAtOnceCache,
  clearListPageSizeCache,
  clearWebPaymentSettingsCache,
  getListPageSizes,
  STATION_UNITS_SETTING_KEY,
  clearStationUnitsFeatureCache,
  isStationUnitsFeatureEnabled,
  clearLocalControllerSettingCache,
  isLocalControllerEnabled,
  writeStationUnitsSetting,
  isRoamingEnabled,
  isPncEnabled,
  isFleetEnabled,
  isFleetChargingEnabled,
  isGuestChargingEnabled,
  isPortalRegistrationEnabled,
  isAutochargeOffered,
  clearCompanyPortalUrlCache,
  isChatbotAiEnabled,
  isAiInsightsEnabled,
  clearRoamingCache,
  clearSupportCache,
  clearFleetCache,
  clearFleetChargingSettingCache,
  clearVdv463SettingCache,
  clearGuestChargingCache,
  clearGuestVelocityCache,
  parseGuestVelocityLimit,
  GUEST_STARTS_PER_IP_PER_HOUR_KEY,
  GUEST_DECLINES_PER_IP_PER_HOUR_KEY,
  MAX_GUEST_VELOCITY_LIMIT,
  clearAiSettingsCache,
  clearDataPlanValuesCache,
  writeAudit,
  settingAuditLog,
} from '@evtivity/database';
import {
  settings,
  getCompanyCurrency,
  getCompanyPriceDisplay,
  getCompanyTaxBasis,
  getSystemTimezone,
  clearSystemSettingsCache,
  clearStationMessageSettingsCache,
  invalidateReservationSettingsCache,
  clearMobileAppConfigCache,
  clearWebhookSettingsCache,
  WEBHOOK_ALLOWED_PRIVATE_HOSTS_KEY,
  PREPAID_LOW_CREDIT_THRESHOLD_KEY,
  MAX_PREPAID_LOW_CREDIT_THRESHOLD_CENTS,
  parsePrepaidLowCreditThresholdCents,
  clearPrepaidSettingsCache,
  INVOICE_PAYMENT_TERMS_DAYS_KEY,
  MAX_INVOICE_PAYMENT_TERMS_DAYS,
  parseInvoicePaymentTermsDays,
  FLEET_INVOICE_RUN_DAY_KEY,
  MAX_FLEET_INVOICE_RUN_DAY,
  parseFleetInvoiceRunDay,
  clearInvoiceSettingsCache,
  FLEET_CREDIT_RESERVATION_KEY,
  MAX_FLEET_CREDIT_RESERVATION_CENTS,
  parseFleetCreditReservationCents,
  clearFleetCreditSettingsCache,
} from '@evtivity/database';
import { clearPaymentCaches, isPaymentSettingKey } from '../lib/payments.js';
import { stopSiteSimulationsOnLivePayments } from '../lib/site-simulation-payments.js';
import {
  assertPaymentProviderWritable,
  replyIfProviderUpgradePending,
} from '../lib/provider-switch.js';
import {
  assertTemplateAllowed,
  typedSettingValue,
  EMAIL_LAYOUT_TEMPLATE,
  EmailLayoutContentMissingError,
  encryptString,
  WEBHOOK_SIGNING_SECRET_KEY,
  clearNotificationSettingsCache,
  isSupportedCurrency,
  SUPPORTED_CURRENCIES,
  isPriceDisplay,
  PRICE_DISPLAYS,
  isStationMessageLanguage,
  STATION_MESSAGE_LANGUAGES,
  isTaxBasis,
  toIso3166Alpha2,
  isDistanceUnit,
  isUiLanguage,
  SYSTEM_DISTANCE_UNIT_KEY,
  SYSTEM_DRIVER_LANGUAGE_KEY,
  SYSTEM_TIMEZONE_KEY,
  TAX_BASES,
  isChargerPlateColorKey,
  normalizeChargerPlateColor,
  resolveBrandColor,
  resolveChargerPlateColor,
  UI_LANGUAGES,
  isMobileAppSettingKey,
  parseMobileAppSetting,
  MOBILE_APP_URL_SCHEMES_KEY,
  MOBILE_APP_ANDROID_PACKAGES_KEY,
  MOBILE_APP_IOS_APP_IDS_KEY,
  MOBILE_APP_ANDROID_APP_LINKS_KEY,
  parseAllowedPrivateHosts,
  MAX_ALLOWED_PRIVATE_HOSTS,
  validateAiBaseUrl,
  isAiBaseUrlSettingKey,
  isAiSettingKey,
  isAiNumberSettingKey,
  isAiFlagSettingKey,
  AI_MCP_MAX_ALLOWED_ORIGINS,
  normalizeAiSettingValue,
  AI_NUMBER_SETTINGS,
  AI_PROVIDER_IDS,
  aiProviderApiKeySettingKey,
  aiProviderBaseUrlSettingKey,
  AI_EFFORTS,
  AI_SUPPORT_TONES,
  REMOVED_AI_SETTING_KEYS,
  createLogger,
  PDF_LOGO_KEY,
  PDF_FOOTER_KEY,
  MAX_PDF_LOGO_BYTES,
  MAX_PDF_FOOTER_LENGTH,
  MAX_PDF_FOOTER_LINES,
  normalizePdfLogo,
  normalizePdfFooter,
  INVOICE_SELLER_MAX_LENGTHS,
  COMPANY_INVOICE_EMAIL_KEY,
  isInvoiceSellerSettingKey,
  normalizeInvoiceSellerSetting,
  REMOVED_INVOICE_SELLER_SETTING_KEYS,
  COMPANY_EINVOICE_ENDPOINT_ID_KEY,
  COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
  COMPANY_VAT_ID_KEY,
  COMPANY_BIC_KEY,
  COMPANY_IBAN_KEY,
  INVOICE_EPC_QR_ENABLED_KEY,
  INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY,
  INVOICE_PAYMENT_QR_FALLBACK_KEY,
  PAYMENT_QR_FALLBACK_MAX_LENGTH,
  normalizePaymentQrFallback,
  INVOICE_PAYMENT_MAX_LENGTHS,
  isInvoicePaymentSettingKey,
  normalizeInvoicePaymentSetting,
  isDataRetentionSettingKey,
  isDataPlanSettingKey,
  validateDataPlanSetting,
  normalizeMeasurandList,
  UPDATE_CHECK_SETTING_KEY,
  DEFAULT_SMTP_PORT,
} from '@evtivity/lib';
import { LOCAL_CONTROLLER_SETTING_KEY } from '@evtivity/lib/local-controller';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { requestStationMessageRepush } from '@evtivity/services/station-message.service';
import { rescheduleReportSchedules } from '@evtivity/services/report.service';
import {
  STORAGE_PROVIDERS,
  parseStorageAllowedPrivateHosts,
  r2EndpointBucket,
  validateR2Endpoint,
  validateStorageEndpoint,
} from '@evtivity/services/storage';
import { factorProof } from '../lib/mfa-factor-proof.js';
import {
  isApiKeyRequest,
  requireSessionProof,
  SESSION_PROOF_ERROR_CODES,
  sessionProofErrorFields,
} from '../lib/session-proof.js';

/** The SVG drawn in the center of station QR codes. */
const QR_CODE_ICON_KEY = COMPANY_QR_ICON_KEY;

/**
 * The settings GET /v1/portal/branding returns to anyone: what the portal,
 * the CSMS sign-in page and the mobile app show. Invoice seller, bank, tax
 * and e-invoice settings are left out, also a company.* key added later.
 */
export const PUBLIC_BRANDING_KEYS = [
  'company.name',
  'company.logo',
  'company.favicon',
  'company.theme',
  'company.themeColor',
  'company.ogImage',
  'company.metaDescription',
  'company.metaKeywords',
  'company.contactEmail',
  'company.supportEmail',
  'company.supportPhone',
  'company.street',
  'company.city',
  'company.state',
  'company.zip',
  'company.country',
  'company.portalUrl',
  'company.chargerColorAc',
  'company.chargerColorDc',
  'marketing.gtagCsms',
  'marketing.gtagPortal',
  QR_CODE_ICON_KEY,
] as const;
const PUBLIC_BRANDING_KEY_SET = new Set<string>(PUBLIC_BRANDING_KEYS);

const NOTIFICATION_SETTINGS_KEY_PREFIXES = ['smtp.', 'twilio.', 'email.', 'company.'];
const NOTIFICATION_SETTINGS_EXACT_KEYS = new Set(['system.timezone']);

function affectsNotificationSettings(key: string): boolean {
  if (NOTIFICATION_SETTINGS_EXACT_KEYS.has(key)) return true;
  return NOTIFICATION_SETTINGS_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

const logger = createLogger('settings');

// The bus depot interface switch: this process reads it again, and every API
// process clears its cached value and closes its depot connections when it is
// off (the kill switch; each connection also rechecks it before each request).
function announceVdv463Switch(): void {
  clearVdv463SettingCache();
  void getPubSub()
    .publish(DEPOT_SYSTEM_CHANGED_CHANNEL, JSON.stringify({ all: true }))
    .catch((err: unknown) => {
      logger.warn({ err }, 'Depot interface switch not published, connections recheck it');
    });
}

// The driver RFID self-service switch: this process clears its cached value,
// and every other API process clears its own at once (cache_invalidate kind
// rfid_self_service), so a switch to off holds everywhere without the 60 s
// TTL. A lost publish leaves the TTL as the fallback.
function announceRfidSelfServiceSwitch(): void {
  clearDriverRfidSelfServiceCache();
  void getPubSub()
    .publish('cache_invalidate', JSON.stringify({ kind: 'rfid_self_service' }))
    .catch((err: unknown) => {
      logger.warn({ err }, 'RFID self-service switch not published, peers refresh within 60s');
    });
}

// How many sessions an RFID card may run at once: this process clears its
// cached value, and every API and OCPP process clears its own at once
// (cache_invalidate kind sessions_at_once). A lost publish leaves the 60 s TTL.
function announceSessionsAtOnceChange(): void {
  clearSessionsAtOnceCache();
  void getPubSub()
    .publish('cache_invalidate', JSON.stringify({ kind: 'sessions_at_once' }))
    .catch((err: unknown) => {
      logger.warn({ err }, 'Sessions at once change not published, peers refresh within 60s');
    });
}

// An AI setting: this process clears its cached AI settings, and every other API
// process and the worker (driver support, insights) drop theirs at once
// (cache_invalidate kind ai_settings), so a surface turned on answers its first
// case. A lost publish leaves the 60 s TTL as the fallback.
function announceAiSettingsChange(): void {
  clearAiSettingsCache();
  void getPubSub()
    .publish('cache_invalidate', JSON.stringify({ kind: 'ai_settings' }))
    .catch((err: unknown) => {
      logger.warn({ err }, 'AI settings change not published, peers refresh within 60s');
    });
}

// The Enable Station Units switch: every API process drops its cached value
// at once (cache_invalidate kind station_units), the TTL is the fallback.
function announceStationUnitsSwitch(): void {
  clearStationUnitsFeatureCache();
  void getPubSub()
    .publish('cache_invalidate', JSON.stringify({ kind: 'station_units' }))
    .catch((err: unknown) => {
      logger.warn({ err }, 'Station units switch not published, peers refresh within 60s');
    });
}

// The Local Controllers switch: every API and OCPP process drops its cached value
// at once (cache_invalidate kind local_controller); the worker takes it within the
// 60 s TTL.
function announceLocalControllerSwitch(): void {
  clearLocalControllerSettingCache();
  void getPubSub()
    .publish('cache_invalidate', JSON.stringify({ kind: 'local_controller' }))
    .catch((err: unknown) => {
      logger.warn({ err }, 'Local controller switch not published, peers refresh within 60s');
    });
}

function stationUnitsInUseError(stationCount: number): {
  error: string;
  code: string;
  stationCount: number;
} {
  return {
    error:
      'Stations still use units: turn off Uses Station Units on every station before turning off Enable Station Units',
    code: 'STATION_UNITS_FEATURE_IN_USE',
    stationCount,
  };
}

async function invalidateNotificationSettings(): Promise<void> {
  clearNotificationSettingsCache();
  try {
    await getPubSub().publish(
      'cache_invalidate',
      JSON.stringify({ kind: 'notification_settings' }),
    );
  } catch (err) {
    logger.warn(
      { err },
      'Notification settings invalidation publish failed, peers refresh within 60s',
    );
  }
}
import { saveCheckedSettings, type SettingWrite } from '../lib/checked-settings.js';
import { parseZodRequest, refuseUnmeantFields, zodSchema } from '../lib/zod-schema.js';
import { DEPOT_SYSTEM_CHANGED_CHANNEL } from '../lib/depot-system-channel.js';
import { successResponse, itemResponse, errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { clearObjectStorageCache, getObjectStorage } from '../services/storage.service.js';
import { legalTemplateFor } from '@evtivity/lib/legal-default-content';
import {
  legalDocumentKeyFromPath,
  legalNameFor,
  legalTextFor,
} from '@evtivity/lib/legal-documents';
import { authorize } from '../middleware/rbac.js';
import {
  requireSettingKeyWritePermission,
  settingKeyReadFilter,
} from '../lib/setting-key-permissions.js';
import {
  isOperationalSettingKey,
  normalizeOperationalSetting,
  operationalSettingError,
} from '../lib/operational-settings.js';
import { isAllSiteUser, requireAllSiteAccess } from '../lib/site-access.js';
import { config as apiConfig } from '../lib/config.js';
import { portalUrl } from '../lib/portal-url.js';
import { AI_SYSTEM_PROMPT_MAX_LENGTH } from '@evtivity/lib/ai-config';
import { storedSystemPrompt } from '../services/ai/engine/prompt-defaults.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { publishOcpiTariffSettingChange } from '../lib/ocpi-tariff-push.js';
import { readDriverAiAvailability } from '../lib/driver-ai-availability.js';
import { anySimProviderEnabled, isSimFeatureOn, readSimSettings } from '../lib/sim.js';
import { DRIVER_AI_NOTICE_VERSION } from '@evtivity/lib/driver-ai';
import {
  encryptForWrite,
  isEncryptedAtRest,
  isServerManagedSetting,
  readSettingsWithSecretFlags,
  settingItemForReply,
  storedSecretDecrypts,
} from '../lib/settings-crypto.js';

const settingParams = z.object({
  key: z.string().min(1).describe('Setting key'),
});

const updateSettingBody = z.object({
  value: z.unknown().optional(),
  proof: factorProof
    .optional()
    .describe(
      'Fresh proof of the account, required from a signed-in session (not from an API key) when the value changes an AI provider base URL (ai.<provider>.baseUrl) or the origin of the Company Portal URL (company.portalUrl): a factor it holds, else its password',
    ),
});

const COMPANY_CURRENCY_KEY = 'company.currency';
const COMPANY_PRICE_DISPLAY_KEY = 'company.priceDisplay';
const STATION_MESSAGE_LANGUAGE_KEY = 'stationMessage.language';
const COMPANY_TAX_BASIS_KEY = 'company.taxBasis';
const COMPANY_COUNTRY_KEY = 'company.country';

// Keys read through the cached getters in @evtivity/database system-settings.
function isCachedSystemSetting(key: string): boolean {
  return (
    key === COMPANY_CURRENCY_KEY ||
    key === 'company.name' ||
    key === 'company.supportPhone' ||
    key === COMPANY_PRICE_DISPLAY_KEY ||
    key === COMPANY_TAX_BASIS_KEY ||
    key === COMPANY_COUNTRY_KEY ||
    key === COMPANY_WEEK_START_KEY ||
    key === INVOICE_EPC_QR_ENABLED_KEY ||
    key === SYSTEM_TIMEZONE_KEY ||
    key === SYSTEM_DISTANCE_UNIT_KEY ||
    key === SYSTEM_DRIVER_LANGUAGE_KEY ||
    isInvoicePaymentSettingKey(key)
  );
}

/**
 * Validates and normalizes values for keys with a constrained format. Returns
 * null when the value is invalid.
 */
/**
 * A setting value as a save would store it, or null when a save would refuse
 * it. The invoice preview applies unsaved form values through it.
 */
export function normalizeSettingForPreview(key: string, value: unknown): { value: unknown } | null {
  return normalizeSettingValue(key, value);
}

function normalizeSettingValue(key: string, value: unknown): { value: unknown } | null {
  if (isServerManagedSetting(key) || isDedicatedRouteSetting(key)) return null;
  if (isStorageSettingKey(key) || isMailServerSettingKey(key)) return null;
  // Data plan values (Settings > Integrations & Features > OCPP): ranges and
  // known measurands, the checks the Helm chart applies too.
  if (isDataPlanSettingKey(key)) {
    if (validateDataPlanSetting(key, value) != null) return null;
    // A measurand list is stored with each item trimmed, as the station gets it.
    return { value: typeof value === 'string' ? normalizeMeasurandList(value) : value };
  }
  if (isAiBaseUrlSettingKey(key)) {
    // A mock provider on localhost is allowed in development only.
    const url = validateAiBaseUrl(value, {
      allowPrivateHosts: apiConfig.NODE_ENV === 'development',
    });
    return url != null ? { value: url } : null;
  }
  const ai = normalizeAiSettingValue(key, value);
  if (ai !== undefined) return ai;
  // A saved but unchanged built-in prompt is stored empty, so the surface
  // keeps following the built-in prompt and its later improvements.
  const promptSurface = SYSTEM_PROMPT_SURFACES.get(key);
  if (promptSurface != null && typeof value === 'string') {
    // Counted on the text as typed, like the field of the page.
    if (value.length > AI_SYSTEM_PROMPT_MAX_LENGTH) return null;
    return { value: storedSystemPrompt(promptSurface, value) };
  }
  if (key === COMPANY_PRICE_DISPLAY_KEY) return isPriceDisplay(value) ? { value } : null;
  if (key === EMAIL_WRAPPER_TEMPLATE_KEY) return emailLayoutError(value) == null ? { value } : null;
  if (key === STATION_MESSAGE_LANGUAGE_KEY) {
    return isStationMessageLanguage(value) ? { value } : null;
  }
  if (key === COMPANY_TAX_BASIS_KEY) return isTaxBasis(value) ? { value } : null;
  // The company country is stored as its ISO 3166-1 alpha-2 code (a name is converted).
  if (key === COMPANY_COUNTRY_KEY) {
    if (typeof value !== 'string') return null;
    if (value.trim() === '') return { value: '' };
    const code = toIso3166Alpha2(value);
    return code != null ? { value: code } : null;
  }
  if (key === COMPANY_WEEK_START_KEY) return isWeekStart(value) ? { value } : null;
  // The portal address every portal link is built from; empty falls back to PORTAL_URL.
  if (key === COMPANY_PORTAL_URL_KEY) {
    const url = normalizePortalUrl(value, { httpsOnly: apiConfig.NODE_ENV === 'production' });
    return url != null ? { value: url } : null;
  }
  // The defaults of new drivers (Settings > Company).
  if (key === SYSTEM_TIMEZONE_KEY) {
    const zone = typeof value === 'string' ? currentTimezone(value) : null;
    return zone != null ? { value: zone } : null;
  }
  if (key === SYSTEM_DISTANCE_UNIT_KEY) return isDistanceUnit(value) ? { value } : null;
  if (key === SYSTEM_DRIVER_LANGUAGE_KEY) return isUiLanguage(value) ? { value } : null;
  if (isChargerPlateColorKey(key)) {
    const color = normalizeChargerPlateColor(value);
    return color != null ? { value: color } : null;
  }
  if (isMobileAppSettingKey(key)) {
    const list = parseMobileAppSetting(key, value);
    return list != null ? { value: list } : null;
  }
  if (key === WEBHOOK_ALLOWED_PRIVATE_HOSTS_KEY) {
    const hosts = parseAllowedPrivateHosts(value);
    return hosts != null ? { value: hosts } : null;
  }
  if (key === GUEST_STARTS_PER_IP_PER_HOUR_KEY || key === GUEST_DECLINES_PER_IP_PER_HOUR_KEY) {
    const limit = parseGuestVelocityLimit(value);
    return limit != null ? { value: limit } : null;
  }
  if (key === PREPAID_LOW_CREDIT_THRESHOLD_KEY) {
    const cents = parsePrepaidLowCreditThresholdCents(value);
    return cents != null ? { value: cents } : null;
  }
  if (key === INVOICE_PAYMENT_TERMS_DAYS_KEY) {
    const days = parseInvoicePaymentTermsDays(value);
    return days != null ? { value: days } : null;
  }
  if (key === FLEET_CREDIT_RESERVATION_KEY) {
    const cents = parseFleetCreditReservationCents(value);
    return cents != null ? { value: cents } : null;
  }
  if (key === FLEET_INVOICE_RUN_DAY_KEY) {
    const day = parseFleetInvoiceRunDay(value);
    return day != null ? { value: day } : null;
  }
  if (COMPANY_IMAGE_KEYS.has(key)) {
    const image = normalizeCompanyImage(value);
    return image != null ? { value: image } : null;
  }
  if (key === QR_CODE_ICON_KEY) {
    const icon = normalizeQrCodeIcon(value);
    return icon != null ? { value: icon } : null;
  }
  if (key === PDF_LOGO_KEY) {
    // An SVG is stored sanitized: no scripts, no references outside the file.
    const logo = normalizePdfLogo(value);
    return logo != null ? { value: logo } : null;
  }
  if (key === PDF_FOOTER_KEY) {
    const footer = normalizePdfFooter(value);
    return footer != null ? { value: footer } : null;
  }
  if (Object.hasOwn(REMOVED_INVOICE_SELLER_SETTING_KEYS, key)) return null;
  if (isInvoiceSellerSettingKey(key)) {
    const seller = normalizeInvoiceSellerSetting(key, value);
    return seller != null ? { value: seller } : null;
  }
  if (isInvoicePaymentSettingKey(key)) {
    const bank = normalizeInvoicePaymentSetting(key, value);
    return bank != null ? { value: bank } : null;
  }
  if (isOperationalSettingKey(key)) return normalizeOperationalSetting(key, value);
  if (key === INVOICE_EPC_QR_ENABLED_KEY) return typeof value === 'boolean' ? { value } : null;
  if (key === INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY) {
    return typeof value === 'boolean' ? { value } : null;
  }
  if (key === INVOICE_EINVOICE_DEFAULT_FORMAT_KEY) {
    return value === '' || isEInvoiceFormat(value) ? { value } : null;
  }
  if (key === INVOICE_PAYMENT_QR_FALLBACK_KEY) {
    const fallback = normalizePaymentQrFallback(value);
    return fallback != null ? { value: fallback } : null;
  }
  // A security control: a stored string would read as off, so only a boolean saves.
  if (key === RFID_SELF_SERVICE_SETTING_KEY) return typeof value === 'boolean' ? { value } : null;
  // Decides how many sessions a card may start: a whole number from 1 to 100 only.
  if (key === SESSIONS_AT_ONCE_SETTING_KEY) return isSessionsAtOnceValue(value) ? { value } : null;
  // Off is refused while stations use units, so only a boolean saves.
  if (key === STATION_UNITS_SETTING_KEY) return typeof value === 'boolean' ? { value } : null;
  // The update check off switch: only false turns it off, so only a boolean saves.
  if (key === UPDATE_CHECK_SETTING_KEY) return typeof value === 'boolean' ? { value } : null;
  // Only true turns Local Controllers on, so only a boolean saves.
  if (key === LOCAL_CONTROLLER_SETTING_KEY) return typeof value === 'boolean' ? { value } : null;
  // A number is stored as sent or refused, never emptied, rounded or moved into its range.
  const rule = numberSettingRule(key);
  if (rule != null) {
    const typed = typedSettingValue(key, value);
    const problem = numberProblem(rule, typeof typed === 'string' ? parseNumberText(typed) : typed);
    return problem == null ? { value: typed } : null;
  }
  const text = checkedTextSetting(key);
  if (text != null) {
    const trimmed = typeof value === 'string' ? value.trim() : null;
    return trimmed != null && text.valid(trimmed) ? { value: trimmed } : null;
  }
  // The readers accept the setting's own type only: "true" for a switch is stored as true.
  if (key !== COMPANY_CURRENCY_KEY) {
    const typed = typedSettingValue(key, value);
    return BOOLEAN_SETTING_KEYS.has(key) && typeof typed !== 'boolean' ? null : { value: typed };
  }
  const code = typeof value === 'string' ? value.trim().toUpperCase() : value;
  return isSupportedCurrency(code) ? { value: code } : null;
}

/** The system prompt setting of each AI surface. */
const SYSTEM_PROMPT_SURFACES = new Map<string, 'chatbot' | 'support' | 'ops' | 'driver'>([
  ['chatbotAi.systemPrompt', 'chatbot'],
  ['supportAi.systemPrompt', 'support'],
  ['opsAi.systemPrompt', 'ops'],
  ['driverAi.systemPrompt', 'driver'],
]);

const invalidCurrencyError = {
  error: `company.currency must be one of: ${SUPPORTED_CURRENCIES.join(', ')}`,
  code: 'VALIDATION_ERROR',
};

const EMAIL_WRAPPER_TEMPLATE_KEY = 'email.wrapperTemplate';

/**
 * The email layout wraps every HTML email. It saves only when it sends: plain
 * variables and if/unless blocks, no raw variable but `{{{content}}}`, the
 * rendered body, and that one outside of every block. Empty restores the
 * built-in layout. Returns the refusal, or null for a layout that may be stored.
 */
function emailLayoutError(value: unknown): { error: string; code: string } | null {
  if (value === '') return null;
  try {
    if (typeof value !== 'string') return invalidEmailWrapperError;
    assertTemplateAllowed(value, EMAIL_LAYOUT_TEMPLATE);
    return null;
  } catch (err) {
    // An invalid layout is operator input, the caller answers 400.
    return err instanceof EmailLayoutContentMissingError
      ? { error: err.message, code: ERROR_CODES.EMAIL_LAYOUT_CONTENT_MISSING }
      : invalidEmailWrapperError;
  }
}

const invalidEmailWrapperError = {
  error:
    'email.wrapperTemplate must be a valid layout: plain variables, if and unless blocks, and no raw variable except {{{content}}}',
  code: 'VALIDATION_ERROR',
};

const invalidPriceDisplayError = {
  error: `company.priceDisplay must be one of: ${PRICE_DISPLAYS.join(', ')}`,
  code: 'VALIDATION_ERROR',
};

const invalidStationMessageLanguageError = {
  error: `stationMessage.language must be one of: ${STATION_MESSAGE_LANGUAGES.join(', ')}`,
  code: 'VALIDATION_ERROR',
};

const invalidTaxBasisError = {
  error: `company.taxBasis must be one of: ${TAX_BASES.join(', ')}`,
  code: 'VALIDATION_ERROR',
};

const invalidMobileAppSchemesError = {
  error:
    'mobile.app.urlSchemes must be an array of custom URL schemes (letters, digits, + - .; not http, https or adyencheckout)',
  code: 'VALIDATION_ERROR',
};

const invalidMobileAppPackagesError = {
  error: 'mobile.app.androidPackageNames must be an array of Android application ids',
  code: 'VALIDATION_ERROR',
};

const invalidMobileAppIosAppIdsError = {
  error:
    'mobile.app.iosAppIds must be an array of iOS app ids: the 10 character Apple team id, a dot and the bundle id (ABCDE12345.com.example.app)',
  code: 'VALIDATION_ERROR',
};

const invalidMobileAppAndroidLinksError = {
  error:
    'mobile.app.androidAppLinks must be an array of { packageName, sha256CertFingerprints } with an Android application id and at least one SHA-256 certificate fingerprint (32 hex bytes separated by colons), one entry per package',
  code: 'VALIDATION_ERROR',
};

/**
 * The storage provider and the endpoint it connects to, with the private hosts
 * it may reach, as read when no row is stored. They decide where the storage
 * credentials go; PUT /v1/settings/s3 compares a change with them.
 */
const STORAGE_ENDPOINT_SETTING_DEFAULTS: Readonly<Record<string, unknown>> = {
  's3.provider': 's3',
  's3.endpoint': '',
  's3.forcePathStyle': false,
  's3.allowedPrivateHosts': [],
};
/**
 * Every storage setting (`s3.*`) is read and written only through
 * /v1/settings/s3 (its fresh proof, the API key refusal and the R2 bucket
 * check): the generic `/v1/settings/:key` routes refuse to read, write or
 * delete one. The bulk `GET /v1/settings`
 * still lists them for the CSMS storage card.
 */
export function isStorageSettingKey(key: string): boolean {
  return key.startsWith('s3.');
}

const storageSettingError = {
  error: 'Storage settings are read and written through /v1/settings/s3',
  code: 'VALIDATION_ERROR',
};

/**
 * Every mail server setting (`smtp.*`) is written only through
 * PUT /v1/settings/smtp (its fresh proof and API key refusal when the host or
 * port changes, and a stored password that never follows a new host): the
 * generic `/v1/settings/:key` routes refuse to read, write or delete one.
 * The bulk `GET /v1/settings` still lists
 * them for the CSMS email card.
 */
export function isMailServerSettingKey(key: string): boolean {
  return key.startsWith('smtp.');
}

const mailServerSettingError = {
  error: 'Mail server settings are written through /v1/settings/smtp',
  code: 'VALIDATION_ERROR',
};

const invalidWebhookAllowedHostsError = {
  error: `${WEBHOOK_ALLOWED_PRIVATE_HOSTS_KEY} must be an array of at most ${String(MAX_ALLOWED_PRIVATE_HOSTS)} hostnames or IP addresses without scheme or port`,
  code: 'VALIDATION_ERROR',
};

function invalidGuestVelocityLimitError(key: string): { error: string; code: string } {
  return {
    error: `${key} must be a whole number from 0 (no limit) to ${String(MAX_GUEST_VELOCITY_LIMIT)}`,
    code: 'VALIDATION_ERROR',
  };
}

const invalidPrepaidLowCreditThresholdError = {
  error: `${PREPAID_LOW_CREDIT_THRESHOLD_KEY} must be a whole number of cents from 0 to ${String(MAX_PREPAID_LOW_CREDIT_THRESHOLD_CENTS)}`,
  code: 'VALIDATION_ERROR',
};

const invalidInvoicePaymentTermsError = {
  error: `${INVOICE_PAYMENT_TERMS_DAYS_KEY} must be a whole number of days from 0 to ${String(MAX_INVOICE_PAYMENT_TERMS_DAYS)}`,
  code: 'VALIDATION_ERROR',
};

const invalidFleetCreditReservationError = {
  error: `${FLEET_CREDIT_RESERVATION_KEY} must be a whole number of cents from 1 to ${String(MAX_FLEET_CREDIT_RESERVATION_CENTS)}`,
  code: 'VALIDATION_ERROR',
};

const invalidPdfLogoError = {
  error: `${PDF_LOGO_KEY} must be an empty string (the default logo) or a PNG or SVG data URI of at most ${String(MAX_PDF_LOGO_BYTES / 1024)} KB`,
  code: 'VALIDATION_ERROR',
};

const invalidPdfFooterError = {
  error: `${PDF_FOOTER_KEY} must be plain text of at most ${String(MAX_PDF_FOOTER_LENGTH)} characters and ${String(MAX_PDF_FOOTER_LINES)} lines`,
  code: 'VALIDATION_ERROR',
};

function invalidInvoicePaymentError(key: keyof typeof INVOICE_PAYMENT_MAX_LENGTHS): {
  error: string;
  code: string;
} {
  if (key === COMPANY_IBAN_KEY) {
    return {
      error: `${key} must be empty or a valid IBAN (ISO 13616 format and checksum)`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (key === COMPANY_BIC_KEY) {
    return {
      error: `${key} must be empty or a BIC of 8 or 11 letters and digits`,
      code: 'VALIDATION_ERROR',
    };
  }
  return {
    error: `${key} must be one line of text of at most ${String(INVOICE_PAYMENT_MAX_LENGTHS[key])} characters`,
    code: 'VALIDATION_ERROR',
  };
}

function invalidInvoiceSellerError(key: keyof typeof INVOICE_SELLER_MAX_LENGTHS): {
  error: string;
  code: string;
} {
  const max = String(INVOICE_SELLER_MAX_LENGTHS[key]);
  if (key === COMPANY_VAT_ID_KEY) {
    return {
      error: `${key} must be empty or a VAT ID: two letters of the country, then 2 to 14 letters or digits`,
      code: 'VALIDATION_ERROR',
    };
  }
  const email = key === COMPANY_INVOICE_EMAIL_KEY ? ', empty or an email address' : '';
  return {
    error: `${key} must be one line of text of at most ${max} characters${email}`,
    code: 'VALIDATION_ERROR',
  };
}

const invalidFleetInvoiceRunDayError = {
  error: `${FLEET_INVOICE_RUN_DAY_KEY} must be a whole day of the month from 1 to ${String(MAX_FLEET_INVOICE_RUN_DAY)}`,
  code: 'VALIDATION_ERROR',
};

const serverManagedSettingError = {
  error: 'This setting is managed by the CSMS and cannot be written directly',
  code: 'VALIDATION_ERROR',
};

/**
 * SSO and security settings decide who signs in and how. Only their own routes
 * write and return them (`/v1/sso/settings`, `/v1/security/*`: the
 * settings.security permissions and all-site access), never the generic ones.
 * The SIM and data retention settings have their own routes too, which check
 * each value's range (`/v1/settings/sim-providers`, `/v1/settings/data-retention`),
 * and so does the AI insights scope, whose change closes the insights of
 * what leaves it (`/v1/settings/ai/insights-scope`). The payment terminal
 * account (`paymentTerminals.*`) is read and written only through
 * `/v1/settings/payment-terminals`, which takes the fresh proof, refuses an
 * API key and keeps the unverified ID TECH adapter off. The Plug and Charge
 * settings (`pnc.*`) only through `/v1/pnc/settings`, which needs
 * `settings.integrations:write` and clears the stored Hubject client secret on
 * a URL change (security case 761). The legal texts
 * (`content.*`, moved into versions in v0.1.53) are published through
 * `/v1/legal-documents`.
 */
export function isDedicatedRouteSetting(key: string): boolean {
  return (
    key.startsWith('sso.') ||
    key.startsWith('security.') ||
    key.startsWith('sim.') ||
    key.startsWith('paymentTerminals.') ||
    key.startsWith('pnc.') ||
    key.startsWith('content.') ||
    isDataRetentionSettingKey(key) ||
    key === AI_INSIGHT_SCOPE_SETTING_KEY
  );
}

const dedicatedRouteSettingError = {
  error:
    'This setting is written through /v1/sso/settings, /v1/security/*, /v1/settings/sim-providers, /v1/settings/payment-terminals, /v1/pnc/settings, /v1/settings/data-retention, /v1/settings/ai/insights-scope or /v1/legal-documents',
  code: 'VALIDATION_ERROR',
};

/**
 * The keys a site-restricted user may read through the generic routes: the
 * general payment settings the CSMS shows it read-only (Settings > Payments,
 * PrepaidSettings and InvoiceSettings). They are company-wide, so writing
 * them, like reading or writing every other key, needs access to every site
 * and answers a restricted user 404 SETTING_NOT_FOUND (features/site-access-control.md). Never
 * add an `*Enc`,
 * `payments.*`, `company.*`, `smtp.*`, `twilio.*`, `s3.*`, `sso.*` or
 * `security.*` key.
 */
export const SITE_RESTRICTED_SETTING_KEYS: ReadonlySet<string> = new Set([
  PREPAID_LOW_CREDIT_THRESHOLD_KEY,
  INVOICE_PAYMENT_TERMS_DAYS_KEY,
  FLEET_INVOICE_RUN_DAY_KEY,
]);

const settingNotFound = { error: 'Setting not found', code: 'SETTING_NOT_FOUND' } as const;

/** Whether the request may read this key through the generic routes. */
async function mayReadSettingKey(request: FastifyRequest, key: string): Promise<boolean> {
  if (SITE_RESTRICTED_SETTING_KEYS.has(key)) return true;
  const { userId } = request.user as { userId: string };
  return isAllSiteUser(userId);
}

function invalidAiSettingError(key: string): { error: string; code: string } | null {
  if (isAiBaseUrlSettingKey(key)) {
    return {
      error: `${key} must be empty or an https URL without credentials, query or fragment on a public host`,
      code: 'AI_BASE_URL_INVALID',
    };
  }
  const replacement = REMOVED_AI_SETTING_KEYS[key];
  if (replacement !== undefined) {
    return { error: `${key} was removed, use ${replacement}`, code: 'VALIDATION_ERROR' };
  }
  if (isAiNumberSettingKey(key)) {
    const { min, max } = AI_NUMBER_SETTINGS[key];
    return {
      error: `${key} must be a whole number from ${String(min)} to ${String(max)}`,
      code: 'VALIDATION_ERROR',
    };
  }
  const allowed: Record<string, readonly string[]> = {
    'chatbotAi.provider': ['', ...AI_PROVIDER_IDS],
    'supportAi.provider': ['', ...AI_PROVIDER_IDS],
    'chatbotAi.effort': AI_EFFORTS,
    'supportAi.effort': AI_EFFORTS,
    'supportAi.tone': AI_SUPPORT_TONES,
    'opsAi.provider': ['', ...AI_PROVIDER_IDS],
    'opsAi.effort': AI_EFFORTS,
    'driverAi.provider': ['', ...AI_PROVIDER_IDS],
    'driverAi.effort': AI_EFFORTS,
    'aiInsights.primaryLanguage': UI_LANGUAGES,
  };
  const values = allowed[key];
  if (values !== undefined) {
    const list = values.map((v) => (v === '' ? '(empty)' : v)).join(', ');
    return { error: `${key} must be one of: ${list}`, code: 'VALIDATION_ERROR' };
  }
  if (key === 'chatbotAi.enabled' || key === 'supportAi.enabled' || isAiFlagSettingKey(key)) {
    return { error: `${key} must be true or false`, code: 'VALIDATION_ERROR' };
  }
  if (SYSTEM_PROMPT_SURFACES.has(key)) {
    return {
      error: `${key} must be a text of at most ${String(AI_SYSTEM_PROMPT_MAX_LENGTH)} characters`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (key === 'ai.mcp.allowedOrigins') {
    return {
      error: `${key} must be a list of at most ${String(AI_MCP_MAX_ALLOWED_ORIGINS)} http(s) origins without a path`,
      code: 'VALIDATION_ERROR',
    };
  }
  return null;
}

function invalidSettingError(key: string, value?: unknown): { error: string; code: string } {
  if (isServerManagedSetting(key)) return serverManagedSettingError;
  if (isDedicatedRouteSetting(key)) return dedicatedRouteSettingError;
  if (isDataPlanSettingKey(key)) {
    return {
      error: validateDataPlanSetting(key, value) ?? `${key} has an invalid value`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (isStorageSettingKey(key)) return storageSettingError;
  if (isMailServerSettingKey(key)) return mailServerSettingError;
  const aiError = invalidAiSettingError(key);
  if (aiError != null) return aiError;
  if (key === WEBHOOK_ALLOWED_PRIVATE_HOSTS_KEY) return invalidWebhookAllowedHostsError;
  if (key === GUEST_STARTS_PER_IP_PER_HOUR_KEY || key === GUEST_DECLINES_PER_IP_PER_HOUR_KEY) {
    return invalidGuestVelocityLimitError(key);
  }
  if (key === PREPAID_LOW_CREDIT_THRESHOLD_KEY) return invalidPrepaidLowCreditThresholdError;
  if (key === INVOICE_PAYMENT_TERMS_DAYS_KEY) return invalidInvoicePaymentTermsError;
  if (key === FLEET_CREDIT_RESERVATION_KEY) return invalidFleetCreditReservationError;
  if (key === FLEET_INVOICE_RUN_DAY_KEY) return invalidFleetInvoiceRunDayError;
  if (COMPANY_IMAGE_KEYS.has(key)) {
    return {
      error: `${key} must be empty (the default), an https web address, or a data URI of a PNG, JPEG, WebP, GIF, ICO or SVG picture of at most ${String(MAX_PDF_LOGO_BYTES / 1024)} KB`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (key === QR_CODE_ICON_KEY) {
    return {
      error: `${key} must be empty or an SVG drawing of at most ${String(MAX_PDF_LOGO_BYTES / 1024)} KB`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (key === PDF_LOGO_KEY) return invalidPdfLogoError;
  if (key === PDF_FOOTER_KEY) return invalidPdfFooterError;
  if (Object.hasOwn(REMOVED_INVOICE_SELLER_SETTING_KEYS, key)) {
    return {
      error: `${key} was removed, use ${String(REMOVED_INVOICE_SELLER_SETTING_KEYS[key])}`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (isInvoiceSellerSettingKey(key)) return invalidInvoiceSellerError(key);
  if (isInvoicePaymentSettingKey(key)) return invalidInvoicePaymentError(key);
  if (key === INVOICE_EINVOICE_DEFAULT_FORMAT_KEY) {
    return {
      error: `${key} must be empty (no e-invoice) or one of ${EINVOICE_FORMATS.join(', ')}`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (key === INVOICE_PAYMENT_QR_FALLBACK_KEY) {
    return {
      error: `${key} must be one line of text or an https:// URL of at most ${String(PAYMENT_QR_FALLBACK_MAX_LENGTH)} characters with the variables {invoiceNumber}, {amount} and {currency} only`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (key === SESSIONS_AT_ONCE_SETTING_KEY) {
    return { error: `${key} must be a whole number from 1 to 100`, code: 'VALIDATION_ERROR' };
  }
  if (
    key === INVOICE_EPC_QR_ENABLED_KEY ||
    key === INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY ||
    key === RFID_SELF_SERVICE_SETTING_KEY ||
    key === STATION_UNITS_SETTING_KEY ||
    key === UPDATE_CHECK_SETTING_KEY ||
    key === LOCAL_CONTROLLER_SETTING_KEY
  ) {
    return { error: `${key} must be true or false`, code: 'VALIDATION_ERROR' };
  }
  if (isOperationalSettingKey(key)) {
    return { error: operationalSettingError(key), code: 'VALIDATION_ERROR' };
  }
  const rule = numberSettingRule(key);
  if (rule != null) return { error: numberSettingError(key, rule), code: 'VALIDATION_ERROR' };
  const text = checkedTextSetting(key);
  if (text != null) return { error: `${key} must be ${text.form}`, code: 'VALIDATION_ERROR' };
  if (BOOLEAN_SETTING_KEYS.has(key)) {
    return { error: `${key} must be true or false`, code: 'VALIDATION_ERROR' };
  }
  if (key === MOBILE_APP_URL_SCHEMES_KEY) return invalidMobileAppSchemesError;
  if (key === MOBILE_APP_ANDROID_PACKAGES_KEY) return invalidMobileAppPackagesError;
  if (key === MOBILE_APP_IOS_APP_IDS_KEY) return invalidMobileAppIosAppIdsError;
  if (key === MOBILE_APP_ANDROID_APP_LINKS_KEY) return invalidMobileAppAndroidLinksError;
  if (key === COMPANY_PRICE_DISPLAY_KEY) return invalidPriceDisplayError;
  if (key === EMAIL_WRAPPER_TEMPLATE_KEY) {
    return emailLayoutError(value) ?? invalidEmailWrapperError;
  }
  if (key === COMPANY_TAX_BASIS_KEY) return invalidTaxBasisError;
  if (key === COMPANY_COUNTRY_KEY) {
    return {
      error: `${key} must be empty or a country: an ISO 3166-1 code or a country name`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (key === COMPANY_WEEK_START_KEY) {
    return { error: `${key} must be one of: ${WEEK_STARTS.join(', ')}`, code: 'VALIDATION_ERROR' };
  }
  if (key === COMPANY_PORTAL_URL_KEY) {
    return {
      error:
        apiConfig.NODE_ENV === 'production'
          ? `${key} must be empty or an absolute https URL (origin, optionally with a path) without a query or fragment; http only on localhost, 127.0.0.1 or ::1`
          : `${key} must be empty or an absolute http or https URL (origin, optionally with a path) without a query or fragment`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (isChargerPlateColorKey(key)) {
    return { error: `${key} must be empty or a #rrggbb hex color`, code: 'VALIDATION_ERROR' };
  }
  if (key === STATION_MESSAGE_LANGUAGE_KEY) return invalidStationMessageLanguageError;
  if (key === SYSTEM_TIMEZONE_KEY) {
    return { error: `${key} must be an IANA time zone`, code: 'VALIDATION_ERROR' };
  }
  if (key === SYSTEM_DISTANCE_UNIT_KEY) {
    return { error: `${key} must be miles or km`, code: 'VALIDATION_ERROR' };
  }
  if (key === SYSTEM_DRIVER_LANGUAGE_KEY) {
    return { error: `${key} must be one of: ${UI_LANGUAGES.join(', ')}`, code: 'VALIDATION_ERROR' };
  }
  return invalidCurrencyError;
}

// Settings that change what station screens show. A changed value re-renders
// them (requestStationMessageRepush); unchanged content is not resent.
const STATION_MESSAGE_RENDER_KEYS = new Set([
  'stationMessage.enabled',
  'stationMessage.pricingFormat',
  'stationMessage.brandLine',
  'stationMessage.language',
  'company.name',
  'company.supportPhone',
  'company.currency',
  'company.priceDisplay',
  'company.taxBasis',
]);

async function repushStationMessagesIfChanged(
  key: string,
  before: unknown,
  after: unknown,
  log: FastifyBaseLogger,
): Promise<void> {
  if (!STATION_MESSAGE_RENDER_KEYS.has(key)) return;
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await requestStationMessageRepush(log);
}

// Report schedules run at 06:00 company time: a new time zone moves their next run.
// Fail-open: the next scheduler tick still runs them, a log line says it.
async function rescheduleReportsIfTimezoneChanged(
  key: string,
  before: unknown,
  after: unknown,
  actor: ReturnType<typeof getAuditActor>,
  log: FastifyBaseLogger,
): Promise<void> {
  if (key !== SYSTEM_TIMEZONE_KEY) return;
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  try {
    const moved = await rescheduleReportSchedules(actor);
    log.info({ moved }, 'Report schedules moved to the new company time zone');
  } catch (err: unknown) {
    log.warn({ err }, 'Report schedules not moved to the new company time zone');
  }
}

// Keys read through cached getters in @evtivity/database clear their cache on change.
function clearCachesForKey(key: string): void {
  if (isCachedSystemSetting(key)) clearSystemSettingsCache();
  if (key.startsWith('stationMessage.')) clearStationMessageSettingsCache();
  if (key.startsWith('reservation.')) invalidateReservationSettingsCache();
  if (isPaymentSettingKey(key)) clearPaymentCaches();
  if (isMobileAppSettingKey(key)) clearMobileAppConfigCache();
  if (key === WEBHOOK_ALLOWED_PRIVATE_HOSTS_KEY) clearWebhookSettingsCache();
  if (key === PREPAID_LOW_CREDIT_THRESHOLD_KEY) clearPrepaidSettingsCache();
  if (
    key === INVOICE_PAYMENT_TERMS_DAYS_KEY ||
    key === FLEET_INVOICE_RUN_DAY_KEY ||
    key === INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY ||
    key === INVOICE_EINVOICE_DEFAULT_FORMAT_KEY
  ) {
    clearInvoiceSettingsCache();
  }
  if (key === FLEET_CREDIT_RESERVATION_KEY) clearFleetCreditSettingsCache();
  if (key === 'roaming.enabled') clearRoamingCache();
  if (key === 'support.enabled') clearSupportCache();
  if (key === UPDATE_CHECK_SETTING_KEY) clearCsmsUpdateCheckSettingCache();
  // A display preference: other API processes take it within the 60 s TTL.
  if (isListPageSizeSettingKey(key)) clearListPageSizeCache();
  // Other API processes take a change within the 60 s TTL.
  if (isWebPaymentSettingKey(key)) clearWebPaymentSettingsCache();
  if (key === RFID_SELF_SERVICE_SETTING_KEY) announceRfidSelfServiceSwitch();
  if (key === SESSIONS_AT_ONCE_SETTING_KEY) announceSessionsAtOnceChange();
  if (key === STATION_UNITS_SETTING_KEY) announceStationUnitsSwitch();
  if (key === LOCAL_CONTROLLER_SETTING_KEY) announceLocalControllerSwitch();
  if (key === 'fleet.enabled') clearFleetCache();
  if (key === 'fleetCharging.enabled') clearFleetChargingSettingCache();
  if (key === 'vdv463.enabled') announceVdv463Switch();
  if (key === 'guest.enabled') clearGuestChargingCache();
  if (key === GUEST_STARTS_PER_IP_PER_HOUR_KEY || key === GUEST_DECLINES_PER_IP_PER_HOUR_KEY) {
    clearGuestVelocityCache();
  }
  if (key === COMPANY_PORTAL_URL_KEY) clearCompanyPortalUrlCache();
  if (isAiSettingKey(key)) announceAiSettingsChange();
  if (isDataPlanSettingKey(key)) clearDataPlanValuesCache();
}

const settingItem = z
  .object({
    key: z.string().max(100).describe('Setting key'),
    value: z
      .unknown()
      .describe('Setting value (any JSON type); null for a stored secret (an *Enc key)')
      .optional(),
    configured: z
      .boolean()
      .describe('Only for a stored secret (an *Enc key): a value is stored')
      .optional(),
  })
  .loose();

const s3StatusResponse = z
  .object({
    configured: z
      .boolean()
      .describe(
        'Whether storage is fully configured (bucket, region and credentials present, and for an S3-compatible provider or Cloudflare R2 the endpoint)',
      ),
  })
  .loose();

const webhookSigningStatus = z
  .object({
    configured: z.boolean().describe('A webhook signing secret is stored'),
  })
  .loose();

const webhookSigningSecretResponse = z
  .object({
    secret: z
      .string()
      .max(64)
      .describe(
        'The new signing secret, shown once. Receivers check X-EVtivity-Signature (t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">) with it.',
      ),
  })
  .loose();

/** Writes the webhook signing secret (empty removes it), audited, and refreshes every process. */
async function writeWebhookSigningSecret(request: FastifyRequest, secret: string): Promise<void> {
  // encryptForWrite refuses an *Enc write without SETTINGS_ENCRYPTION_KEY (never plaintext).
  const storedValue = encryptForWrite(WEBHOOK_SIGNING_SECRET_KEY, secret);
  const [before] = await db
    .select()
    .from(settings)
    .where(eq(settings.key, WEBHOOK_SIGNING_SECRET_KEY));
  const [row] = await db
    .insert(settings)
    .values({ key: WEBHOOK_SIGNING_SECRET_KEY, value: storedValue })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: storedValue, updatedAt: new Date() },
    })
    .returning();
  await writeAudit(
    { table: settingAuditLog, idColumn: 'setting_key' },
    {
      entityId: WEBHOOK_SIGNING_SECRET_KEY,
      entityIdSnapshot: WEBHOOK_SIGNING_SECRET_KEY,
      action: 'updated',
      ...getAuditActor(request),
      before,
      after: row,
      notes: secret === '' ? 'Webhook signing secret removed' : 'Webhook signing secret generated',
    },
    db,
    request.log,
  );
  await invalidateNotificationSettings();
}

/** Whether file storage (S3) is configured, so uploads work. False when it cannot be read. */
async function isFileStorageConfigured(log: FastifyBaseLogger): Promise<boolean> {
  try {
    return (await getObjectStorage()) != null;
  } catch (err) {
    log.warn({ err }, 'S3 settings read failed; file storage reported off');
    return false;
  }
}

/** The origin of a Company Portal URL value; empty for an empty or unreadable one. */
function portalUrlOrigin(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') return '';
  return URL.parse(value.trim())?.origin ?? '';
}

/**
 * The Company Portal URL decides where driver links, station QR codes after
 * their next Enable or rotate, and the security template, reCAPTCHA and 3D
 * Secure allowlists point. A change
 * of its origin through the generic PUT, PATCH or DELETE (a new host, or a
 * delete back to PORTAL_URL) answers 403 SESSION_REQUIRED to an API key and
 * takes a fresh proof from a session. A path change on the same origin and an
 * unchanged value write as before. False when a refusal was sent.
 */
async function requirePortalUrlOriginProof(
  request: FastifyRequest,
  reply: FastifyReply,
  next: string | null,
): Promise<boolean> {
  const [before] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, COMPANY_PORTAL_URL_KEY));
  if (portalUrlOrigin(before?.value) === portalUrlOrigin(next ?? '')) return true;
  if (isApiKeyRequest(request)) {
    await reply.status(403).send({
      error: 'The Company Portal URL moves to another address only from a signed-in session',
      code: 'SESSION_REQUIRED',
    });
    return false;
  }
  const { proof } = (request.body ?? {}) as { proof?: z.infer<typeof factorProof> };
  return requireSessionProof(request, reply, proof);
}

/** Whether a key is one of the two mobile app link lists. */
function isAppLinkSettingKey(key: string): boolean {
  return key === MOBILE_APP_IOS_APP_IDS_KEY || key === MOBILE_APP_ANDROID_APP_LINKS_KEY;
}

/**
 * The app link lists (`mobile.app.iosAppIds`, `mobile.app.androidAppLinks`)
 * decide which apps the portal domain hands its links to (station QR codes,
 * charger links, the association files the API serves), the case 709 rule
 * like the Company Portal URL. A change through the generic PUT, PATCH or
 * DELETE answers 403 SESSION_REQUIRED to an API key and takes a fresh proof
 * from a session. An unchanged value (after normalizing) writes as before.
 * False when a refusal was sent.
 */
async function requireAppLinkListProof(
  request: FastifyRequest,
  reply: FastifyReply,
  key: string,
  next: unknown,
): Promise<boolean> {
  const [before] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key));
  const stored = JSON.stringify(parseMobileAppSetting(key, before?.value) ?? []);
  if (stored === JSON.stringify(next ?? [])) return true;
  if (isApiKeyRequest(request)) {
    await reply.status(403).send({
      error: 'The mobile app link builds change only from a signed-in session',
      code: 'SESSION_REQUIRED',
    });
    return false;
  }
  const { proof } = (request.body ?? {}) as { proof?: z.infer<typeof factorProof> };
  return requireSessionProof(request, reply, proof);
}

/**
 * Writes an AI provider base URL (`ai.<provider>.baseUrl`) for the generic
 * PUT, PATCH and DELETE (security case 760, the case 709 rule). The base URL
 * decides where the provider API key is sent, so a change (a new value, or a
 * delete back to the provider default) answers 403 SESSION_REQUIRED to an API
 * key, takes a fresh proof from a session, and clears in the same transaction
 * the company key of that provider (`ai.<provider>.apiKeyEnc`) and every
 * user's personal key for that provider (the assistant and support draft keys
 * of `chatbot_ai_configs`): a stored key never follows a new destination. The
 * writer saves a new key after the base URL. An unchanged value writes as
 * before. Answers like the generic routes; false when a refusal was sent.
 */
async function writeAiBaseUrlSetting(
  request: FastifyRequest,
  reply: FastifyReply,
  key: string,
  next: string | null,
  mode: 'upsert' | 'update' | 'delete',
): Promise<{ key: string; value: unknown } | undefined> {
  const provider = AI_PROVIDER_IDS.find((p) => aiProviderBaseUrlSettingKey(p) === key);
  if (provider === undefined) throw new Error(`${key} is no AI provider base URL`);
  const apiKeyKey = aiProviderApiKeySettingKey(provider);
  const [before] = await db.select().from(settings).where(eq(settings.key, key));
  if (before == null && mode !== 'upsert') {
    await reply.status(404).send({ error: 'Setting not found', code: 'SETTING_NOT_FOUND' });
    return undefined;
  }
  const storedUrl = typeof before?.value === 'string' ? before.value.trim() : '';
  const changed = (next ?? '') !== storedUrl;
  if (changed && isApiKeyRequest(request)) {
    await reply.status(403).send({
      error: 'An AI provider base URL changes only from a signed-in session',
      code: 'SESSION_REQUIRED',
    });
    return undefined;
  }
  const { proof } = (request.body ?? {}) as { proof?: z.infer<typeof factorProof> };
  if (changed && !(await requireSessionProof(request, reply, proof))) return undefined;

  const [keyBefore] = changed
    ? await db.select().from(settings).where(eq(settings.key, apiKeyKey))
    : [];
  const clearKey = typeof keyBefore?.value === 'string' && keyBefore.value !== '';
  let personalCleared = 0;
  const row = await db.transaction(async (tx) => {
    let written: typeof settings.$inferSelect | undefined;
    if (mode === 'delete') {
      [written] = await tx.delete(settings).where(eq(settings.key, key)).returning();
    } else {
      [written] = await tx
        .insert(settings)
        .values({ key, value: next ?? '' })
        .onConflictDoUpdate({
          target: settings.key,
          set: { value: next ?? '', updatedAt: new Date() },
        })
        .returning();
    }
    if (changed) {
      if (clearKey) {
        await tx
          .update(settings)
          .set({ value: '', updatedAt: new Date() })
          .where(eq(settings.key, apiKeyKey));
      }
      const chatbot = await tx
        .update(chatbotAiConfigs)
        .set({ apiKeyEnc: '', updatedAt: new Date() })
        .where(and(eq(chatbotAiConfigs.provider, provider), ne(chatbotAiConfigs.apiKeyEnc, '')))
        .returning({ userId: chatbotAiConfigs.userId });
      const support = await tx
        .update(chatbotAiConfigs)
        .set({ supportAiApiKeyEnc: '', updatedAt: new Date() })
        .where(
          and(
            eq(chatbotAiConfigs.supportAiProvider, provider),
            ne(chatbotAiConfigs.supportAiApiKeyEnc, ''),
          ),
        )
        .returning({ userId: chatbotAiConfigs.userId });
      personalCleared = chatbot.length + support.length;
    }
    return written;
  });
  if (row == null) throw new Error(`Writing ${key} returned no row`);

  const actor = getAuditActor(request);
  const audits: Array<{ key: string; before: unknown; after: unknown; deleted: boolean }> = [
    {
      key,
      before: before ?? null,
      after: mode === 'delete' ? null : row,
      deleted: mode === 'delete',
    },
  ];
  // The audit redacts the cleared key (an `*Enc` key).
  if (clearKey) {
    audits.push({
      key: apiKeyKey,
      before: { key: apiKeyKey, value: keyBefore.value },
      after: { key: apiKeyKey, value: '' },
      deleted: false,
    });
  }
  for (const audit of audits) {
    await writeAudit(
      { table: settingAuditLog, idColumn: 'setting_key' },
      {
        entityId: audit.deleted ? null : audit.key,
        entityIdSnapshot: audit.key,
        action: audit.deleted ? 'deleted' : 'updated',
        ...actor,
        before: audit.before,
        after: audit.after,
      },
      db,
      request.log,
    );
  }
  if (personalCleared > 0) {
    request.log.info(
      { provider, personalKeysCleared: personalCleared },
      'AI provider base URL changed: personal API keys of the provider cleared',
    );
  }
  clearCachesForKey(key);
  if (clearKey) clearCachesForKey(apiKeyKey);
  return settingItemForReply(row.key, row.value);
}

/**
 * Whether a save would write the value the row already holds: nothing is
 * written then, so the history lists real changes only. A secret is always written.
 */
function holdsValue(row: typeof settings.$inferSelect, value: unknown): boolean {
  return !isEncryptedAtRest(row.key) && isDeepStrictEqual(row.value, value);
}

export function settingsRoutes(app: FastifyInstance): void {
  // Webhook signing secret: generated here and shown once; the
  // generic settings routes never return or write it (server managed).
  app.get(
    '/settings/notifications/webhook-signing-secret',
    {
      onRequest: [authorize('settings.system:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Whether a webhook signing secret is stored',
        operationId: 'getWebhookSigningSecretStatus',
        security: [{ bearerAuth: [] }],
        response: { 200: zodSchema(webhookSigningStatus) },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      const [row] = await db
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, WEBHOOK_SIGNING_SECRET_KEY));
      // Configured only when the stored value decrypts under the current key.
      return { configured: storedSecretDecrypts(WEBHOOK_SIGNING_SECRET_KEY, row?.value) };
    },
  );

  app.post(
    '/settings/notifications/webhook-signing-secret',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Generate a new webhook signing secret, shown once',
        operationId: 'generateWebhookSigningSecret',
        security: [{ bearerAuth: [] }],
        response: {
          200: zodSchema(webhookSigningSecretResponse),
          500: errorWith('Encryption key missing', [ERROR_CODES.ENCRYPTION_KEY_MISSING]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      if (apiConfig.SETTINGS_ENCRYPTION_KEY === '') {
        await reply.status(500).send({
          error: 'SETTINGS_ENCRYPTION_KEY not configured on server',
          code: 'ENCRYPTION_KEY_MISSING',
        });
        return;
      }
      const secret = `whsec_${randomBytes(32).toString('base64url')}`;
      await writeWebhookSigningSecret(request, secret);
      return { secret };
    },
  );

  app.delete(
    '/settings/notifications/webhook-signing-secret',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Remove the webhook signing secret (webhooks go out unsigned)',
        operationId: 'removeWebhookSigningSecret',
        security: [{ bearerAuth: [] }],
        response: { 200: zodSchema(webhookSigningStatus) },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      await writeWebhookSigningSecret(request, '');
      return { configured: false };
    },
  );

  // Public endpoint for portal branding (no auth required)
  app.get(
    '/portal/branding',
    {
      schema: {
        tags: ['Settings'],
        summary: 'Get portal branding settings',
        operationId: 'getPortalBranding',
        security: [],
        response: {
          200: itemResponse(
            z
              .record(z.string(), z.string())
              .describe(
                'Public branding values, an allowed list under each key without the prefix: name, logo, favicon, theme, themeColor, ogImage, metaDescription, metaKeywords, the contact and support email and phone, the postal address (street, city, state, zip, country), gtagCsms and gtagPortal (marketing.*), plus currency, priceDisplay, taxBasis, portalUrl (company.portalUrl, else the PORTAL_URL the API runs with), timezone (the company time zone, system.timezone), chargerColorAc and chargerColorDc (the #rrggbb front plate colors of AC and DC chargers in the 3D site layout, company.themeColor or #2563eb when unset), and qrCodeIcon (the SVG drawn in the center of station QR codes, absent when none is set). Values that are not strings are returned as an empty string',
              ),
          ),
        },
      },
    },
    async () => {
      const rows = await db
        .select()
        .from(settings)
        .where(inArray(settings.key, [...PUBLIC_BRANDING_KEYS]));
      const result: Record<string, string> = {};
      for (const row of rows) {
        if (!PUBLIC_BRANDING_KEY_SET.has(row.key)) continue;
        // The QR code icon is printed on every station, so it is public.
        const shortKey =
          row.key === QR_CODE_ICON_KEY
            ? 'qrCodeIcon'
            : row.key.replace(/^(company|marketing)\./, '');
        result[shortKey] = typeof row.value === 'string' ? row.value : '';
      }
      // Normalized like the server reads them: an unset or invalid stored
      // value resolves to the default.
      result['currency'] = await getCompanyCurrency();
      result['priceDisplay'] = await getCompanyPriceDisplay();
      // Whether tariff prices are entered excluding ('net') or including
      // ('gross') tax, so clients show a price in the display the driver chose.
      result['taxBasis'] = await getCompanyTaxBasis();
      // A color an earlier version stored in another form is shown as the default.
      if (result['themeColor'] != null) {
        result['themeColor'] = resolveBrandColor(result['themeColor']);
      }
      // Front plate colors of the 3D site layout chargers: empty follows the brand color.
      result['chargerColorAc'] = resolveChargerPlateColor(
        result['chargerColorAc'],
        result['themeColor'],
      );
      result['chargerColorDc'] = resolveChargerPlateColor(
        result['chargerColorDc'],
        result['themeColor'],
      );
      // The driver portal address the mobile app links to: the operator's
      // company.portalUrl, else the PORTAL_URL this API runs with.
      result['portalUrl'] = await portalUrl();
      // Payment days and invoice periods are days of the company time zone.
      result['timezone'] = await getSystemTimezone();
      return result;
    },
  );

  app.get(
    '/portal/features',
    {
      schema: {
        tags: ['Settings'],
        summary: 'Get public feature flags',
        operationId: 'getPortalFeatures',
        security: [],
        response: {
          200: itemResponse(
            z
              .object({
                reservationEnabled: z
                  .boolean()
                  .describe(
                    'Whether new reservations can be made. False refuses every create with 403 RESERVATION_DISABLED; existing reservations stay and can be changed and cancelled',
                  ),
                supportEnabled: z
                  .boolean()
                  .describe('Whether the support case feature is enabled in the portal'),
                rfidSelfServiceEnabled: z
                  .boolean()
                  .describe(
                    'Whether drivers add, rename, deactivate, reactivate and remove their own RFID cards (portal.rfidSelfServiceEnabled). False: drivers only see their cards and the operator manages them',
                  ),
                roamingEnabled: z
                  .boolean()
                  .describe('Whether OCPI roaming charger search is enabled in the portal'),
                pncEnabled: z
                  .boolean()
                  .describe('Whether Plug and Charge (ISO 15118 contract certificates) is enabled'),
                fleetEnabled: z.boolean().describe('Whether the fleet feature is enabled'),
                stationUnitsEnabled: z
                  .boolean()
                  .describe(
                    'Whether stations may group their EVSEs into physical units (stationUnits.enabled), so the CSMS shows the Uses Station Units switch. False when it cannot be read',
                  ),
                localControllerEnabled: z
                  .boolean()
                  .describe(
                    'Whether Local Controllers are on (localController.enabled): the Local Controllers page and the station controller actions. False when it cannot be read',
                  ),
                fleetChargingEnabled: z
                  .boolean()
                  .describe(
                    'Whether depot charging planning is on (fleetCharging.enabled): the planner, its charging profiles and the Departure Aware strategy. Departures can be entered either way',
                  ),
                guestChargingEnabled: z
                  .boolean()
                  .describe(
                    'Whether guest charging (pay at the station without an account) is enabled',
                  ),
                registrationEnabled: z
                  .boolean()
                  .describe(
                    'Whether drivers can create their own portal account (portal.registrationEnabled), so the portal offers sign-up',
                  ),
                autochargeEnabled: z
                  .boolean()
                  .describe(
                    'Whether Autocharge (charge by plugging in) is on company-wide or at any site, so drivers can turn it on for a vehicle',
                  ),
                chatbotAiEnabled: z
                  .boolean()
                  .describe('Whether the AI assistant is enabled for CSMS users'),
                aiInsightsEnabled: z
                  .boolean()
                  .describe(
                    'Whether AI Insights are on (opsAi.enabled and an insight kind or background worker job on), so the CSMS shows insights and their pending actions',
                  ),
                driverAiSupport: z
                  .boolean()
                  .describe(
                    'Whether new support cases offer the AI analysis with consent (driverAi.enabled and a configured provider; false when the settings cannot be read)',
                  ),
                driverAiNoticeVersion: z
                  .number()
                  .int()
                  .describe(
                    'Current version of the driver AI consent notice (send it back as aiConsent.noticeVersion)',
                  ),
                reservationCancellationFeeCents: z
                  .number()
                  .int()
                  .min(0)
                  .describe(
                    "Current cancellation fee setting in cents, in the company tax basis (company.taxBasis: net excludes the tax of the station's tariff, gross includes it). A reservation is charged the fee in effect when it was made: the portal reservation endpoints return that fee, tax included, as cancellationFee",
                  ),
                reservationCancellationWindowMinutes: z
                  .number()
                  .int()
                  .min(0)
                  .describe(
                    'Minutes before reservation start during which cancellation incurs the fee',
                  ),
                reservationMaxHours: z
                  .number()
                  .int()
                  .min(0)
                  .describe(
                    'Maximum reservation duration in hours. The setting takes 1 to 168; 0 means no maximum and comes only from a value stored before that range',
                  ),
                reservationBusyCheckHours: z
                  .number()
                  .min(0)
                  .describe(
                    'A reservation that starts within this many hours needs a port that is available now, or held only by reservations that end before it (else 409 EVSE_IN_USE, EVSE_ALREADY_RESERVED, EVSE_OUT_OF_SERVICE or STATION_NO_FREE_CONNECTOR); a later one only has to be free of other reservations. 0: no such check',
                  ),
                currency: z
                  .string()
                  .describe(
                    'Company currency (ISO 4217) used to format any monetary value in this response, including the reservation cancellation fee',
                  ),
                avatarUploadEnabled: z
                  .boolean()
                  .describe(
                    'Whether drivers can upload an avatar image (file storage is configured). The avatar generator works either way',
                  ),
                fileStorageEnabled: z
                  .boolean()
                  .describe(
                    'Whether file storage is configured, so files can be uploaded (AI chat and support case attachments, station images, avatar images). False when it cannot be read',
                  ),
                simEnabled: z
                  .literal(true)
                  .optional()
                  .describe(
                    'Present (true) only while a SIM provider or station signal reads are on, so the CSMS shows the station Connectivity tab. Absent while both are off',
                  ),
                listPageSize: z
                  .object({
                    desktop: z
                      .number()
                      .int()
                      .min(5)
                      .max(100)
                      .describe('Rows per page from 1280 px wide (system.listPageSize.desktop)'),
                    tablet: z
                      .number()
                      .int()
                      .min(5)
                      .max(100)
                      .describe(
                        'Rows per page from 768 to 1279 px wide (system.listPageSize.tablet)',
                      ),
                    mobile: z
                      .number()
                      .int()
                      .min(5)
                      .max(100)
                      .describe('Rows per page below 768 px wide (system.listPageSize.mobile)'),
                  })
                  .describe(
                    'Rows per page of every paged list in the CSMS and the driver portal by viewport width (Settings > System > List Page Size). 10 for a missing or invalid value',
                  ),
                simProviderEnabled: z
                  .literal(true)
                  .optional()
                  .describe(
                    'Present (true) only while a SIM provider (Hologram or 1NCE) is on, so the CSMS offers the Dashboard SIM charts. Absent while every provider is off',
                  ),
                simStationSignalEnabled: z
                  .literal(true)
                  .optional()
                  .describe(
                    'Present (true) only while station signal reads are on (a Refresh also sends one OCPP request to the station). Absent while they are off',
                  ),
              })
              .loose(),
          ),
        },
      },
    },
    async (request) => {
      const reservationEnabled = await isReservationEnabled();
      const supportEnabled = await isSupportEnabled();
      const rfidSelfServiceEnabled = await isDriverRfidSelfServiceEnabled();
      const roamingEnabled = await isRoamingEnabled();
      const pncEnabled = await isPncEnabled();
      const fleetEnabled = await isFleetEnabled();
      const stationUnitsEnabled = await isStationUnitsFeatureEnabled();
      const localControllerEnabled = await isLocalControllerEnabled();
      const fleetChargingEnabled = await isFleetChargingEnabled();
      const guestChargingEnabled = await isGuestChargingEnabled();
      const registrationEnabled = await isPortalRegistrationEnabled();
      const autochargeEnabled = await isAutochargeOffered();
      const chatbotAiEnabled = await isChatbotAiEnabled();
      const aiInsightsEnabled = await isAiInsightsEnabled();
      const driverAi = await readDriverAiAvailability();
      const reservationConfig = await getReservationSettings();
      const currency = await getCompanyCurrency();
      const simSettings = await readSimSettings();
      const fileStorageEnabled = await isFileStorageConfigured(request.log);
      const listPageSize = await getListPageSizes();
      // Left out while off, so the reply stays as it was before SIM providers existed.
      const simFlags = {
        ...(isSimFeatureOn(simSettings) ? { simEnabled: true as const } : {}),
        ...(anySimProviderEnabled(simSettings) ? { simProviderEnabled: true as const } : {}),
        ...(simSettings.stationSignalEnabled ? { simStationSignalEnabled: true as const } : {}),
      };
      return {
        reservationEnabled,
        supportEnabled,
        rfidSelfServiceEnabled,
        roamingEnabled,
        pncEnabled,
        fleetEnabled,
        stationUnitsEnabled,
        localControllerEnabled,
        fleetChargingEnabled,
        guestChargingEnabled,
        registrationEnabled,
        autochargeEnabled,
        chatbotAiEnabled,
        aiInsightsEnabled,
        driverAiSupport: driverAi.available,
        driverAiNoticeVersion: DRIVER_AI_NOTICE_VERSION,
        reservationCancellationFeeCents: reservationConfig.cancellationFeeCents,
        reservationCancellationWindowMinutes: reservationConfig.cancellationWindowMinutes,
        reservationMaxHours: reservationConfig.maxHours,
        reservationBusyCheckHours: reservationConfig.activeSessionCheckHours,
        currency,
        avatarUploadEnabled: fileStorageEnabled,
        fileStorageEnabled,
        listPageSize,
        ...simFlags,
      };
    },
  );

  const contentParams = z.object({
    type: z
      .string()
      .min(2)
      .max(48)
      .describe(
        'The document: terms-of-service, privacy-policy, or the key of any document (terms_of_service, a key an operator chose)',
      ),
  });
  const contentQuery = z.object({
    lang: z.enum(UI_LANGUAGES).default('en').describe('Language code'),
  });
  const contentItem = z
    .object({
      key: z.string().describe('The key of the document'),
      name: z.string().describe('The name of the document in the requested language, else English'),
      html: z.string().describe('HTML of the current version of the legal document'),
      version: z
        .number()
        .int()
        .nullable()
        .describe(
          'Number of the current version; null while none is published (the built-in template)',
        ),
      publishedAt: z
        .string()
        .nullable()
        .describe('When the current version was published; null while none is published'),
    })
    .loose();

  app.get(
    '/portal/content/:type',
    {
      schema: {
        tags: ['Settings'],
        summary: 'Get public legal content',
        operationId: 'getPortalContent',
        security: [],
        params: zodSchema(contentParams),
        querystring: zodSchema(contentQuery),
        response: {
          200: itemResponse(contentItem),
          404: errorWith('No active document with a published version has this key', [
            ERROR_CODES.LEGAL_DOCUMENT_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { type } = request.params as z.infer<typeof contentParams>;
      const { lang } = request.query as z.infer<typeof contentQuery>;
      const key = legalDocumentKeyFromPath(type);
      const notFound = { error: 'Legal document not found', code: 'LEGAL_DOCUMENT_NOT_FOUND' };
      if (key == null) {
        await reply.status(404).send(notFound);
        return;
      }
      let doc;
      try {
        doc = (await getCurrentLegalVersions()).get(key);
      } catch (err) {
        // The public pages stay up when the database read fails: an empty document, never a 500.
        request.log.warn({ err, type }, 'Legal document read failed, serving an empty document');
        return { key, name: '', html: '', version: null, publishedAt: null };
      }
      const template = legalTemplateFor(key);
      // An archived document, or one an operator added and never published, has no page.
      if (doc == null || (doc.current == null && template == null)) {
        await reply.status(404).send(notFound);
        return;
      }
      const name = legalNameFor(doc.names, lang, doc.key);
      if (doc.current == null) {
        return {
          key,
          name,
          html: legalTextFor(template ?? {}, lang),
          version: null,
          publishedAt: null,
        };
      }
      return {
        key,
        name,
        html: legalTextFor(doc.current.texts, lang),
        version: doc.current.number,
        publishedAt: doc.current.publishedAt.toISOString(),
      };
    },
  );

  app.get(
    '/settings',
    {
      onRequest: [authorize('settings.system:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Get all settings',
        description:
          'Returns the stored settings this caller may read. A stored secret (an *Enc key) is never returned: its key holds null, and `<key without Enc>Configured` says whether a value is stored.',
        operationId: 'listSettings',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(z.record(z.string(), z.unknown())) },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string };
      const allSites = await isAllSiteUser(userId);
      const mayReadKey = await settingKeyReadFilter(request);
      const rows = await db.select().from(settings);
      // A stored secret (`*Enc`) is returned as null with a `Configured` flag,
      // never in plaintext (security case 759).
      return readSettingsWithSecretFlags(
        rows.filter(
          (row) =>
            !isServerManagedSetting(row.key) &&
            !isDedicatedRouteSetting(row.key) &&
            (allSites || SITE_RESTRICTED_SETTING_KEYS.has(row.key)) &&
            mayReadKey(row.key),
        ),
      );
    },
  );

  app.get(
    '/settings/:key',
    {
      onRequest: [authorize('settings.system:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Get a setting by key',
        description:
          'Returns one setting. For a stored secret (an *Enc key) the value is null and `configured` says whether a value is stored.',
        operationId: 'getSetting',
        security: [{ bearerAuth: [] }],
        params: zodSchema(settingParams),
        response: {
          200: itemResponse(settingItem),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { key } = request.params as z.infer<typeof settingParams>;
      const hidden =
        isServerManagedSetting(key) ||
        isDedicatedRouteSetting(key) ||
        isStorageSettingKey(key) ||
        isMailServerSettingKey(key) ||
        !(await mayReadSettingKey(request, key)) ||
        !(await settingKeyReadFilter(request))(key);
      const [row] = hidden ? [] : await db.select().from(settings).where(eq(settings.key, key));
      if (row == null) {
        await reply.status(404).send({ error: 'Setting not found', code: 'SETTING_NOT_FOUND' });
        return;
      }
      // A stored secret: null with `configured`, never plaintext (case 759).
      return settingItemForReply(row.key, row.value);
    },
  );

  app.patch(
    '/settings/:key',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Update a setting by key',
        operationId: 'updateSetting',
        security: [{ bearerAuth: [] }],
        params: zodSchema(settingParams),
        body: zodSchema(updateSettingBody),
        response: {
          200: itemResponse(settingItem),
          400: errorWith(
            'Invalid setting value, or a missing or wrong proof for an AI base URL or Company Portal URL origin change',
            [
              ERROR_CODES.VALIDATION_ERROR,
              ERROR_CODES.AI_BASE_URL_INVALID,
              ERROR_CODES.EMAIL_LAYOUT_CONTENT_MISSING,
              ...SESSION_PROOF_ERROR_CODES,
            ],
            sessionProofErrorFields,
          ),
          403: errorWith(
            'Writing this key needs a further settings permission, or an API key changes an AI base URL or the Company Portal URL origin',
            [ERROR_CODES.INSUFFICIENT_PERMISSIONS, ERROR_CODES.SESSION_REQUIRED],
          ),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
          409: errorWith(
            'Processes older than v0.1.38 are still connected, or stations use units',
            [
              ERROR_CODES.PAYMENT_PROVIDER_UPGRADE_PENDING,
              ERROR_CODES.STATION_UNITS_FEATURE_IN_USE,
            ],
          ),
        },
      },
    },
    async (request, reply) => {
      const { key } = request.params as z.infer<typeof settingParams>;
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      if (!(await requireSettingKeyWritePermission(request, reply, key))) return;
      const normalized = normalizeSettingValue(
        key,
        (request.body as z.infer<typeof updateSettingBody>).value,
      );
      if (normalized == null) {
        await reply
          .status(400)
          .send(
            invalidSettingError(key, (request.body as z.infer<typeof updateSettingBody>).value),
          );
        return;
      }
      if (isAiBaseUrlSettingKey(key)) {
        return writeAiBaseUrlSetting(request, reply, key, String(normalized.value), 'update');
      }
      if (
        key === COMPANY_PORTAL_URL_KEY &&
        !(await requirePortalUrlOriginProof(request, reply, String(normalized.value)))
      ) {
        return;
      }
      if (
        isAppLinkSettingKey(key) &&
        !(await requireAppLinkListProof(request, reply, key, normalized.value))
      ) {
        return;
      }
      try {
        await assertPaymentProviderWritable(key, normalized.value);
      } catch (err) {
        if (await replyIfProviderUpgradePending(reply, err)) return;
        throw err;
      }
      const storedValue = encryptForWrite(key, normalized.value);
      let before: typeof settings.$inferSelect | undefined;
      let row: typeof settings.$inferSelect | undefined;
      if (key === STATION_UNITS_SETTING_KEY) {
        const written = await writeStationUnitsSetting(normalized.value === true, 'update');
        if (!written.ok && written.reason === 'in_use') {
          await reply.status(409).send(stationUnitsInUseError(written.stationCount));
          return;
        }
        if (written.ok) ({ before, row } = written);
      } else {
        [before] = await db.select().from(settings).where(eq(settings.key, key));
        if (before != null && holdsValue(before, normalized.value)) {
          return settingItemForReply(before.key, before.value);
        }
        [row] = await db
          .update(settings)
          .set({ value: storedValue, updatedAt: new Date() })
          .where(eq(settings.key, key))
          .returning();
      }
      if (row == null) {
        await reply.status(404).send({ error: 'Setting not found', code: 'SETTING_NOT_FOUND' });
        return;
      }
      const actor = getAuditActor(request);
      await writeAudit(
        { table: settingAuditLog, idColumn: 'setting_key' },
        {
          entityId: row.key,
          entityIdSnapshot: row.key,
          action: 'updated',
          ...actor,
          before,
          after: row,
        },
        db,
        request.log,
      );
      clearCachesForKey(row.key);
      if (isPaymentSettingKey(row.key)) await stopSiteSimulationsOnLivePayments(request.log);
      if (affectsNotificationSettings(row.key)) await invalidateNotificationSettings();
      if (row.key === 'autocharge.enabled') await invalidateAutochargeCaches(request.log);
      await repushStationMessagesIfChanged(row.key, before?.value, row.value, request.log);
      await rescheduleReportsIfTimezoneChanged(
        row.key,
        before?.value,
        row.value,
        actor,
        request.log,
      );
      await publishOcpiTariffSettingChange(row.key, before?.value, row.value);
      return settingItemForReply(row.key, row.value);
    },
  );

  app.put(
    '/settings/:key',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Create or update a setting by key',
        operationId: 'upsertSetting',
        security: [{ bearerAuth: [] }],
        params: zodSchema(settingParams),
        body: zodSchema(updateSettingBody),
        response: {
          200: itemResponse(settingItem),
          400: errorWith(
            'Invalid setting value, or a missing or wrong proof for an AI base URL or Company Portal URL origin change',
            [
              ERROR_CODES.VALIDATION_ERROR,
              ERROR_CODES.AI_BASE_URL_INVALID,
              ERROR_CODES.EMAIL_LAYOUT_CONTENT_MISSING,
              ...SESSION_PROOF_ERROR_CODES,
            ],
            sessionProofErrorFields,
          ),
          403: errorWith(
            'Writing this key needs a further settings permission, or an API key changes an AI base URL or the Company Portal URL origin',
            [ERROR_CODES.INSUFFICIENT_PERMISSIONS, ERROR_CODES.SESSION_REQUIRED],
          ),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
          409: errorWith(
            'Processes older than v0.1.38 are still connected, or stations use units',
            [
              ERROR_CODES.PAYMENT_PROVIDER_UPGRADE_PENDING,
              ERROR_CODES.STATION_UNITS_FEATURE_IN_USE,
            ],
          ),
        },
      },
    },
    async (request, reply) => {
      const { key } = request.params as z.infer<typeof settingParams>;
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      if (!(await requireSettingKeyWritePermission(request, reply, key))) return;
      const normalized = normalizeSettingValue(
        key,
        (request.body as z.infer<typeof updateSettingBody>).value,
      );
      if (normalized == null) {
        await reply
          .status(400)
          .send(
            invalidSettingError(key, (request.body as z.infer<typeof updateSettingBody>).value),
          );
        return;
      }
      if (isAiBaseUrlSettingKey(key)) {
        return writeAiBaseUrlSetting(request, reply, key, String(normalized.value), 'upsert');
      }
      if (
        key === COMPANY_PORTAL_URL_KEY &&
        !(await requirePortalUrlOriginProof(request, reply, String(normalized.value)))
      ) {
        return;
      }
      if (
        isAppLinkSettingKey(key) &&
        !(await requireAppLinkListProof(request, reply, key, normalized.value))
      ) {
        return;
      }
      try {
        await assertPaymentProviderWritable(key, normalized.value);
      } catch (err) {
        if (await replyIfProviderUpgradePending(reply, err)) return;
        throw err;
      }
      const storedValue = encryptForWrite(key, normalized.value);
      let before: typeof settings.$inferSelect | undefined;
      let row: typeof settings.$inferSelect | undefined;
      if (key === STATION_UNITS_SETTING_KEY) {
        const written = await writeStationUnitsSetting(normalized.value === true, 'upsert');
        if (!written.ok) {
          await reply
            .status(409)
            .send(stationUnitsInUseError(written.reason === 'in_use' ? written.stationCount : 0));
          return;
        }
        ({ before, row } = written);
      } else {
        [before] = await db.select().from(settings).where(eq(settings.key, key));
        if (before != null && holdsValue(before, normalized.value)) {
          return settingItemForReply(before.key, before.value);
        }
        const rows = await db
          .insert(settings)
          .values({ key, value: storedValue })
          .onConflictDoUpdate({
            target: settings.key,
            set: { value: storedValue, updatedAt: new Date() },
          })
          .returning();
        row = rows[0];
      }
      if (row == null) {
        throw new Error('Insert with onConflictDoUpdate returned no rows');
      }
      const actor = getAuditActor(request);
      await writeAudit(
        { table: settingAuditLog, idColumn: 'setting_key' },
        {
          entityId: row.key,
          entityIdSnapshot: row.key,
          action: 'updated',
          ...actor,
          before,
          after: row,
        },
        db,
        request.log,
      );
      clearCachesForKey(row.key);
      if (isPaymentSettingKey(row.key)) await stopSiteSimulationsOnLivePayments(request.log);
      if (affectsNotificationSettings(row.key)) await invalidateNotificationSettings();
      if (row.key === 'autocharge.enabled') await invalidateAutochargeCaches(request.log);
      await repushStationMessagesIfChanged(row.key, before?.value, row.value, request.log);
      await rescheduleReportsIfTimezoneChanged(
        row.key,
        before?.value,
        row.value,
        actor,
        request.log,
      );
      await publishOcpiTariffSettingChange(row.key, before?.value, row.value);
      return settingItemForReply(row.key, row.value);
    },
  );

  app.delete(
    '/settings/:key',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Delete a setting by key',
        operationId: 'deleteSetting',
        security: [{ bearerAuth: [] }],
        params: zodSchema(settingParams),
        response: {
          200: itemResponse(settingItem),
          400: errorWith(
            'Setting managed by the CSMS, or a missing or wrong proof for an AI base URL or Company Portal URL origin change',
            [ERROR_CODES.VALIDATION_ERROR, ...SESSION_PROOF_ERROR_CODES],
            sessionProofErrorFields,
          ),
          403: errorWith(
            'Writing this key needs a further settings permission, or an API key changes an AI base URL or the Company Portal URL origin',
            [ERROR_CODES.INSUFFICIENT_PERMISSIONS, ERROR_CODES.SESSION_REQUIRED],
          ),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { key } = request.params as z.infer<typeof settingParams>;
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      if (!(await requireSettingKeyWritePermission(request, reply, key))) return;
      // The RFID self-service switch is set to true or false only: a delete would
      // drop the operator's stored false.
      if (
        isServerManagedSetting(key) ||
        isDedicatedRouteSetting(key) ||
        isStorageSettingKey(key) ||
        isMailServerSettingKey(key) ||
        key === RFID_SELF_SERVICE_SETTING_KEY ||
        key === SESSIONS_AT_ONCE_SETTING_KEY ||
        key === STATION_UNITS_SETTING_KEY
      ) {
        // Sessions at once is always set: a delete would read as the default 1
        // without the operator choosing it.
        const error =
          key === SESSIONS_AT_ONCE_SETTING_KEY
            ? `${key} cannot be deleted: set a whole number from 1 to 100 instead`
            : invalidSettingError(key).error;
        await reply.status(400).send({ error, code: 'VALIDATION_ERROR' });
        return;
      }
      if (isAiBaseUrlSettingKey(key)) {
        return writeAiBaseUrlSetting(request, reply, key, null, 'delete');
      }
      if (
        key === COMPANY_PORTAL_URL_KEY &&
        !(await requirePortalUrlOriginProof(request, reply, null))
      ) {
        return;
      }
      if (isAppLinkSettingKey(key) && !(await requireAppLinkListProof(request, reply, key, null))) {
        return;
      }
      const [row] = await db.delete(settings).where(eq(settings.key, key)).returning();
      if (row == null) {
        await reply.status(404).send({ error: 'Setting not found', code: 'SETTING_NOT_FOUND' });
        return;
      }
      const actor = getAuditActor(request);
      await writeAudit(
        { table: settingAuditLog, idColumn: 'setting_key' },
        {
          entityId: null,
          entityIdSnapshot: row.key,
          action: 'deleted',
          ...actor,
          before: row,
          after: null,
        },
        db,
        request.log,
      );
      clearCachesForKey(row.key);
      if (isPaymentSettingKey(row.key)) await stopSiteSimulationsOnLivePayments(request.log);
      if (affectsNotificationSettings(row.key)) await invalidateNotificationSettings();
      if (row.key === 'autocharge.enabled') await invalidateAutochargeCaches(request.log);
      await repushStationMessagesIfChanged(row.key, row.value, undefined, request.log);
      await rescheduleReportsIfTimezoneChanged(row.key, row.value, undefined, actor, request.log);
      await publishOcpiTariffSettingChange(row.key, row.value, undefined);
      return settingItemForReply(row.key, row.value);
    },
  );

  const einvoiceEndpointBody = z.object({
    scheme: z
      .string()
      .describe(
        'Scheme of the electronic address of the seller, four digits (0204 for a German Leitweg-ID, 9930 for a German VAT ID). Empty together with id clears both',
      ),
    id: z.string().describe('The electronic address in that scheme, one line of text'),
  });

  // The scheme and the ID name one address: two writes could leave a half of it stored.
  app.put(
    '/settings/einvoice-endpoint',
    {
      onRequest: [authorize('settings.system:write')],
      preValidation: [refuseUnmeantFields(einvoiceEndpointBody)],
      schema: {
        tags: ['Settings'],
        summary: 'Save the electronic address of the seller for e-invoices',
        operationId: 'updateEinvoiceEndpoint',
        description:
          'Saves company.einvoiceEndpointScheme and company.einvoiceEndpointId together, in one transaction. Both are set, or both are empty.',
        security: [{ bearerAuth: [] }],
        body: zodSchema(einvoiceEndpointBody),
        response: {
          200: successResponse,
          400: errorWith('Only one of the two is set, or one is not valid', [
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      const body = request.body as z.infer<typeof einvoiceEndpointBody>;
      const pair = [
        { key: COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY, typed: body.scheme },
        { key: COMPANY_EINVOICE_ENDPOINT_ID_KEY, typed: body.id },
      ] as const;
      const written: Array<{ key: string; value: string }> = [];
      for (const { key, typed } of pair) {
        const value = normalizeInvoiceSellerSetting(key, typed);
        if (value == null) {
          await reply.status(400).send(invalidInvoiceSellerError(key));
          return;
        }
        written.push({ key, value });
      }
      if (new Set(written.map(({ value }) => value === '')).size > 1) {
        await reply.status(400).send({
          error: 'Set the scheme and the ID of the e-invoice endpoint together, or empty both',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      const saved = await saveCheckedSettings('company.einvoiceEndpoint', (stored) =>
        Promise.resolve({
          written: written.filter(({ key, value }) => (stored.get(key) ?? '') !== value),
        }),
      );
      if (saved == null) return;
      const actor = getAuditActor(request);
      for (const { key, value } of saved.written) {
        clearCachesForKey(key);
        await writeAudit(
          { table: settingAuditLog, idColumn: 'setting_key' },
          {
            entityId: key,
            entityIdSnapshot: key,
            action: 'updated',
            ...actor,
            before: { key, value: saved.before.get(key) ?? null },
            after: { key, value },
          },
          db,
          request.log,
        );
      }
      return { success: true };
    },
  );

  // S3 storage status (is it configured?)
  app.get(
    '/settings/s3/status',
    {
      onRequest: [authorize('settings.system:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Get S3 storage configuration status',
        operationId: 'getS3Status',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(s3StatusResponse),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      const rows = await db.select().from(settings).where(like(settings.key, 's3.%'));
      const map = new Map<string, unknown>();
      for (const row of rows) map.set(row.key, row.value);
      const bucket = map.get('s3.bucket') as string | undefined;
      const provider = map.get('s3.provider');
      const accessKeyIdEnc = map.get('s3.accessKeyIdEnc') as string | undefined;
      const secretAccessKeyEnc = map.get('s3.secretAccessKeyEnc') as string | undefined;
      const endpoint = map.get('s3.endpoint') as string | undefined;
      const needsEndpoint = provider === 's3-compatible' || provider === 'r2';
      const configured =
        (!needsEndpoint || (endpoint != null && endpoint !== '')) &&
        bucket != null &&
        bucket !== '' &&
        effectiveStorageRegion(provider, map.get('s3.region')) != null &&
        accessKeyIdEnc != null &&
        accessKeyIdEnc !== '' &&
        secretAccessKeyEnc != null &&
        secretAccessKeyEnc !== '';
      return { configured };
    },
  );

  const s3SettingsBody = z.object({
    provider: z
      .enum(STORAGE_PROVIDERS)
      .optional()
      .describe(
        'Storage provider: s3 (AWS S3, the default), s3-compatible (a custom endpoint) or r2 (Cloudflare R2)',
      ),
    bucket: z.string().min(1),
    region: z
      .string()
      .max(64)
      .optional()
      .describe(
        'Region of the bucket. Required for s3. Optional for s3-compatible: empty or missing signs with us-east-1. Ignored for r2, which always uses auto',
      ),
    accessKeyId: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Access key id. Omit to keep the stored one; required when none is stored or the provider or endpoint changes',
      ),
    secretAccessKey: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Secret access key. Omit to keep the stored one; required when none is stored or the provider or endpoint changes',
      ),
    endpoint: z
      .string()
      .max(2048)
      .optional()
      .describe(
        'Endpoint URL, required for s3-compatible and r2. s3-compatible: without a path, https on a public host, or a host in allowedPrivateHosts (which may use http). r2: the S3 API URL of the account, https://<account id>.r2.cloudflarestorage.com (or its eu, fedramp or us jurisdiction); a bucket name after it must be the bucket and is not stored',
      ),
    forcePathStyle: z
      .boolean()
      .optional()
      .describe(
        'Address the bucket in the path instead of the host name (s3-compatible only; Cloudflare R2 always uses the path and stores true)',
      ),
    allowedPrivateHosts: z
      .array(z.string().max(253))
      .optional()
      .describe(
        'Hosts on a private network the endpoint may name, without scheme or port (s3-compatible only). Link-local, cloud metadata and other unroutable addresses are refused even when listed',
      ),
    proof: factorProof
      .optional()
      .describe(
        'Fresh proof of the account, required from a signed-in session when the provider or the endpoint changes',
      ),
  });

  const invalidStorageEndpointError = {
    error:
      'The endpoint must be an https URL without credentials or path on a public host, or name a host in allowedPrivateHosts',
    code: 'PRIVATE_URL',
  };

  const invalidR2EndpointError = {
    error:
      'The endpoint must be the S3 API URL of a Cloudflare R2 account: https://<account id>.r2.cloudflarestorage.com',
    code: 'VALIDATION_ERROR',
    field: 'endpoint',
  };

  const r2BucketMismatchError = {
    error: 'The bucket name at the end of the S3 API URL is not the bucket entered',
    code: 'VALIDATION_ERROR',
    field: 'bucket',
  };

  const invalidStorageAllowedHostsError = {
    error: `allowedPrivateHosts must be at most ${String(MAX_ALLOWED_PRIVATE_HOSTS)} hostnames or IP addresses without scheme or port, and no link-local, cloud metadata or other unroutable address`,
    code: 'VALIDATION_ERROR',
    field: 'allowedPrivateHosts',
  };

  const missingStorageRegionError = {
    error: 'region is required for AWS S3',
    code: 'VALIDATION_ERROR',
    field: 'region',
  };

  // Save S3 storage settings (encrypts credentials)
  app.put(
    '/settings/s3',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Save S3 storage settings',
        operationId: 'updateS3Settings',
        description:
          'Saves the storage provider, bucket, region and credentials. A credential left out keeps the stored one, except with a new provider or endpoint, which takes both credentials. A change of the provider or the endpoint decides where the credentials are sent, so it needs a fresh proof from a signed-in session (an API key gets 403 SESSION_REQUIRED).',
        security: [{ bearerAuth: [] }],
        body: zodSchema(s3SettingsBody),
        response: {
          200: successResponse,
          400: errorWith(
            'Invalid storage endpoint or private hosts, a missing region or credential, or a missing or wrong proof',
            [ERROR_CODES.PRIVATE_URL, ERROR_CODES.VALIDATION_ERROR, ...SESSION_PROOF_ERROR_CODES],
            {
              ...sessionProofErrorFields,
              field: z
                .enum([
                  'allowedPrivateHosts',
                  'endpoint',
                  'bucket',
                  'region',
                  'accessKeyId',
                  'secretAccessKey',
                ])
                .optional()
                .describe(
                  'The refused field: the private hosts list, an R2 endpoint, an R2 URL naming another bucket, a missing region for AWS S3, or a missing credential',
                ),
            },
          ),
          403: errorWith('API key changing the provider or endpoint', [
            ERROR_CODES.SESSION_REQUIRED,
          ]),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
          500: errorWith('Encryption key missing', [ERROR_CODES.ENCRYPTION_KEY_MISSING]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      const body = request.body as z.infer<typeof s3SettingsBody>;
      const encryptionKey = apiConfig.SETTINGS_ENCRYPTION_KEY;
      if (encryptionKey === '') {
        await reply.status(500).send({
          error: 'SETTINGS_ENCRYPTION_KEY not configured on server',
          code: 'ENCRYPTION_KEY_MISSING',
        });
        return;
      }

      // AWS S3 clears the endpoint settings, so a later switch starts empty.
      const provider = body.provider ?? 's3';
      // An S3-compatible provider may leave the region empty (stored empty,
      // signed with us-east-1 by the storage loader); AWS S3 needs one, and
      // Cloudflare R2 always uses auto.
      const region = provider === 'r2' ? R2_REGION : (body.region ?? '').trim();
      if (effectiveStorageRegion(provider, region) == null) {
        await reply.status(400).send(missingStorageRegionError);
        return;
      }
      let endpoint = '';
      let allowedPrivateHosts: string[] = [];
      if (provider === 'r2') {
        // One public host per account, so no private hosts list applies.
        const validEndpoint = validateR2Endpoint(body.endpoint);
        if (validEndpoint == null) {
          await reply.status(400).send(invalidR2EndpointError);
          return;
        }
        // A bucket name pasted after the URL must be the bucket entered.
        const pastedBucket = r2EndpointBucket(body.endpoint);
        if (pastedBucket != null && pastedBucket !== body.bucket.trim()) {
          await reply.status(400).send(r2BucketMismatchError);
          return;
        }
        endpoint = validEndpoint;
      } else if (provider === 's3-compatible') {
        const hosts = parseStorageAllowedPrivateHosts(body.allowedPrivateHosts ?? []);
        if (hosts == null) {
          await reply.status(400).send(invalidStorageAllowedHostsError);
          return;
        }
        const validEndpoint = validateStorageEndpoint(body.endpoint, hosts);
        if (validEndpoint == null) {
          await reply.status(400).send(invalidStorageEndpointError);
          return;
        }
        endpoint = validEndpoint;
        allowedPrivateHosts = hosts;
      }

      const written: SettingWrite[] = [
        { key: 's3.provider', value: provider },
        { key: 's3.endpoint', value: endpoint },
        {
          key: 's3.forcePathStyle',
          // R2 always addresses the bucket in the path, so it stores true.
          value:
            provider === 'r2' || (provider === 's3-compatible' && body.forcePathStyle === true),
        },
        { key: 's3.allowedPrivateHosts', value: allowedPrivateHosts },
        { key: 's3.bucket', value: body.bucket },
        { key: 's3.region', value: region },
      ];
      // A credential left out keeps the stored one (a form sends only the
      // credentials its user edited, so a rotated key is not put back).
      const credentials = [
        { key: 's3.accessKeyIdEnc', field: 'accessKeyId', value: body.accessKeyId },
        { key: 's3.secretAccessKeyEnc', field: 'secretAccessKey', value: body.secretAccessKey },
      ] as const;
      for (const credential of credentials) {
        if (credential.value !== undefined) {
          written.push({
            key: credential.key,
            value: encryptString(credential.value, encryptionKey),
          });
        }
      }

      const storedValue = (stored: Map<string, unknown>, key: string): unknown =>
        stored.get(key) ?? STORAGE_ENDPOINT_SETTING_DEFAULTS[key];

      let proven = false;
      const saved = await saveCheckedSettings('s3.', async (stored) => {
        // The provider and the endpoint decide where the stored credentials are
        // sent, so changing them takes a fresh proof from a session (a stolen
        // session alone must not point storage at another host), and an API key
        // cannot change them.
        const destinationChanged =
          storedValue(stored, 's3.provider') !== provider ||
          storedValue(stored, 's3.endpoint') !== endpoint;
        if (destinationChanged && isApiKeyRequest(request)) {
          await reply.status(403).send({
            error: 'The storage provider and endpoint change only from a signed-in session',
            code: 'SESSION_REQUIRED',
          });
          return null;
        }
        // A stored credential never follows a new destination, and a missing
        // one cannot be kept.
        for (const credential of credentials) {
          if (credential.value !== undefined) continue;
          const kept = stored.get(credential.key);
          if (destinationChanged || typeof kept !== 'string' || kept === '') {
            await reply.status(400).send({
              error: `${credential.field} is required when none is stored or the provider or endpoint changes`,
              code: 'VALIDATION_ERROR',
              field: credential.field,
            });
            return null;
          }
        }
        if (destinationChanged && !proven) {
          if (!(await requireSessionProof(request, reply, body.proof))) return null;
          proven = true;
        }
        return { written };
      });
      if (saved == null) return;
      const { before: beforeMap } = saved;
      clearObjectStorageCache();

      // A storage endpoint setting without a row reads as its default, so
      // writing the default (an AWS S3 install saving again) is no change.
      const actor = getAuditActor(request);
      await Promise.allSettled(
        written
          .filter(
            ({ key, value }) =>
              JSON.stringify(storedValue(beforeMap, key)) !== JSON.stringify(value),
          )
          .map(({ key, value }) =>
            writeAudit(
              { table: settingAuditLog, idColumn: 'setting_key' },
              {
                entityId: key,
                entityIdSnapshot: key,
                action: 'updated',
                ...actor,
                before: { key, value: beforeMap.get(key) },
                after: { key, value },
              },
              db,
              request.log,
            ),
          ),
      );

      return { success: true };
    },
  );

  // Test the storage connection (S3 lists at most one object)
  app.post(
    '/settings/s3/test',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Test S3 connection',
        operationId: 'testS3Connection',
        security: [{ bearerAuth: [] }],
        response: {
          200: successResponse,
          400: errorWith('Bad request', [
            ERROR_CODES.STORAGE_CONNECTION_FAILED,
            ERROR_CODES.STORAGE_NOT_CONFIGURED,
          ]),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      const storage = await getObjectStorage();
      if (storage == null) {
        await reply
          .status(400)
          .send({ error: 'S3 not configured', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }

      try {
        await storage.testConnection();
        return { success: true };
      } catch (err) {
        // The provider's message can name internal hosts or addresses, so it
        // stays in the server log.
        request.log.warn({ err }, 'Storage connection test failed');
        await reply
          .status(400)
          .send({ error: 'Storage connection failed', code: 'STORAGE_CONNECTION_FAILED' });
        return;
      }
    },
  );

  const smtpSettingsBody = z.object({
    host: z
      .string()
      .trim()
      .max(253)
      .regex(
        /^[A-Za-z0-9.:[\]-]*$/,
        'host must be a host name or IP address without scheme or port',
      )
      .optional()
      .describe(
        'Left out keeps the stored one. Mail server host name or IP address, without scheme or port. Empty turns email off. A change of the host or the port needs a fresh proof from a signed-in session and clears the stored password unless a new one is sent',
      ),
    port: z
      .number()
      .int()
      .min(1)
      .max(65535)
      .optional()
      .describe(
        'Mail server port: 465 connects with TLS, any other port offers STARTTLS. Left out keeps the stored one',
      ),
    username: z
      .string()
      .max(320)
      .optional()
      .describe('User name for SMTP authentication, empty for none. Left out keeps the stored one'),
    password: z
      .string()
      .max(1024)
      .optional()
      .describe(
        'Password for SMTP authentication, stored encrypted. Left out keeps the stored one while the host and port stay; with a new host or port, a password left out is cleared. Empty clears it. A new password needs the host and the port it is for in the same request',
      ),
    from: z
      .string()
      .trim()
      .max(320)
      .optional()
      .describe('Sender address of every email. Left out keeps the stored one'),
    proof: factorProof
      .optional()
      .describe(
        'Fresh proof of the account, required from a signed-in session when the host or the port changes',
      ),
  });

  // Save the mail server settings (encrypts the password)
  app.put(
    '/settings/smtp',
    {
      onRequest: [authorize('settings.system:write')],
      preValidation: [refuseUnmeantFields(smtpSettingsBody)],
      schema: {
        tags: ['Settings'],
        summary: 'Save mail server settings',
        operationId: 'updateSmtpSettings',
        description:
          'Saves the SMTP host, port, user name, password and sender address. A field left out keeps its stored value. The host and port decide where the password and every email (password resets, sign-in codes, verification links) are sent, so changing either needs a fresh proof from a signed-in session (an API key gets 403 SESSION_REQUIRED), and the stored password does not follow a new host or port: it is cleared unless a new one is sent with the change. A password left out otherwise keeps the stored one.',
        security: [{ bearerAuth: [] }],
        body: zodSchema(smtpSettingsBody),
        response: {
          200: successResponse,
          400: errorWith(
            'Invalid mail server settings, or a missing or wrong proof',
            [...SESSION_PROOF_ERROR_CODES],
            sessionProofErrorFields,
          ),
          403: errorWith('API key changing the host or port', [ERROR_CODES.SESSION_REQUIRED]),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
          500: errorWith('Encryption key missing', [ERROR_CODES.ENCRYPTION_KEY_MISSING]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, settingNotFound))) return;
      const body = parseZodRequest(smtpSettingsBody, request.body);
      const encryptionKey = apiConfig.SETTINGS_ENCRYPTION_KEY;
      if (body.password !== undefined && body.password !== '' && encryptionKey === '') {
        await reply.status(500).send({
          error: 'SETTINGS_ENCRYPTION_KEY not configured on server',
          code: 'ENCRYPTION_KEY_MISSING',
        });
        return;
      }

      // A password goes to the host and port it was typed for, never to ones
      // somebody else stored meanwhile.
      if (
        body.password !== undefined &&
        body.password !== '' &&
        (body.host === undefined || body.port === undefined)
      ) {
        await reply.status(400).send({
          error: 'A new password needs the host and the port it is for',
          code: 'VALIDATION_ERROR',
          details: { password: 'Send host and port with it' },
        });
        return;
      }

      let proven = false;
      const saved = await saveCheckedSettings('smtp.', async (stored) => {
        const storedHost = stored.get('smtp.host');
        const storedPort = stored.get('smtp.port');
        const storedPassword = stored.get('smtp.passwordEnc');

        // The host and port decide where the stored password and every email go,
        // so changing them takes a fresh proof from a session (a stolen session
        // alone must not point mail at another server), and an API key cannot
        // change them.
        const destinationChanged =
          (body.host !== undefined &&
            (typeof storedHost === 'string' ? storedHost.trim().toLowerCase() : '') !==
              body.host.toLowerCase()) ||
          (body.port !== undefined && Number(storedPort || DEFAULT_SMTP_PORT) !== body.port);
        if (destinationChanged && isApiKeyRequest(request)) {
          await reply.status(403).send({
            error: 'The mail server host and port change only from a signed-in session',
            code: 'SESSION_REQUIRED',
          });
          return null;
        }
        if (destinationChanged && !proven) {
          if (!(await requireSessionProof(request, reply, body.proof))) return null;
          proven = true;
        }

        const written: SettingWrite[] = [
          { key: 'smtp.host', value: body.host },
          { key: 'smtp.port', value: body.port },
          { key: 'smtp.username', value: body.username },
          { key: 'smtp.from', value: body.from },
        ].filter(({ value }) => value !== undefined);
        // The password is written first, in one transaction with the host, so a
        // new host never meets the old password.
        if (body.password !== undefined) {
          written.unshift({
            key: 'smtp.passwordEnc',
            value: body.password === '' ? '' : encryptString(body.password, encryptionKey),
          });
        } else if (
          destinationChanged &&
          typeof storedPassword === 'string' &&
          storedPassword !== ''
        ) {
          // A stored password never follows a new host or port.
          written.unshift({ key: 'smtp.passwordEnc', value: '' });
        }
        return { written };
      });
      if (saved == null) return;
      const { before: beforeMap, written } = saved;
      await invalidateNotificationSettings();

      // The audit redacts the encrypted password (an `*Enc` key).
      const actor = getAuditActor(request);
      await Promise.allSettled(
        written
          .filter(({ key, value }) => JSON.stringify(beforeMap.get(key)) !== JSON.stringify(value))
          .map(({ key, value }) =>
            writeAudit(
              { table: settingAuditLog, idColumn: 'setting_key' },
              {
                entityId: key,
                entityIdSnapshot: key,
                action: 'updated',
                ...actor,
                before: { key, value: beforeMap.get(key) },
                after: { key, value },
              },
              db,
              request.log,
            ),
          ),
      );

      return { success: true };
    },
  );
}
