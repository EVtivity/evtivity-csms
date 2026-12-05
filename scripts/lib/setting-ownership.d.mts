// Types for setting-ownership.mjs, which plain node runs without a build step.

export const DEPLOYMENT_VALUES_SETTING_KEY: 'system.deploymentValues';
export const DEPLOYMENT_SECRET_KEYS: ReadonlySet<string>;
export const DEPLOYMENT_SETTING_KEYS: ReadonlySet<string>;
export const DEPLOYMENT_SETTING_PREFIXES: readonly string[];
export function isDeploymentSetting(key: string): boolean;
