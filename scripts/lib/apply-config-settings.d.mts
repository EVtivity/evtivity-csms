// Types for apply-config-settings.mjs, which plain node runs without a build step.

export interface ApplyConfigSettingsSql {
  begin(fn: (tx: ApplyConfigSettingsSql) => Promise<unknown>): Promise<unknown>;
  json(value: unknown): unknown;
  (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): PromiseLike<Array<Record<string, unknown>>>;
}

export class ApplyConfigSettingsError extends Error {}

export function classifyConfigSettings(settings: Record<string, unknown>): {
  apply: Array<[string, unknown]>;
  ignored: string[];
};

export function typedDeploymentSettingKeys(): Array<[string, 'boolean' | 'number' | 'list']>;

export function checkIgnoredSettingNames(names: unknown): string[];

export function ignoredSettingsMessage(keys: readonly string[]): string;

export function applyConfigSettings(
  sql: ApplyConfigSettingsSql,
  options: {
    settings: unknown;
    ignoredNames?: unknown;
    encryptionKey: string | undefined;
    now?: Date;
  },
): Promise<{
  appliedKeys: string[];
  ignoredKeys: string[];
  changed: number;
  /** A new reCAPTCHA Secret Key switched reCAPTCHA off. */
  recaptchaSwitchedOff: boolean;
}>;
