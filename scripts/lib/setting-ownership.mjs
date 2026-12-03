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

// Key groups, matched by their dotted prefix.
export const DEPLOYMENT_SETTING_PREFIXES = Object.freeze(['s3.', 'mobile.']);

export function isDeploymentSetting(key) {
  if (key.endsWith('Enc')) return true;
  if (DEPLOYMENT_SETTING_KEYS.has(key)) return true;
  return DEPLOYMENT_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}
