// Which settings deployment values (Helm appSettings, CDK appSettings) may write.
// Deployment settings are secrets, object storage, the mobile app build and a few
// network limits. Every other setting belongs to the CSMS Settings pages: the
// database is its only home, and a value for it in deployment values is ignored.
// A new setting is a dashboard setting unless it is added here.

// The result of the last apply (when, which keys it wrote, which it ignored), written
// by the apply script only and shown in the System Information dialog.
export const DEPLOYMENT_VALUES_SETTING_KEY = 'system.deploymentValues';

// Exact database keys.
export const DEPLOYMENT_SETTING_KEYS = Object.freeze(
  new Set([
    DEPLOYMENT_VALUES_SETTING_KEY,
    'notifications.webhookAllowedPrivateHosts',
    'guest.startsPerIpPerHour',
    'guest.declinesPerIpPerHour',
    'system.updateCheckEnabled',
  ]),
);

// The encrypted settings deployment values pass (Helm appSettings.sensitive, the
// chart's Secret). Any other *Enc key (sso.certEnc, server managed secrets such as
// pnc.local.caEnc or notifications.webhookSigningSecretEnc) is a dashboard setting
// with its own route, fresh proof, notice and audit, so it is ignored here.
export const DEPLOYMENT_SECRET_KEYS = Object.freeze(
  new Set([
    'adyen.apiKeyEnc',
    'adyen.hmacKeyEnc',
    'adyen.hmacKeyPreviousEnc',
    'adyen.webhookPasswordEnc',
    'ai.anthropic.apiKeyEnc',
    'ai.deepseek.apiKeyEnc',
    'ai.gemini.apiKeyEnc',
    'ai.openai.apiKeyEnc',
    'ftp.passwordEnc',
    'googleMaps.apiKeyEnc',
    'mobile.attestation.android.serviceAccountEnc',
    'pnc.hubject.clientSecretEnc',
    's3.accessKeyIdEnc',
    's3.secretAccessKeyEnc',
    'security.recaptcha.secretKeyEnc',
    'smtp.passwordEnc',
    'stripe.connectWebhookSecretEnc',
    'stripe.secretKeyEnc',
    'stripe.webhookSecretEnc',
    'twilio.authTokenEnc',
  ]),
);

// Key groups of plain settings, matched by their dotted prefix.
export const DEPLOYMENT_SETTING_PREFIXES = Object.freeze(['s3.', 'mobile.']);

export function isDeploymentSetting(key) {
  if (key.endsWith('Enc')) return DEPLOYMENT_SECRET_KEYS.has(key);
  if (DEPLOYMENT_SETTING_KEYS.has(key)) return true;
  return DEPLOYMENT_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}
