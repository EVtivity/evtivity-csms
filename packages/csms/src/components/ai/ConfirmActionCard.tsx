// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldAlert } from 'lucide-react';
import { aiWidestScope } from '@evtivity/lib/ai-stream';
import { Badge } from '@/components/ui/badge';
import { ConfirmButton } from '@/components/confirm-button';
import { RejectButton } from '@/components/reject-button';
import type { AiConfirmationView } from './ai-turn';
import { confirmSummary } from './confirm-summary';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';

interface ConfirmActionCardProps {
  confirmation: AiConfirmationView;
  /** False while another turn streams or the user may not write. */
  canDecide: boolean;
  onConfirm: () => void;
  onReject: () => void;
}

function useExpired(expiresAt: string): boolean {
  const [expired, setExpired] = useState(() => Date.parse(expiresAt) <= Date.now());
  useEffect(() => {
    const ms = Date.parse(expiresAt) - Date.now();
    if (ms <= 0) {
      setExpired(true);
      return undefined;
    }
    const timer = setTimeout(() => {
      setExpired(true);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [expiresAt]);
  return expired;
}

const MAX_VALUE_CHARS = 60;

/**
 * Every argument of the change, so none hides in the collapsed JSON (review AF-I1):
 * the ones in the path (the resource ids) first, an object or a list as compact JSON,
 * long values shortened. The full arguments stay under "Arguments".
 */
export function keyArguments(
  args: Record<string, unknown>,
  path: string,
): { key: string; value: string }[] {
  const shown = Object.entries(args).map(([key, v]): [string, string, boolean] => {
    const scalar = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
    const value = scalar ? String(v) : JSON.stringify(v);
    return [key, value, scalar && path.includes(encodeURIComponent(value))];
  });
  const ordered = [...shown.filter((e) => e[2]), ...shown.filter((e) => !e[2])];
  return ordered.map(([key, value]) => ({
    key,
    value: value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}...` : value,
  }));
}

const MAX_LINK_HOSTS = 5;
// `scheme://host` or `//host`; a backslash counts as a slash, as browsers parse it.
const LINK_HOST_RE = /(?:[a-z][a-z0-9+.-]*:)?[/\\]{2}([^\s"'<>()\\/?#]+)/gi;

/**
 * The hosts other than this CSMS that the text arguments link to, at any depth,
 * so a link an injected instruction slipped into a long template or message body
 * is named on the card.
 */
export function linkedHosts(args: unknown, ownHost: string): string[] {
  const hosts = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      for (const match of value.matchAll(LINK_HOST_RE)) {
        const authority = match[1] ?? '';
        const host = URL.parse(
          `https://${authority.slice(authority.lastIndexOf('@') + 1)}`,
        )?.hostname;
        if (host != null && host !== '' && host !== ownHost) hosts.add(host);
      }
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value != null && typeof value === 'object') {
      Object.values(value).forEach(visit);
    }
  };
  visit(args);
  return [...hosts].slice(0, MAX_LINK_HOSTS);
}

/**
 * A write the assistant proposed. Nothing runs until the user confirms; the
 * confirm request carries the single-use nonce from the stream event.
 */
export function ConfirmActionCard({
  confirmation,
  canDecide,
  onConfirm,
  onReject,
}: ConfirmActionCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { event, state } = confirmation;
  const expired = useExpired(event.expiresAt);
  const decided = state === 'confirmed' || state === 'rejected';
  const busy = state === 'confirming' || state === 'rejecting';
  const args = JSON.stringify(event.arguments, null, 2);
  const keyArgs = keyArguments(event.arguments, event.path);
  const scope = aiWidestScope(event.name, event.arguments);
  const hosts = linkedHosts(event.arguments, window.location.hostname);

  return (
    <div
      role="group"
      aria-label={t('ai.confirmTitle')}
      data-testid="ai-confirm-card"
      className="space-y-2 rounded-md border border-warning bg-warning/10 p-3 text-sm"
    >
      <div className="flex items-center gap-2 font-medium">
        <ShieldAlert className="h-4 w-4 text-warning-text" aria-hidden="true" />
        <span className="flex-1">{t('ai.confirmTitle')}</span>
        {state === 'confirmed' && <Badge variant="success">{t('ai.confirmed')}</Badge>}
        {state === 'rejected' && <Badge variant="secondary">{t('ai.rejected')}</Badge>}
        {!decided && expired && <Badge variant="destructive">{t('ai.expired')}</Badge>}
      </div>
      <p className="break-words" data-testid="ai-confirm-summary">
        {confirmSummary(t, event)}
      </p>
      {scope != null && (
        <p className="font-medium text-warning-text" data-testid="ai-confirm-scope">
          {t(scope === 'site' ? 'ai.confirmScope.site' : 'ai.confirmScope.template')}
        </p>
      )}
      {keyArgs.length > 0 && (
        <DescriptionList layout="rows" className="gap-y-0.5 text-xs">
          {keyArgs.map(({ key, value }) => (
            <DescriptionItem key={key} label={key} valueClassName="font-mono">
              {value}
            </DescriptionItem>
          ))}
        </DescriptionList>
      )}
      <div className="flex items-start gap-2 font-mono text-xs">
        <Badge variant="outline" className="shrink-0">
          {event.method}
        </Badge>
        <span className="break-all">{event.path}</span>
      </div>
      {hosts.length > 0 && (
        <p className="text-xs font-medium text-warning-text" data-testid="ai-confirm-links">
          {t('ai.confirmLinks', { hosts: hosts.join(', ') })}
        </p>
      )}
      {event.maskedCount !== undefined && event.maskedCount > 0 && (
        <p className="text-xs font-medium" data-testid="ai-confirm-masked">
          {t('ai.confirmMaskedValues', { count: event.maskedCount })}
        </p>
      )}
      {args !== '{}' && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {t('ai.confirmArguments')}
          </summary>
          <pre className="mt-1 max-h-48 overflow-auto rounded-sm border border-border bg-background p-2 font-mono">
            {args}
          </pre>
        </details>
      )}
      {!decided && !expired && (
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <RejectButton
            access="aiAssistant:write"
            label={t('ai.reject')}
            size="sm"
            disabled={!canDecide || busy}
            pending={state === 'rejecting'}
            onClick={onReject}
          />
          <ConfirmButton
            access="aiAssistant:write"
            label={t('ai.confirm')}
            size="sm"
            disabled={!canDecide || busy}
            pending={state === 'confirming'}
            onClick={onConfirm}
          />
        </div>
      )}
      {!decided && expired && (
        <p className="text-xs text-muted-foreground">{t('ai.expiredHint')}</p>
      )}
    </div>
  );
}
