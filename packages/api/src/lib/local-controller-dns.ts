// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { parse } from 'tldts';
import { client, fleetServedHosts, getOcppFleetHealth } from '@evtivity/database';
import { isServedHost, servedHostsOf } from '@evtivity/lib/local-controller';
import { config } from './config.js';

/**
 * The hosts the CSMS itself serves: the CSMS and portal pages (the API sits
 * behind them) and every OCPP endpoint stations connect to. A controller may
 * never be registered under one of them, since the Local Controller CA would
 * then sign a server certificate stations accept for the CSMS (and partners
 * for the OCPI service).
 */
export function csmsServedHosts(): string[] {
  return servedHostsOf([
    config.CSMS_URL,
    config.PORTAL_URL,
    config.OCPP_STATION_TLS_URL,
    config.OCPP_PUBLIC_URL,
    config.OCPP_SERVER_URL,
    config.OCPP_TLS_SERVER_URL,
    // The OCPI service's public address; the API reads it from the shared env.
    process.env['OCPI_BASE_URL'],
  ]);
}

/**
 * The hosts both authorities of the CSMS (Local Controllers and chargers) may never sign for:
 * the configured ones and what every running OCPP process reports, the names on its TLS
 * certificate included. The TLS host can stand in no setting of the API.
 */
export async function allServedHosts(): Promise<string[]> {
  const { instances } = await getOcppFleetHealth(client);
  return [...new Set([...csmsServedHosts(), ...fleetServedHosts(instances)])];
}

/**
 * Why a name cannot be a controller's DNS name, or null when it can. The
 * caller has already checked the hostname syntax (no wildcard). Refused: an
 * IP literal, a public suffix alone or a name with no registrable domain
 * (`com`, `co.uk`, `github.io`), and a host the CSMS serves.
 */
export function controllerDnsNameProblem(
  dnsName: string,
  servedHosts: readonly string[],
): string | null {
  const name = dnsName.toLowerCase();
  const parsed = parse(name, { allowPrivateDomains: true });
  if (parsed.isIp === true || /^\d+$/.test(name.slice(name.lastIndexOf('.') + 1))) {
    return 'dnsName must be a hostname, not an IP address';
  }
  if (parsed.domain == null || parsed.publicSuffix === name) {
    return 'dnsName must be a name under a domain, not a public suffix such as co.uk';
  }
  if (isServedHost(name, servedHosts)) {
    return 'dnsName must not be a host the CSMS serves (CSMS, portal or OCPP address)';
  }
  return null;
}

/**
 * Why a controller domain suffix cannot be set for the Local Controller CA, or
 * null when it can: a hostname under a registrable domain (no IP, no public
 * suffix alone), and no host the CSMS serves at or under it, so the CA can
 * never sign a certificate for the CSMS.
 */
export function controllerDnsSuffixProblem(
  suffix: string,
  servedHosts: readonly string[],
): string | null {
  const name = suffix.toLowerCase();
  const parsed = parse(name, { allowPrivateDomains: true });
  if (parsed.isIp === true || /^\d+$/.test(name.slice(name.lastIndexOf('.') + 1))) {
    return 'dnsSuffix must be a domain, not an IP address';
  }
  if (parsed.domain == null || parsed.publicSuffix === name) {
    return 'dnsSuffix must be under a domain, not a public suffix such as co.uk';
  }
  if (servedHosts.some((host) => host === name || host.endsWith(`.${name}`))) {
    return 'dnsSuffix must not cover a host the CSMS serves (CSMS, portal or OCPP address)';
  }
  return null;
}

/**
 * Why a controller-reported station URL (OcppLcUrl) cannot be sent to a
 * joining member, or null when it can: `wss://` only, on the
 * controller's registered DNS name (the name its LCCertificate covers), on its
 * reported TLS port when known, with no credentials in the URL.
 */
export function memberUrlProblem(
  lcUrl: string,
  dnsName: string,
  lcTlsPort: number | null,
): string | null {
  const url = URL.parse(lcUrl);
  if (url == null) return 'The local controller reported a station URL that is not a URL';
  if (url.protocol !== 'wss:') return 'The local controller station URL must use wss://';
  if (url.hostname.toLowerCase() !== dnsName.toLowerCase()) {
    return `The local controller station URL must be on its DNS name ${dnsName}`;
  }
  if (url.username !== '' || url.password !== '') {
    return 'The local controller station URL must not carry credentials';
  }
  const port = url.port === '' ? 443 : Number(url.port);
  if (lcTlsPort != null && port !== lcTlsPort) {
    return `The local controller station URL must use its TLS port ${String(lcTlsPort)}`;
  }
  return null;
}
