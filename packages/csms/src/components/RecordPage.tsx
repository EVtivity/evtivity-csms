// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Fragment } from 'react';
import { useParams } from 'react-router';

/**
 * The page of one record, for every route with a parameter (`sites/:id`). The
 * router keeps a page mounted when only its parameter changes (Prev and Next,
 * a link to another record), and with it an open form, what was typed in it
 * and the state of its last save. Another record is another page: it starts
 * empty, so nothing typed for one record is saved to the next.
 */
export function RecordPage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <Fragment key={JSON.stringify(useParams())}>{children}</Fragment>;
}
