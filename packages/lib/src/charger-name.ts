// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The names a charger certificate may carry. The OCPP server asks before it signs, the
// installation of a certificate before it starts.

/** ub-common-name (RFC 5280). */
const MAX_NAME_LENGTH = 64;
const PRINTABLE_ASCII = /^[!-~]+$/;
/** The signs of a host name, a web or email address, a port and an IP address. */
const ADDRESS_SIGNS = /[./:@]/;

/**
 * Whether `host` matches `name` with every `*` read as any run of characters. Linear: each part
 * between two stars is searched once, so a name of stars costs no more than any other.
 */
function matchesHost(name: string, host: string): boolean {
  const [first = '', ...rest] = name.toLowerCase().split('*');
  const text = host.toLowerCase();
  const last = rest.pop();
  if (last == null) return first === text;
  if (!text.startsWith(first)) return false;
  let from = first.length;
  for (const part of rest) {
    const at = text.indexOf(part, from);
    if (at === -1) return false;
    from = at + part.length;
  }
  return text.length - last.length >= from && text.endsWith(last);
}

/**
 * Why a name may not stand in a charger certificate, or null when it may. OCPP A00.FR.511: it is
 * never in the format of a URL or an IP address, so a charger certificate can never be taken for
 * the certificate of a server. A TLS client reads the common name of a certificate without
 * alternative names as a host name, wildcards and a closing dot included. So no name with a dot,
 * and no host of the CSMS, which may be a single word such as `localhost`. A star without a dot is
 * no wildcard for the TLS clients known (`DE*ABC*E1` is a usual charger number), but a name whose
 * pattern matches a host of the CSMS stays out, whatever a client makes of it. The one rule for
 * the identity and for the serial number, which a charger reports itself. It holds for what an
 * authority stored in the CSMS signs, not for certificates the operator signs with an authority
 * of their own.
 */
export function chargerNameProblem(name: string, servedHosts: readonly string[]): string | null {
  if (name === '' || name.length > MAX_NAME_LENGTH) {
    return `The name must have 1 to ${String(MAX_NAME_LENGTH)} characters`;
  }
  if (!PRINTABLE_ASCII.test(name) || ADDRESS_SIGNS.test(name) || name === '*') {
    return 'The name must not look like a web address or an IP address: only letters, digits and signs other than . / : @ and spaces';
  }
  if (servedHosts.some((host) => matchesHost(name, host))) {
    return 'The name is a host the CSMS serves, or a star pattern that matches one';
  }
  return null;
}
