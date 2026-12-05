// Types for einvoice-validators.mjs, which plain node runs without a build step.

export const DOWNLOAD_TIMEOUT_MS: number;
export const DOWNLOAD_MAX_BYTES: number;
export function downloadLimited(
  url: string,
  options?: { timeoutMs?: number; maxBytes?: number; fetchImpl?: typeof fetch },
): Promise<Buffer>;
export function validatorsDir(): string;
export function ensureValidators(): Promise<string>;
