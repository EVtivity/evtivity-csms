// Types for typescript-native.mjs, which plain node runs without a build step.

export function nativeTsc(fromUrl?: string): { path: string; version: string };
