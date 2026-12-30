// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Gives a text field the width of a text (its placeholder, its picked value) where the layout
 * leaves the width to the content, such as `ListFilterBar`: an input alone is always about 20
 * characters wide and cuts the rest. It has no height, and it wraps, so it never keeps the field
 * from shrinking in a narrow place. The text is drawn by CSS: it is no second text on the page.
 */
export function TextSizer({ text }: { text: string | undefined }): React.JSX.Element | null {
  if (text == null || text === '') return null;
  return (
    <span
      aria-hidden="true"
      data-text={text}
      // The room of the field's icons at both ends, and its border.
      className="invisible block h-0 overflow-hidden px-10 text-sm before:content-[attr(data-text)]"
    />
  );
}
