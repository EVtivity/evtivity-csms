// Types for compose-database-url.mjs, which plain node runs without a build step.

export function envFiles(root?: string): string[];
export function envFileValue(name: string, root?: string): string | null;
export function composeDatabaseUrl(database?: string, root?: string): string;
