// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { formatNumber } from '@/lib/formatting';

const kw = (value: number): string => `${formatNumber(value, 1)} kW`;

/** Why the Safety Margin field cannot be saved, or null. The server applies the same rule. */
export function safetyMarginError(
  t: TFunction,
  text: string,
  capacityKw: number | null,
): string | null {
  const margin = Number(text);
  if (text.trim() === '') return t('validation.required');
  if (!Number.isFinite(margin)) return t('validation.invalidNumber');
  if (margin < 0) return t('validation.min', { min: 0 });
  if (margin > 0 && capacityKw != null && margin >= capacityKw) {
    return t('loadManagement.safetyMarginTooLarge', { capacity: kw(capacityKw) });
  }
  return null;
}

interface MarginNode {
  maxContinuousKw: number;
  safetyMarginKw: number;
}

/** What the safety margin leaves of the capacity, kW. */
export function limitAfterMargin(node: MarginNode): number {
  return Math.max(0, node.maxContinuousKw - node.safetyMarginKw);
}

/** Every panel and transformer whose safety margin leaves nothing for charging. */
export function nodesWithoutLimit<T extends MarginNode & { childPanels?: T[] }>(
  nodes: readonly T[],
): T[] {
  return nodes.flatMap((node) => [
    ...(node.safetyMarginKw > 0 && limitAfterMargin(node) === 0 ? [node] : []),
    ...nodesWithoutLimit(node.childPanels ?? []),
  ]);
}
