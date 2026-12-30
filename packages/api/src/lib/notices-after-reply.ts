// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Notices sent at the same time: enough to finish soon, few enough for the mail server. */
const AT_ONCE = 5;

const running = new Set<Promise<void>>();

/**
 * Sends the notices of a change that is stored already, a few at a time, without holding the answer
 * back. For a change of many rows: one email takes the mail server up to seconds. A notice never
 * throws (`notifyDriver` logs its failure); one that does ends only itself.
 */
export function noticesAfterReply(notices: readonly (() => Promise<void>)[]): void {
  if (notices.length === 0) return;
  const queue = notices.values();
  const send = async (): Promise<void> => {
    for (const notice of queue) await notice().catch(() => undefined);
  };
  const all = Promise.all(Array.from({ length: AT_ONCE }, send)).then(() => undefined);
  running.add(all);
  void all.finally(() => running.delete(all));
}

/** Waits for the notices under way: the server closes only after them. */
export async function noticesSent(): Promise<void> {
  while (running.size > 0) await Promise.all(running);
}
