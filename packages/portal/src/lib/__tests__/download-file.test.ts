// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadApiFile } from '../download-file';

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
    await downloadApiFile('/v1/portal/invoices/i1/pdf', 'list.csv');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/auth/refresh');
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('/v1/portal/invoices/i1/pdf');
    expect(saved).toEqual(['list.csv']);
  });

  it('saves nothing for an answer that is not the file, and gives its code', async () => {
    stub(new Response('{"code":"INTERNAL_ERROR"}', { status: 500 }));
    await expect(downloadApiFile('/v1/portal/invoices/i1/pdf', 'list.csv')).rejects.toMatchObject({
      status: 500,
      body: { code: 'INTERNAL_ERROR' },
    });
    expect(saved).toEqual([]);
  });

  it('can take the name from the reply', async () => {
    const headers = { 'content-disposition': 'attachment; filename="INV-1.xml"' };
    stub(new Response('<x/>', { status: 200, headers }));
    await downloadApiFile(
      '/v1/portal/invoices/i1/pdf',
      (h) => h.get('content-disposition')?.split('"')[1] ?? '',
    );
    expect(saved).toEqual(['INV-1.xml']);
  });
});
