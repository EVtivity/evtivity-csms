// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

const DOMAINS = [
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'gmx.de',
  'gmx.net',
  'gmx.at',
  'web.de',
  't-online.de',
  'freenet.de',
  'hotmail.de',
  'hotmail.es',
  'yahoo.es',
  'yahoo.de',
  'outlook.de',
  'outlook.es',
  'qq.com',
  '163.com',
  '126.com',
];
const KNOWN = new Set(DOMAINS);

/** Mistyped `.com` endings that are no top-level domain. */
const NO_TOP_LEVEL_DOMAIN = /\.(?:con|cmo|ocm|vom|xom|comm)$/;

/** Whether one letter is missing, too many or wrong, or two neighbours are swapped. */
function oneTypo(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const restA = a.slice(i);
  const restB = b.slice(i);
  return (
    restA.slice(1) === restB.slice(1) ||
    restA.slice(1) === restB ||
    restA === restB.slice(1) ||
    (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
  );
}

/**
 * The address a driver probably meant ("walt@gmial.com" to "walt@gmail.com"), null when
 * the domain is known or no well known one is a single typo away. Domains shorter
 * than seven characters are not compared, so a short real domain is never called a typo.
 */
export function suggestEmail(value: string): string | null {
  const email = value.trim();
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const typed = email.slice(at + 1).toLowerCase();
  if (KNOWN.has(typed) || !typed.includes('.') || typed.endsWith('.')) return null;
  const domain = typed.replace(NO_TOP_LEVEL_DOMAIN, '.com');
  const match = KNOWN.has(domain)
    ? domain
    : DOMAINS.find((known) => known.length >= 7 && oneTypo(domain, known));
  return match != null ? `${email.slice(0, at + 1)}${match}` : null;
}
