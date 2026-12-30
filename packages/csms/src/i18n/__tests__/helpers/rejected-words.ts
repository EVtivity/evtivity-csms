// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Words `frontend/i18n.md` replaces, and forms of address it does not use, stay out of the
// app texts (`rejected-terms.test.ts`) and of the texts that repeat them elsewhere.
export const REJECTED: Record<string, RegExp> = {
  // Free Vend is kostenloses Laden, the confidence of an insight Konfidenz.
  de: /Flottenverwalter|Anzeige-Nachricht|frei(?:es|em|en|er) Laden|(?:Geringe|Mittlere|Hohe) Sicherheit/i,
  // usted, never tú.
  es: /(?<!\p{L})(?:tus?|tuy[oa]s?|tú|ti|te|contigo|puedes|quieres|tienes|estás|necesitas|inténtalo|déjalo|carga libre|tasa de ping|responsable de su flota|claves? API)(?!\p{L})/iu,
  zh: /双重验证验证(?!码)|车队管理员|预订|(?<!停)车场(?!站)|仪表板|(?<!正常)运行时间/,
  'zh-TW':
    /雙重驗證驗證(?!碼)|車隊管理員|預訂|(?<!停)車場(?!站)|(?:價格|定價)群組|通行金鑰|韌體|(?<!正常)執行時間(?!$)/,
};
