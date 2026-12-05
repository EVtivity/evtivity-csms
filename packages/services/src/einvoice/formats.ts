// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import {
  CII_GUIDELINE_EN16931,
  XRECHNUNG_3_GUIDELINE,
  XRECHNUNG_BUSINESS_PROCESS,
  writeCii,
} from './cii.js';
import type { EInvoiceModel } from './model.js';
import {
  JP_PINT_PROFILE,
  PEPPOL_BIS_PROFILE,
  PINT_ANZ_PROFILE,
  PINT_SG_PROFILE,
  XRECHNUNG_UBL_PROFILE,
  writeUbl,
} from './ubl.js';

/** The structured XML of a format: the CII inside a ZUGFeRD PDF, or the XML file itself. */
export function writeEInvoiceXml(model: EInvoiceModel, format: EInvoiceFormat): Buffer {
  switch (format) {
    case 'zugferd':
      return writeCii(model, { guideline: CII_GUIDELINE_EN16931, businessProcess: null });
    case 'xrechnung_cii':
      return writeCii(model, {
        guideline: XRECHNUNG_3_GUIDELINE,
        businessProcess: XRECHNUNG_BUSINESS_PROCESS,
      });
    case 'xrechnung_ubl':
      return writeUbl(model, XRECHNUNG_UBL_PROFILE);
    case 'peppol_bis':
      return writeUbl(model, PEPPOL_BIS_PROFILE);
    case 'pint_anz':
      return writeUbl(model, PINT_ANZ_PROFILE);
    case 'pint_sg':
      return writeUbl(model, PINT_SG_PROFILE);
    case 'jp_pint':
      return writeUbl(model, JP_PINT_PROFILE);
  }
}
