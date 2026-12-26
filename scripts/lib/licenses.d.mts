// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

export interface ShippedPackage {
  name: string;
  version: string;
  field: string | undefined;
  installed: boolean;
  found: string[];
  notFree: string[];
  problem: string | null;
}

export interface Review {
  name: string;
  version: string;
  reason: string;
}

export const FREE: ReadonlySet<string>;
export const REVIEWED: readonly Review[];
export function readLicenceText(text: string): { found: string[]; notFree: string[] };
export function isFreeExpression(field: unknown): boolean;
export function shippedPackages(root: string): ShippedPackage[];
export function reviewOf(
  pkg: Pick<ShippedPackage, 'name' | 'version'>,
  reviewed?: readonly Review[],
): Review | undefined;
