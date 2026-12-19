// Types for load-rules-duplicate-guard.mjs, which plain node runs without a build step.

export const MIN_TOKENS: number;

export interface RulesInventory {
  /** Exported value name to its module file, relative to the package src folder. */
  names: Map<string, string>;
  /** Masked function body fingerprint to `<module>#<function>` and the fingerprint with literals as written. */
  functions: Map<string, { label: string; exact: string }>;
  /** File fingerprint to its module file. */
  files: Map<string, string>;
}

export function codeFiles(dir: string): string[];
export function tokenShape(text: string, isTsx?: boolean, masked?: boolean): string[];
export function functionsOf(
  file: string,
  text: string,
  source?: import('typescript').SourceFile,
): Array<{ name: string; line: number; fingerprint: string | null; readonly exact: string }>;
export function topLevelConstants(
  file: string,
  text: string,
  source?: import('typescript').SourceFile,
): string[];
export function exportedValueNames(file: string, text: string): string[];
export function rulesInventory(rulesSrc: string): RulesInventory;
export function duplicateFindings(options: {
  rulesSrc: string;
  files: string[];
  root: string;
  allowedNames?: Record<string, string>;
}): string[];
