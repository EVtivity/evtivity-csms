// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  confirmGuestPayment,
  GuestStartUnknownError,
  holdReleasedOf,
  liveGuestSession,
  readStartKey,
  startGuestSession,
  type GuestStartProgress,
} from '@/lib/guest-start-key';
import type { GuestStartResponse } from '@/payments/api';

/** What the page says about the start and the card beside the error itself. */
type StartNotice = 'none' | 'checking' | 'unknown' | 'no_money' | 'hold_may_remain';

export interface GuestStart {
  /** True while the page finds out what became of a start whose reply was lost. */
  checking: boolean;
  /**
   * Sends the start. Null when the notice says the rest (the result is not known, or
   * the page was left); throws the refusal otherwise.
   */
  start: (body: Record<string, unknown>) => Promise<GuestStartResponse | null>;
  /** Sends the 3D Secure result of a start that asked for it. */
  confirm: (sessionToken: string, details: unknown) => Promise<GuestStartResponse | null>;
  notice: React.JSX.Element | null;
}

/** The one way a page starts a guest session (safety spec, section A). */
export function useGuestStart(stationId: string, evseId: string, paid: boolean): GuestStart {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<StartNotice>('none');
  const controller = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  async function run(
    step: (progress: GuestStartProgress) => Promise<GuestStartResponse>,
  ): Promise<GuestStartResponse | null> {
    const current = new AbortController();
    controller.current = current;
    setNotice('none');
    try {
      return await step({
        onChecking: (checking) => {
          if (!current.signal.aborted) setNotice(checking ? 'checking' : 'none');
        },
        signal: current.signal,
      });
    } catch (err) {
      if (current.signal.aborted) return null;
      if (err instanceof GuestStartUnknownError) {
        setNotice('unknown');
        return null;
      }
      const released = paid ? holdReleasedOf(err) : null;
      if (released != null) setNotice(released ? 'no_money' : 'hold_may_remain');
      throw err;
    }
  }

  return {
    checking: notice === 'checking',
    start: (body) => run((progress) => startGuestSession(stationId, evseId, body, progress)),
    confirm: (sessionToken, details) =>
      run((progress) => confirmGuestPayment(stationId, evseId, sessionToken, details, progress)),
    notice:
      notice === 'none' ? null : (
        <Alert
          variant={notice === 'unknown' || notice === 'hold_may_remain' ? 'warning' : 'info'}
          role="status"
          data-testid={`guest-start-${notice.replace(/_/g, '-')}`}
        >
          {notice === 'checking' || notice === 'no_money' ? (
            <Info className="h-4 w-4" />
          ) : (
            <AlertTriangle className="h-4 w-4" />
          )}
          <AlertDescription>
            {t(
              notice === 'checking'
                ? 'guest.startChecking'
                : notice === 'unknown'
                  ? 'guest.startUnknown'
                  : notice === 'no_money'
                    ? 'guest.noMoneyTaken'
                    : 'guest.holdMayRemain',
            )}
          </AlertDescription>
        </Alert>
      ),
  };
}

/** How long a page waits for the answer about an earlier start before it goes on. */
export const OWN_SESSION_WAIT_MS = 8000;

export interface OwnGuestSession {
  /** True while the server is asked; the page waits. */
  checking: boolean;
  sessionToken: string | null;
  /**
   * What the page says when the answer did not come in time: a session may be running,
   * with the way to ask again. The page works meanwhile.
   */
  notice: React.JSX.Element | null;
}

/**
 * On the charger and checkout pages: the running session of this device at the EVSE,
 * found when the guest scans the code again.
 */
export function useOwnGuestSession(
  stationId: string | undefined,
  evseId: string | undefined,
): OwnGuestSession {
  const { t } = useTranslation();
  const [round, setRound] = useState(0);
  const [state, setState] = useState<{
    checking: boolean;
    sessionToken: string | null;
    gaveUp: boolean;
  }>(() => ({
    checking: stationId != null && evseId != null && readStartKey(stationId, evseId) != null,
    sessionToken: null,
    gaveUp: false,
  }));
  useEffect(() => {
    if (stationId == null || evseId == null) return;
    const startKey = readStartKey(stationId, evseId);
    if (startKey == null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setState({ checking: false, sessionToken: null, gaveUp: true });
    }, OWN_SESSION_WAIT_MS);
    liveGuestSession(stationId, evseId, startKey, {
      onChecking: () => undefined,
      signal: controller.signal,
    })
      .then((sessionToken) => {
        clearTimeout(timer);
        if (!controller.signal.aborted) setState({ checking: false, sessionToken, gaveUp: false });
      })
      .catch(() => undefined);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [stationId, evseId, round]);
  return {
    checking: state.checking,
    sessionToken: state.sessionToken,
    notice: state.gaveUp ? (
      <Alert variant="warning" role="status" className="text-left" data-testid="guest-own-unknown">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription>
          <p>{t('guest.ownSessionUnknown')}</p>
          <Button
            type="button"
            variant="link"
            size="inline"
            onClick={() => {
              setState({ checking: true, sessionToken: null, gaveUp: false });
              setRound((n) => n + 1);
            }}
          >
            {t('guest.askAgain')}
          </Button>
        </AlertDescription>
      </Alert>
    ) : null,
  };
}
