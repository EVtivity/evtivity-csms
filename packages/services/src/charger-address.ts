// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Whether the web address of the chargers (OCPP_STATION_TLS_URL) leads to the OCPP server itself: a
// client certificate works only there. The setup page and the installation ask the same function.

import { X509Certificate } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { AsnConvert } from '@peculiar/asn1-schema';
import { Certificate, SubjectAlternativeName, id_ce_subjectAltName } from '@peculiar/asn1-x509';
import type { OcppFleetHealth, OcppProcessConfig } from '@evtivity/database';
import type { AddressProblem } from './certificate-install-step.js';

const PROBE_TIMEOUT_MS = 4000;
/** One connection serves everybody who asks in this time. */
const PROBE_FRESH_MS = 30_000;
/** An older answer still serves while the next one is on its way, so nobody waits for a timeout. */
const PROBE_KEPT_MS = 5 * 60_000;

export interface Probe {
  fingerprint: string;
  /** The hosts on the certificate, lower case. */
  names: string[];
}

/** OCPP_STATION_TLS_URL, as the OCPP servers have it. */
export function stationTlsUrl(fleet: Pick<OcppFleetHealth, 'instances'>): string | null {
  const urls = fleet.instances
    .map((i) => i.config?.stationTlsUrl)
    .filter((u) => u != null && u !== '');
  return urls[0] ?? null;
}

export const hostOf = (url: string): string | null =>
  URL.parse(url)
    ?.hostname.toLowerCase()
    .replace(/^\[|\]$/g, '') ?? null;

export type AddressLeads =
  | 'ok'
  | 'unreachable'
  | 'encryption_ends_before'
  | 'other_host'
  | 'wildcard';

/** Compares the certificate the web address shows with the ones the OCPP servers have. */
export function whereAddressLeads(
  processes: readonly {
    config?: Pick<OcppProcessConfig, 'serverCertificate'> | null | undefined;
  }[],
  tlsUrl: string,
  probe: Probe | 'unreachable' | null,
): AddressLeads {
  // Some networks do not lead back to their own public web address: that proves nothing.
  if (probe == null || probe === 'unreachable') return 'unreachable';
  const own = processes.map((p) => p.config?.serverCertificate?.fingerprint);
  if (!own.includes(probe.fingerprint)) return 'encryption_ends_before';
  const host = hostOf(tlsUrl) ?? '';
  if (probe.names.includes(host)) return 'ok';
  const wildcard = probe.names.some(
    (name) => name.startsWith('*.') && host.slice(host.indexOf('.')) === name.slice(1),
  );
  return wildcard ? 'wildcard' : 'other_host';
}

/** What keeps an installation from starting; a warning does not. */
export async function readAddressProblem(
  fleet: Pick<OcppFleetHealth, 'instances'>,
): Promise<AddressProblem | null> {
  const url = stationTlsUrl(fleet);
  if (url == null) return null;
  const leads = whereAddressLeads(fleet.instances, url, await probeChargerAddress(url));
  if (leads === 'encryption_ends_before') return 'address_ends_encryption';
  return leads === 'other_host' ? 'address_other_host' : null;
}

/** The hosts on a certificate, lower case. */
function certificateNames(cert: X509Certificate): string[] {
  const { CN } = cert.toLegacyObject().subject as { CN?: string | string[] };
  const { tbsCertificate } = AsnConvert.parse(new Uint8Array(cert.raw), Certificate);
  const extension = tbsCertificate.extensions?.find((e) => e.extnID === id_ce_subjectAltName);
  const other =
    extension == null ? [] : AsnConvert.parse(extension.extnValue.buffer, SubjectAlternativeName);
  const names = [
    ...(CN == null ? [] : [CN].flat()),
    ...[...other].flatMap((n) => n.dNSName ?? n.iPAddress ?? []),
  ];
  return [...new Set(names.map((name) => name.toLowerCase().replace(/\.$/, '')))];
}

/**
 * Opens a TLS connection to the web address of the chargers and reads the certificate it shows,
 * whatever it is: nothing is sent on it. Only the configured address ever comes here.
 */
export function probeStationAddress(
  url: string,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<Probe | 'unreachable'> {
  const host = hostOf(url);
  if (host == null) return Promise.resolve('unreachable');
  const port = Number(URL.parse(url)?.port ?? '') || 443;
  return new Promise((resolve) => {
    const socket = tls.connect({
      host,
      port,
      ...(net.isIP(host) === 0 ? { servername: host } : {}),
      // Compared by its fingerprint: a certificate of a company authority is right too.
      rejectUnauthorized: false,
    });
    const timer = setTimeout(() => {
      done('unreachable');
    }, timeoutMs);
    const done = (result: Probe | 'unreachable'): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    socket.once('error', () => {
      done('unreachable');
    });
    socket.once('close', () => {
      done('unreachable');
    });
    socket.once('secureConnect', () => {
      const leaf = socket.getPeerX509Certificate();
      done(
        leaf == null
          ? 'unreachable'
          : {
              fingerprint: leaf.fingerprint256,
              names: certificateNames(new X509Certificate(leaf.raw)),
            },
      );
    });
  });
}

interface Asked {
  url: string;
  at: number;
  result: Promise<Probe | 'unreachable'>;
}
let last: Asked | null = null;
let asking: Asked | null = null;

/** The certificate at the configured web address; null without an encrypted one. */
export async function probeChargerAddress(
  url: string | null,
): Promise<Probe | 'unreachable' | null> {
  if (url?.startsWith('wss://') !== true) return null;
  const age = last?.url === url ? Date.now() - last.at : Infinity;
  if (last != null && age <= PROBE_FRESH_MS) return last.result;
  if (asking?.url !== url) {
    const next: Asked = { url, at: Date.now(), result: probeStationAddress(url) };
    asking = next;
    void next.result.then(() => {
      last = next;
      if (asking === next) asking = null;
    });
  }
  return last != null && age <= PROBE_KEPT_MS ? last.result : asking.result;
}
