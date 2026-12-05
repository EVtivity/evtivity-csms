// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

// The validator fetch is a test-only root script kept out of the images (.dockerignore), so it is
// loaded by path at run time, never as a static import the image builds would have to resolve.
interface ValidatorScript {
  downloadLimited(
    url: string,
    options?: { timeoutMs?: number; maxBytes?: number; fetchImpl?: typeof fetch },
  ): Promise<Buffer>;
}
const scriptUrl = new URL('../../../../scripts/einvoice-validators.mjs', import.meta.url).href;
const { downloadLimited } = (await import(scriptUrl)) as ValidatorScript;

function answer(chunks: Uint8Array[], headers: Record<string, string> = {}): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.close();
          },
        }),
        { headers },
      ),
    );
}

// Security review OO-I2: the validator fetch stops a slow or oversized answer.
describe('validator download limits', () => {
  it('returns the body within the cap', async () => {
    const bytes = await downloadLimited('https://example.test/a.zip', {
      fetchImpl: answer([new Uint8Array([1, 2]), new Uint8Array([3])]),
      maxBytes: 3,
    });
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it('stops a body over the cap, declared or streamed', async () => {
    await expect(
      downloadLimited('https://example.test/a.zip', {
        fetchImpl: answer([new Uint8Array(2), new Uint8Array(2)]),
        maxBytes: 3,
      }),
    ).rejects.toThrow('more than 3 bytes');
    await expect(
      downloadLimited('https://example.test/a.zip', {
        fetchImpl: answer([new Uint8Array(1)], { 'content-length': '10' }),
        maxBytes: 3,
      }),
    ).rejects.toThrow('over the cap');
  });

  it('gives up on an answer slower than the timeout', async () => {
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error);
        });
      })) as typeof fetch;
    await expect(
      downloadLimited('https://example.test/a.zip', { fetchImpl: hanging, timeoutMs: 20 }),
    ).rejects.toThrow();
  });
});
