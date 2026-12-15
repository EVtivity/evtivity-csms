// Types for shared-package-guard.mjs, which plain node runs without a build step.

export interface SharedPackageAllowList {
  /** npm packages the package may depend on at runtime. */
  allowedDeps: string[];
  /** node: builtins the package may import. */
  allowedNode: string[];
}

export function sourceFiles(pkgDir: string): string[];
export function moduleSpecifiers(fileName: string, text: string): string[];
export function sharedPackageViolations(pkgDir: string, allow: SharedPackageAllowList): string[];
export function exportEntries(pkgDir: string): string[];
export function bundleInputsOutside(
  pkgDir: string,
  allow: SharedPackageAllowList,
): Promise<string[]>;

export const GITHUB_PACKAGES_REGISTRY: string;
export function publishManifestViolations(pkgDir: string, rootVersion: string): string[];
export function stagedManifest(
  source: Record<string, unknown>,
  version: string,
): {
  name: string;
  version: string;
  exports: Record<string, { types: string; import: string }>;
  dependencies?: Record<string, string>;
  [key: string]: unknown;
};
export const REQUIRED_PACKAGE_FILES: readonly string[];
export function missingPackageFiles(files: readonly string[]): string[];
export function publishTag(version: string): string;
export function ts7Violations(pkgDir: string, configNames?: string[]): string[];
