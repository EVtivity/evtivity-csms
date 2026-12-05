// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Runs the official e-invoice validators (KoSIT validator with the XRechnung
// configuration and with the Peppol BIS and PINT rules, Mustang with veraPDF)
// on generated files. Java 11 or later.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));

/** Fetches the pinned validators into the cache once and returns its folder. */
export function validatorsDir(): string {
  return execFileSync('node', [join(ROOT, 'scripts/einvoice-validators.mjs'), '--print-dir'], {
    encoding: 'utf8',
  }).trim();
}

export interface ValidatorMessage {
  level: 'error' | 'warning' | 'information' | 'notice';
  code: string;
  text: string;
}

export interface KositResult {
  file: string;
  valid: boolean;
  messages: ValidatorMessage[];
}

function decode(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Validates files with the KoSIT validator, one JVM for all: XRechnung (UBL and
 * CII) with the XRechnung configuration, or Peppol BIS and PINT (UBL) with the
 * scenarios scripts/einvoice-validators.mjs writes (UBL 2.1 schema and the
 * official schematrons).
 */
export function kositValidate(
  dir: string,
  files: string[],
  scenarios: 'xrechnung' | 'peppol' = 'xrechnung',
): KositResult[] {
  const out = mkdtempSync(join(tmpdir(), 'kosit-'));
  const config = join(dir, 'xrechnung-config');
  spawnSync(
    'java',
    [
      '-jar',
      join(dir, 'validator-1.6.3-standalone.jar'),
      '-s',
      scenarios === 'xrechnung' ? join(config, 'scenarios.xml') : join(dir, 'peppol-scenarios.xml'),
      '-r',
      scenarios === 'xrechnung' ? config : dir,
      '-o',
      out,
      ...files,
    ],
    { encoding: 'utf8' },
  );
  return files.map((file) => {
    const name = basename(file).replace(/\.xml$/, '');
    const report = readFileSync(join(out, `${name}-report.xml`), 'utf8');
    const messages = [
      ...report.matchAll(/<rep:message[^>]*level="(\w+)"[^>]*code="([^"]*)"[^>]*>([^<]*)</g),
    ].map((m) => ({
      level: m[1] as ValidatorMessage['level'],
      code: m[2] ?? '',
      text: decode(m[3] ?? '').replace(/\s+/g, ' '),
    }));
    return {
      file: name,
      valid: /<rep:report[^>]*valid="true"/.test(report) && report.includes('<rep:accept'),
      messages,
    };
  });
}

export interface MustangResult {
  file: string;
  /** The overall summary: valid only when the PDF/A part (if any) and the XML are. */
  valid: boolean;
  pdfValid: boolean | null;
  messages: ValidatorMessage[];
  raw: string;
}

/** Validates a ZUGFeRD / Factur-X PDF (PDF/A-3 by veraPDF and the XML) or a CII XML with Mustang. */
export function mustangValidate(dir: string, file: string): MustangResult {
  const run = spawnSync(
    'java',
    [
      '-jar',
      join(dir, 'Mustang-CLI-2.26.0.jar'),
      '--action',
      'validate',
      '--source',
      file,
      '--disable-file-logging',
    ],
    { encoding: 'utf8', cwd: tmpdir() },
  );
  const raw = run.stdout;
  const start = raw.indexOf('<validation');
  const report = start >= 0 ? raw.slice(start) : '';
  const messages = [...report.matchAll(/<(error|warning|notice)\b([^>]*)>([^<]*)</g)].map((m) => {
    const id = /\[ID ([^\]]+)\]/.exec(m[3] ?? '');
    return {
      level: m[1] as ValidatorMessage['level'],
      code: id?.[1] ?? /type="(\d+)"/.exec(m[2] ?? '')?.[1] ?? '',
      text: decode(m[3] ?? '').replace(/\s+/g, ' '),
    };
  });
  const pdf = /<pdf>[\s\S]*?<summary status="(\w+)"/.exec(report);
  return {
    file: basename(file),
    valid: /<summary status="valid"\/>\s*<\/validation>/.test(report),
    pdfValid: pdf == null ? null : pdf[1] === 'valid',
    messages,
    raw: report,
  };
}
