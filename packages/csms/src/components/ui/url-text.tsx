// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * A web address shown in full: it breaks after a slash, and inside a part (a station name) only
 * when that part alone is wider than the line.
 */
export function UrlText({ url }: { url: string }): React.JSX.Element {
  return (
    <>
      {(url.match(/[^/]*\/+|[^/]+$/g) ?? []).map((part, i) => (
        <span key={i} className="inline-block max-w-full wrap-anywhere">
          {part}
        </span>
      ))}
    </>
  );
}
