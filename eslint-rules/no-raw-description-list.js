// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * A label and value list is the shared `DescriptionList` and `DescriptionItem`
 * (`components/ui/description-list.tsx` in each app), never a raw `<dl>`,
 * `<dt>` or `<dd>`. Enabled for the CSMS and portal sources outside
 * `components/ui`.
 */
const TAGS = new Set(['dl', 'dt', 'dd']);

export const noRawDescriptionList = {
  meta: {
    type: 'problem',
    docs: { description: 'Use the shared DescriptionList instead of a raw dl, dt or dd.' },
    schema: [],
    messages: {
      rawList:
        'Use DescriptionList and DescriptionItem from @/components/ui/description-list instead of a raw <{{tag}}>.',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type === 'JSXIdentifier' && TAGS.has(node.name.name)) {
          context.report({ node, messageId: 'rawList', data: { tag: node.name.name } });
        }
      },
    };
  },
};
