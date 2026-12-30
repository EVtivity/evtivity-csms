// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The words of the charger list in the certificate emails. A template cannot loop over a list, so
// the list is one text, a line for each charger.

import { formatDateTime } from '@evtivity/lib';

/** Why a charger has no new certificate yet, as short as an email needs it; its page says more. */
export type AlertReason = 'ended' | 'offline' | 'cannot_start' | 'waits' | 'signature' | 'failed';

const REASONS: Record<string, Record<AlertReason, string>> = {
  en: {
    ended: 'the certificate has expired',
    offline: 'offline',
    cannot_start: 'cannot renew, see its page',
    waits: 'waits for its turn',
    signature: 'its request waits for your signature',
    failed: 'the renewal failed, see its page',
  },
  de: {
    ended: 'das Zertifikat ist abgelaufen',
    offline: 'offline',
    cannot_start: 'kann nicht erneuern, siehe ihre Seite',
    waits: 'wartet, bis sie an der Reihe ist',
    signature: 'ihre Anforderung wartet auf Ihre Signatur',
    failed: 'die Erneuerung ist fehlgeschlagen, siehe ihre Seite',
  },
  es: {
    ended: 'el certificado ha caducado',
    offline: 'sin conexión',
    cannot_start: 'no se puede renovar, consulte su página',
    waits: 'espera su turno',
    signature: 'su solicitud espera su firma',
    failed: 'la renovación ha fallado, consulte su página',
  },
  zh: {
    ended: '证书已过期',
    offline: '离线',
    cannot_start: '无法续期，请查看其页面',
    waits: '等待轮到它',
    signature: '其请求等待您签署',
    failed: '续期失败，请查看其页面',
  },
  'zh-TW': {
    ended: '憑證已過期',
    offline: '離線',
    cannot_start: '無法續期，請查看其頁面',
    waits: '等待輪到它',
    signature: '其請求等待您簽署',
    failed: '續期失敗，請查看其頁面',
  },
};

export interface AlertCharger {
  name: string;
  siteName: string | null;
  validTo: Date;
  reason: AlertReason;
}

/** As many chargers as one email lists; the page has the others. */
export const MAX_LISTED = 20;

export function chargerLines(
  chargers: AlertCharger[],
  { language, timezone }: { language: string; timezone: string },
): string {
  const reasons = REASONS[language] ?? REASONS['en'];
  return chargers
    .slice(0, MAX_LISTED)
    .map(({ name, siteName, validTo, reason }) => {
      const place = siteName == null ? name : `${name} (${siteName})`;
      const until = formatDateTime(validTo, timezone, { dateStyle: 'medium' }, language);
      return `${place}: ${until}, ${reasons?.[reason] ?? reason}`;
    })
    .join('\n');
}
