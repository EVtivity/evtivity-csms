// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { CheckCircle2, CircleDashed, TriangleAlert, XCircle } from 'lucide-react';
import type { LimitCheckStep as Step } from '@evtivity/lib/charging-limit-check';
import { Badge } from '@/components/ui/badge';
import { Collapsible } from '@/components/ui/collapsible';
import { JsonDetailBlock } from '@/components/ExpandableJson';
import { isProblem, isStepState, isSummaryCode } from './limit-check-types';
import {
  stepShapeRole,
  type LimitCheckShape,
  type LimitCheckStepId,
} from '@evtivity/lib/charging-limit-check';
import type { TFunction } from 'i18next';
import { limitMethodLabel } from '@/components/load-management/limit-method-label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Spinner } from '@/components/ui/spinner';

interface Props {
  step: Step;
  /** The state of the method this step belongs to, so a skipped sub-step shows it. */
  shapeState?: Step['state'] | null;
  /** The one-line summary only, no Details: the records of the General tab. */
  summaryOnly?: boolean;
  /** The station speaks OCPP 1.6, for the profile names of the shapes. */
  ocpp16?: boolean;
}

const STATE_VARIANT: Record<string, 'success' | 'destructive' | 'warning' | 'outline' | 'info'> = {
  passed: 'success',
  failed: 'destructive',
  conflict: 'destructive',
  warning: 'warning',
  running: 'info',
  skipped: 'outline',
  pending: 'outline',
};

function StateIcon({ state }: { state: string }): React.JSX.Element {
  const cls = 'h-4 w-4 shrink-0';
  if (state === 'passed')
    return <CheckCircle2 className={`${cls} text-success`} aria-hidden="true" />;
  if (state === 'failed' || state === 'conflict') {
    return <XCircle className={`${cls} text-destructive`} aria-hidden="true" />;
  }
  if (state === 'warning')
    return <TriangleAlert className={`${cls} text-warning-text`} aria-hidden="true" />;
  if (state === 'running') return <Spinner className={cls} />;
  return <CircleDashed className={`${cls} text-muted-foreground`} aria-hidden="true" />;
}

const SHAPE_METHOD = {
  station_limit: 'station_max',
  connector_default_l1: 'evse_defaults_l1',
  connector_default_l0: 'evse_defaults_l0',
} as const;

/** The OCPP profile a shape tests: "ChargingStationMaxProfile", "TxDefaultProfile, Stack Level 1". */
export function shapeLabel(t: TFunction, shape: LimitCheckShape, ocpp16: boolean): string {
  return limitMethodLabel(t, SHAPE_METHOD[shape], { ocpp16, perEvse: false });
}

/** The label of a step: a shape step by its shape, its update and pause steps by both. */
function stepLabel(t: TFunction, id: LimitCheckStepId, ocpp16 = false): string {
  const role = stepShapeRole(id);
  if (role == null)
    return t(`limitCheck.steps.${id as 'settings' | 'profiles' | 'follows_change'}`);
  const shape = shapeLabel(t, role.shape, ocpp16);
  if (role.role === 'shape') return shape;
  return t('limitCheck.stepWithRole', {
    shape,
    role: t(
      role.role === 'update' ? 'limitCheck.steps.update_in_place' : 'limitCheck.steps.pause_limit',
    ),
  });
}

/**
 * One step of a Charging Limit Check: its one-line result, the conflicts it
 * found and, collapsed by default, the OCPP command results per EVSE.
 */
export function StationLimitCheckStep({
  step,
  shapeState,
  summaryOnly,
  ocpp16 = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const known = isStepState(step.state);
  const state = known ? step.state : 'pending';
  const shown =
    state === 'skipped' && shapeState === 'passed'
      ? 'passed'
      : state === 'skipped' && shapeState === 'failed'
        ? 'failed'
        : state;
  const code = known ? step.summary.code : 'pending';
  const summary = isSummaryCode(code)
    ? t(`limitCheck.summary.${code}` as const, step.summary.params)
    : code;
  return (
    <li
      className="min-w-0 space-y-2 rounded-md border p-3"
      data-testid={`limit-check-step-${step.id}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <StateIcon state={shown} />
        <span className="min-w-0 font-medium wrap-anywhere">{stepLabel(t, step.id, ocpp16)}</span>
        <Badge variant={STATE_VARIANT[shown] ?? 'outline'}>
          {t(`limitCheck.states.${shown}` as const)}
        </Badge>
      </div>
      <p
        className="text-sm text-muted-foreground wrap-anywhere"
        data-testid="limit-check-step-summary"
      >
        {summary}
      </p>
      {!summaryOnly && (step.conflicts.length > 0 || step.evses.length > 0) && (
        <Collapsible title={t('limitCheck.details')} data-testid="limit-check-commands">
          <div className="min-w-0 space-y-3 pt-2">
            {step.conflicts.length > 0 && (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('limitCheck.columns.evse')}</TableHead>
                      <TableHead>{t('limitCheck.columns.profile')}</TableHead>
                      <TableHead>{t('limitCheck.columns.purpose')}</TableHead>
                      <TableHead>{t('limitCheck.columns.stackLevel')}</TableHead>
                      <TableHead>{t('limitCheck.columns.note')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {step.conflicts.map((c) => (
                      <TableRow key={`${c.source}-${String(c.evseId)}`}>
                        <TableCell>{c.evseId === 0 ? t('limitCheck.station') : c.evseId}</TableCell>
                        <TableCell>{c.profileId ?? '-'}</TableCell>
                        <TableCell>{c.purpose ?? '-'}</TableCell>
                        <TableCell>{c.stackLevel ?? '-'}</TableCell>
                        <TableCell>
                          {c.source === 'composite'
                            ? t('limitCheck.conflictNotes.composite', { limit: c.limit ?? '-' })
                            : t(`limitCheck.conflictNotes.${c.source}` as const)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {step.evses.length > 0 && (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('limitCheck.columns.evse')}</TableHead>
                      <TableHead>{t('limitCheck.columns.limit')}</TableHead>
                      <TableHead>{t('limitCheck.columns.reply')}</TableHead>
                      <TableHead>{t('limitCheck.columns.reasonCode')}</TableHead>
                      <TableHead>{t('limitCheck.columns.composite')}</TableHead>
                      <TableHead>{t('limitCheck.columns.result')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {step.evses.map((e) => (
                      <TableRow key={e.evseId}>
                        <TableCell>{e.evseId === 0 ? t('limitCheck.station') : e.evseId}</TableCell>
                        <TableCell>
                          {e.limit != null ? `${String(e.limit)} ${e.unit ?? ''}` : '-'}
                        </TableCell>
                        <TableCell>
                          {typeof e.reply?.['status'] === 'string' ? e.reply['status'] : '-'}
                        </TableCell>
                        <TableCell>{e.reasonCode ?? '-'}</TableCell>
                        <TableCell>{e.composite?.limit ?? '-'}</TableCell>
                        <TableCell>
                          {t(`limitCheck.outcomes.${e.outcome}` as const)}
                          {e.problem != null && (
                            <>
                              {' '}
                              (
                              {isProblem(e.problem)
                                ? t(`limitCheck.problems.${e.problem}` as const)
                                : e.problem}
                              )
                            </>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {step.evses.map((e) =>
              e.request != null || e.reply != null ? (
                <div key={`json-${String(e.evseId)}`} className="min-w-0 space-y-1">
                  <p className="text-xs font-medium">
                    {e.evseId === 0
                      ? t('limitCheck.station')
                      : t('limitCheck.evse', { evse: e.evseId })}
                  </p>
                  <JsonDetailBlock
                    id={`limit-check-${step.id}-${String(e.evseId)}`}
                    value={{
                      request: e.request,
                      reply: e.reply,
                      composite: e.composite,
                      clear: e.clear,
                    }}
                  />
                </div>
              ) : null,
            )}
          </div>
        </Collapsible>
      )}
    </li>
  );
}
