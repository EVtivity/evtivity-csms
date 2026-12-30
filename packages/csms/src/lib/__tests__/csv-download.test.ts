// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import { csvEscape } from '@evtivity/lib/csv-escape';
import { apiFileName, buildCsvText, downloadApiFile, downloadCsv } from '../csv-download';

describe('csv-download', () => {
  it('quotes separators and doubles quotes', () => {
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(42)).toBe('42');
  });

  it('neutralises formulas at the start and after a semicolon or TAB', () => {
    expect(csvEscape('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvEscape('-North')).toBe("'-North");
    expect(csvEscape('x; =1')).toBe('"x; \'=1"');
  });

  it('builds CRLF rows with a header', () => {
    expect(buildCsvText(['a', 'b'], [[1, 'x']])).toBe('a,b\r\n1,x\r\n');
  });

  it('writes the cells as the server exports do', () => {
    expect(buildCsvText(['a'], [['=1'], ["'=1"]])).toBe("a\r\n'=1\r\n''=1\r\n");
  });

  it('writes an object as quoted JSON and leaves numbers and booleans alone', () => {
    expect(csvEscape({ a: 1 })).toBe('"{""a"":1}"');
    expect(csvEscape(['=x'])).toBe('"[""=x""]"');
    expect(csvEscape(-5)).toBe('-5');
    expect(csvEscape(true)).toBe('true');
  });

  it('saves the text as a CSV file under its name', () => {
    const created: Blob[] = [];
    const revoked: string[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: (b: Blob) => {
          created.push(b);
          return 'blob:csv';
        },
        revokeObjectURL: (u: string) => {
          revoked.push(u);
        },
      }),
    );
    const names: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    downloadCsv('terminals.csv', 'a\r\n');
    expect(names).toEqual(['terminals.csv']);
    expect(created[0]?.type).toBe('text/csv;charset=utf-8');
    expect(revoked).toEqual(['blob:csv']);
    click.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe('downloadApiFile', () => {
  const saved: string[] = [];
  function stub(...replies: Response[]): ReturnType<typeof vi.fn> {
    saved.length = 0;
    const fetchMock = vi.fn();
    for (const reply of replies) fetchMock.mockResolvedValueOnce(reply);
    vi.stubGlobal('fetch', fetchMock);
    URL.createObjectURL = () => 'blob:file';
    URL.revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download);
    });
    return fetchMock;
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renews an expired session and saves the file', async () => {
    const fetchMock = stub(
      new Response(null, { status: 401 }),
      new Response('{}', { status: 200 }),
      new Response('a,b', { status: 200 }),
    );
    await downloadApiFile('/v1/tokens/export', 'list.csv');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/auth/refresh');
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('/v1/tokens/export');
    expect(saved).toEqual(['list.csv']);
  });

  it('saves nothing for an answer that is not the file, and gives its code', async () => {
    stub(new Response('{"code":"INTERNAL_ERROR"}', { status: 500 }));
    await expect(downloadApiFile('/v1/tokens/export', 'list.csv')).rejects.toMatchObject({
      status: 500,
      body: { code: 'INTERNAL_ERROR' },
    });
    expect(saved).toEqual([]);
  });

  it('can take the name from the reply', async () => {
    const headers = { 'content-disposition': 'attachment; filename="INV-1.xml"' };
    stub(new Response('<x/>', { status: 200, headers }));
    await downloadApiFile('/v1/tokens/export', (h) => apiFileName(h, 'fallback'));
    expect(saved).toEqual(['INV-1.xml']);
  });
});
