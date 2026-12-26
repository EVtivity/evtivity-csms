// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which layers of drawn elements the designer shows. One setting per site and
// browser (a per-viewer convenience in local storage); a hidden layer is not
// drawn and not picked.

import { useCallback, useState } from 'react';
import { tryParseJson } from '@evtivity/lib/safe-json';
import { LAYERS, type Layer } from '@evtivity/lib/site-layout-design';

const storageKey = (siteKey: string): string => `layout-designer-layers:${siteKey}`;

function readHidden(siteKey: string): Set<Layer> {
  try {
    const list = tryParseJson(localStorage.getItem(storageKey(siteKey)));
    return new Set(
      Array.isArray(list) ? list.filter((l): l is Layer => LAYERS.includes(l as Layer)) : [],
    );
  } catch (err) {
    console.warn('Reading the layout designer layers failed, showing every layer', err);
    return new Set();
  }
}

/** The hidden layers of a site and a setter that keeps them for this browser. */
export function useHiddenLayers(
  siteKey: string,
): [ReadonlySet<Layer>, (layer: Layer, shown: boolean) => void] {
  const [hidden, setHidden] = useState(() => readHidden(siteKey));
  const set = useCallback(
    (layer: Layer, shown: boolean) => {
      setHidden((prev) => {
        const next = new Set(prev);
        if (shown) next.delete(layer);
        else next.add(layer);
        try {
          localStorage.setItem(storageKey(siteKey), JSON.stringify([...next]));
        } catch (err) {
          console.warn('Keeping the layout designer layers failed', err);
        }
        return next;
      });
    },
    [siteKey],
  );
  return [hidden, set];
}
