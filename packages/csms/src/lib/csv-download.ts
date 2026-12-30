// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A CSV file built in the browser from data the page already holds, for an
// Export CSV button that has no export route. The cells are written as the
// server exports write them (`csvEscape`): a cell that a spreadsheet would read
// as a formula gets a leading quote, which the imports take away again.

import { csvEscape } from '@evtivity/lib/csv-escape';
import { refusedWrite, sessionFetch } from '@/lib/api';

/** The CSV text of a header row and data rows (CRLF line ends). */
export function buildCsvText(headers: readonly string[], rows: readonly unknown[][]): string {
  return [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n') + '\r\n';
}

/**
 * Reads a file the API builds (an export route, a PDF), with the renewal of an expired session.
 * An answer that is not the file throws, so nobody saves an error as the file.
 */
export async function fetchApiFile(path: string): Promise<Response> {
  const res = await sessionFetch(path, {});
  if (!res.ok) throw await refusedWrite(res);
  return res;
}

/** The name the API gives the file, else `fallback`. */
export function apiFileName(headers: Headers, fallback: string): string {
  return /filename="([^"]+)"/.exec(headers.get('content-disposition') ?? '')?.[1] ?? fallback;
}

/**
 * Downloads a file the API builds and saves it under `fileName`, which can depend on the reply
 * (`apiFileName`). Every download of the app goes through it.
 */
export async function downloadApiFile(
  path: string,
  fileName: string | ((headers: Headers) => string),
): Promise<Headers> {
  const res = await fetchApiFile(path);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await res.blob());
  link.download = typeof fileName === 'string' ? fileName : fileName(res.headers);
  link.click();
  URL.revokeObjectURL(link.href);
  return res.headers;
}

/** Saves the CSV text as a file. */
export function downloadCsv(fileName: string, text: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(link.href);
}
