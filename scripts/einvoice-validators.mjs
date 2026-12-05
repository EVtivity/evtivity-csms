#!/usr/bin/env node
// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Fetches the official e-invoice validators the e-invoice validation tests run,
// pinned by version and SHA-256, into a cache outside the repository. They are
// never committed: the FeRD files inside Mustang and the Peppol BIS and PINT
// rules carry no open licence.
//
// Usage: node scripts/einvoice-validators.mjs [--print-dir]
// Cache: $EINVOICE_VALIDATORS_DIR, else ~/.cache/evtivity/einvoice-validators.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const VALIDATORS = [
  {
    // KoSIT validator, Apache 2.0.
    name: 'validator-1.6.3-standalone.jar',
    url: 'https://github.com/itplr-kosit/validator/releases/download/v1.6.3/validator-1.6.3-standalone.jar',
    sha256: '799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9',
  },
  {
    // XRechnung 3.0.2 validator configuration 2026-08-31 (CEN rules 1.3.16), Apache 2.0.
    name: 'xrechnung-3.0.2-validator-configuration-2026-08-31.zip',
    url: 'https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/v2026-08-31/xrechnung-3.0.2-validator-configuration-2026-08-31.zip',
    sha256: '2530cd107c414511c5d0462ec10f886910395abfca820db82e83d70bf01221a8',
    unzipTo: 'xrechnung-config',
  },
  {
    // Mustang CLI (Apache 2.0) with veraPDF: ZUGFeRD / Factur-X and PDF/A-3.
    name: 'Mustang-CLI-2.26.0.jar',
    url: 'https://github.com/ZUGFeRD/mustangproject/releases/download/core-2.26.0/Mustang-CLI-2.26.0.jar',
    sha256: '42d7868cb68264874a7b8cab4c3587b03b23ccc7cd72373da917f66758bb9736',
  },
  {
    // SchXslt2 (MIT): compiles the Peppol BIS schematrons to XSLT with the
    // Saxon HE inside the KoSIT validator jar.
    name: 'schxslt2-1.11.4.jar',
    url: 'https://repo1.maven.org/maven2/name/dmaus/schxslt/schxslt2/1.11.4/schxslt2-1.11.4.jar',
    sha256: '65f09bec453ab3a4291d14334aecd1c1264ad6859195587bdfc0e3c494e947d6',
    unzipTo: 'schxslt2',
  },
  {
    // Peppol BIS Billing 3.0.22 rules (CEN part, OpenPeppol): no open licence, never committed.
    name: 'peppol-bis-3.0.22-CEN-EN16931-UBL.sch',
    url: 'https://raw.githubusercontent.com/OpenPEPPOL/peppol-bis-invoice-3/3.0.22/rules/sch/CEN-EN16931-UBL.sch',
    sha256: '268d4f7a2688676695e6c69cba6fba69a6802604fee12cb544a6b30ff09555a3',
  },
  {
    // Peppol BIS Billing 3.0.22 rules (Peppol part).
    name: 'peppol-bis-3.0.22-PEPPOL-EN16931-UBL.sch',
    url: 'https://raw.githubusercontent.com/OpenPEPPOL/peppol-bis-invoice-3/3.0.22/rules/sch/PEPPOL-EN16931-UBL.sch',
    sha256: 'f637444fab75a6da7e5004f94a6de8e71383ef5658dafe6c68925103b17ea148',
  },
  {
    // PINT A-NZ Billing 1.1.3 resources (compiled schematron), no licence stated.
    // docs.peppol.eu serves only the latest release: a new release changes the hash.
    name: 'pint-anz-1.1.3-resources.zip',
    url: 'https://docs.peppol.eu/poac/aunz/pint-aunz/resources.zip',
    sha256: '277206b650f22689b6f71de38e7e92619de315625910efb3fd89a4d1e039ea5d',
    unzipTo: 'pint-anz',
  },
  {
    // PINT SG Billing 1.4.1 resources.
    name: 'pint-sg-1.4.1-resources.zip',
    url: 'https://docs.peppol.eu/poac/sg/pint-sg/resources.zip',
    sha256: '584353b4fed58474d3ec7e32cc99d24eb8f50c812ac7d4a4ae72e6e0566b2670',
    unzipTo: 'pint-sg',
  },
  {
    // JP PINT 1.1.3 resources.
    name: 'jp-pint-1.1.3-resources.zip',
    url: 'https://docs.peppol.eu/poac/jp/pint-jp/resources.zip',
    sha256: '2d0bb36c14106649f8c14c3e2377c0bd027fb434bd908afeb06900ee620aa570',
    unzipTo: 'jp-pint',
  },
];

/** The Peppol BIS schematrons, compiled to XSLT into `peppol-bis/`. */
const PEPPOL_SCHEMATRONS = [
  ['peppol-bis-3.0.22-CEN-EN16931-UBL.sch', 'CEN-EN16931-UBL.xsl'],
  ['peppol-bis-3.0.22-PEPPOL-EN16931-UBL.sch', 'PEPPOL-EN16931-UBL.xsl'],
];

const UBL_XSD = 'xrechnung-config/resources/ubl/2.1/xsd/maindoc';

/** The KoSIT scenarios of the Peppol formats: the UBL 2.1 schema, then each rule set. */
const PEPPOL_SCENARIOS = [
  {
    name: 'Peppol BIS Billing 3.0',
    customization: 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0',
    invoice: ['peppol-bis/CEN-EN16931-UBL.xsl', 'peppol-bis/PEPPOL-EN16931-UBL.xsl'],
    creditNote: ['peppol-bis/CEN-EN16931-UBL.xsl', 'peppol-bis/PEPPOL-EN16931-UBL.xsl'],
  },
  ...[
    ['PINT A-NZ Billing 1.1.3', 'urn:peppol:pint:billing-1@aunz-1', 'pint-anz', true],
    ['PINT SG Billing 1.4.1', 'urn:peppol:pint:billing-1@sg-1', 'pint-sg', true],
    ['JP PINT 1.1.3', 'urn:peppol:pint:billing-1@jp-1', 'jp-pint', false],
  ].map(([name, customization, folder, creditNote]) => {
    const rules = (kind) => [
      `${folder}/${kind}/schematron/PINT-UBL-validation-preprocessed.xslt`,
      `${folder}/${kind}/schematron/PINT-jurisdiction-aligned-rules.xslt`,
    ];
    return {
      name,
      customization,
      invoice: rules('trn-invoice'),
      creditNote: creditNote ? rules('trn-creditnote') : null,
    };
  }),
];

function scenarioXml(name, customization, root, xsd, rules) {
  const prefix = root === 'Invoice' ? 'invoice' : 'cn';
  const location = (path) =>
    `<resource><name>${path}</name><location>${path}</location></resource>`;
  return `  <scenario>
    <name>${name} (UBL ${root})</name>
    <namespace prefix="cbc">urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2</namespace>
    <namespace prefix="${prefix}">urn:oasis:names:specification:ubl:schema:xsd:${root}-2</namespace>
    <namespace prefix="rep">http://www.xoev.de/de/validator/varl/1</namespace>
    <match>exists(/${prefix}:${root}/cbc:CustomizationID[. = '${customization}'])</match>
    <validateWithXmlSchema>${location(`${UBL_XSD}/${xsd}`)}</validateWithXmlSchema>
${rules.map((r) => `    <validateWithSchematron>${location(r)}</validateWithSchematron>`).join('\n')}
    <createReport>${location('xrechnung-config/resources/default-report.xsl')}</createReport>
    <acceptMatch>/rep:report/rep:assessment[1]/rep:accept[1]</acceptMatch>
  </scenario>`;
}

/** Compiles the Peppol schematrons once and writes the KoSIT scenario file of the Peppol formats. */
function preparePeppol(dir) {
  const out = join(dir, 'peppol-bis');
  mkdirSync(out, { recursive: true });
  for (const [source, target] of PEPPOL_SCHEMATRONS) {
    const pinned = VALIDATORS.find((v) => v.name === source)?.sha256 ?? '';
    const marker = join(out, `.${target}.${pinned}.3`);
    if (existsSync(marker)) continue;
    execFileSync('java', [
      '-cp',
      join(dir, 'validator-1.6.3-standalone.jar'),
      'net.sf.saxon.Transform',
      `-s:${join(dir, source)}`,
      `-xsl:${join(dir, 'schxslt2', 'content', 'transpile.xsl')}`,
      `-o:${join(out, target)}`,
    ]);
    // SchXslt2 names the phase "#ALL" in its report, which the SVRL schema KoSIT checks
    // reports against refuses (not an NMTOKEN); the attribute is optional, so drop it.
    const xsl = readFileSync(join(out, target), 'utf8');
    writeFileSync(
      join(out, target),
      xsl.replace(/(<svrl:schematron-output[^>]*?) phase="#ALL"/, '$1'),
    );
    writeFileSync(marker, '');
  }
  const scenarios = PEPPOL_SCENARIOS.flatMap((s) => [
    scenarioXml(s.name, s.customization, 'Invoice', 'UBL-Invoice-2.1.xsd', s.invoice),
    ...(s.creditNote != null
      ? [scenarioXml(s.name, s.customization, 'CreditNote', 'UBL-CreditNote-2.1.xsd', s.creditNote)]
      : []),
  ]);
  writeFileSync(
    join(dir, 'peppol-scenarios.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>
<scenarios xmlns="http://www.xoev.de/de/validator/framework/1/scenarios" frameworkVersion="1.0.0">
  <name>EVtivity Peppol BIS 3.0 and PINT</name>
  <author>EVtivity tests</author>
  <date>2026-12-04</date>
  <description><p>Peppol BIS Billing 3.0.22, PINT A-NZ 1.1.3, PINT SG 1.4.1 and JP PINT 1.1.3.</p></description>
${scenarios.join('\n')}
  <noScenarioReport>${'<resource><name>Default Report</name><location>xrechnung-config/resources/default-report.xsl</location></resource>'}</noScenarioReport>
</scenarios>
`,
  );
}

export function validatorsDir() {
  return (
    process.env['EINVOICE_VALIDATORS_DIR'] ??
    join(homedir(), '.cache', 'evtivity', 'einvoice-validators')
  );
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// The largest pinned file is under 100 MB; a slow or endless answer stops here.
export const DOWNLOAD_TIMEOUT_MS = 300_000;
export const DOWNLOAD_MAX_BYTES = 256 * 1024 * 1024;

/**
 * Downloads a URL within the time and size limits, reading the body in chunks
 * so an oversized answer stops at the cap instead of filling memory.
 */
export async function downloadLimited(
  url,
  { timeoutMs = DOWNLOAD_TIMEOUT_MS, maxBytes = DOWNLOAD_MAX_BYTES, fetchImpl = fetch } = {},
) {
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${url}: HTTP ${String(res.status)}`);
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > maxBytes) throw new Error(`${url}: ${String(declared)} bytes is over the cap`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`${url}: more than ${String(maxBytes)} bytes`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function fetchOne(dir, validator) {
  const target = join(dir, validator.name);
  if (existsSync(target) && sha256(readFileSync(target)) === validator.sha256) return target;
  const bytes = await downloadLimited(validator.url);
  const hash = sha256(bytes);
  if (hash !== validator.sha256) {
    throw new Error(
      `${validator.name}: SHA-256 ${hash} does not match the pinned ${validator.sha256}`,
    );
  }
  writeFileSync(`${target}.part`, bytes);
  renameSync(`${target}.part`, target);
  return target;
}

export async function ensureValidators() {
  const dir = validatorsDir();
  mkdirSync(dir, { recursive: true });
  for (const validator of VALIDATORS) {
    const file = await fetchOne(dir, validator);
    if (validator.unzipTo != null) {
      const out = join(dir, validator.unzipTo);
      const marker = join(out, `.${validator.sha256}`);
      if (!existsSync(marker)) {
        // Extract into a fresh folder and move it in whole, so a half written
        // folder never carries the marker.
        const part = `${out}.part`;
        rmSync(part, { recursive: true, force: true });
        mkdirSync(part, { recursive: true });
        execFileSync('unzip', ['-q', '-o', file, '-d', part]);
        writeFileSync(join(part, `.${validator.sha256}`), '');
        rmSync(out, { recursive: true, force: true });
        renameSync(part, out);
      }
    }
  }
  preparePeppol(dir);
  return dir;
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  const dir = await ensureValidators();
  if (process.argv.includes('--print-dir')) console.log(dir);
}
