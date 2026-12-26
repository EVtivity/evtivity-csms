// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { CodeBlock } from '@/components/ai/CodeBlock';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { Collapsible } from '@/components/ui/collapsible';
import {
  commandResultJson,
  commandResultLines,
  startRefusedLine,
  type CommandResponse,
  type CommandResultLine,
} from '@/lib/ocpp-command-result';

/**
 * A station that accepted a start may authorize the RFID card later, when the cable is plugged in.
 * The Authorize Log reloads itself after each decision, so the refusal shows here while it is open.
 */
function useLateRefusal(result: CommandResponse): CommandResultLine | null {
  const { t } = useTranslation();
  const canRead = useHasPermission('tokens:read');
  const { start, stationId } = result;
  const { data } = useQuery({
    queryKey: ['authorize-attempts', 'start', stationId, start],
    queryFn: () =>
      api.get<{ data: Array<{ idToken: string; outcome: string; reason: string | null }> }>(
        `/v1/authorize-attempts?${new URLSearchParams({
          stationId: stationId ?? '',
          idToken: start?.idToken ?? '',
          from: start?.requestedAt ?? '',
        }).toString()}`,
      ),
    enabled: canRead && start != null && stationId != null,
  });
  const decision = data?.data.find((a) => a.idToken.toLowerCase() === start?.idToken.toLowerCase());
  if (decision?.reason == null || decision.outcome === 'accepted') return null;
  return startRefusedLine(t, decision.reason);
}

/** What a station answered to a command: one plain line, with the JSON behind Details. */
export function CommandResult({
  result,
  'data-testid': testId,
}: {
  result: CommandResponse;
  'data-testid'?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const refusal = useLateRefusal(result);
  return (
    <div className="space-y-2" data-testid={testId}>
      {[...commandResultLines(result, t), ...(refusal == null ? [] : [refusal])].map((line) => (
        <Alert key={line.text} variant={line.tone}>
          {line.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          ) : line.tone === 'warning' ? (
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          ) : line.tone === 'info' ? (
            <Info className="h-4 w-4" aria-hidden="true" />
          ) : (
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
          )}
          <AlertDescription className="whitespace-pre-line [overflow-wrap:anywhere]">
            {line.text}
          </AlertDescription>
        </Alert>
      ))}
      <Collapsible title={t('common.details')}>
        {/* w-0 min-w-full: a long line scrolls inside the block, never widens the dialog. */}
        <div className="w-0 min-w-full" data-testid="command-result-json">
          <CodeBlock code={commandResultJson(result)} language="JSON" bounded />
        </div>
      </Collapsible>
    </div>
  );
}
