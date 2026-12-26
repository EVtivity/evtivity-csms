// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Tooltip } from '@/components/ui/tooltip';

/** False when the name is the code in other letters (`Updated` and `updated`). */
function codeSaysMore(name: string, code: string): boolean {
  const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return plain(name) !== plain(code);
}

/**
 * A stored code under its plain name (`lib/plain-names.ts`). The code itself is
 * the tooltip, so support can still find it in a log and no list shows raw words.
 */
export function PlainName({ name, code }: { name: string; code: string }): React.JSX.Element {
  if (!codeSaysMore(name, code)) return <span>{name}</span>;
  return (
    <Tooltip content={code}>
      <span data-code={code}>{name}</span>
    </Tooltip>
  );
}
