// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { UserSearch } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { DriverCombobox } from '@/components/driver-combobox';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { FormField } from '@/components/ui/form-field';

interface DriverToken {
  id: string;
  idToken: string;
  tokenType: string;
  isActive: boolean;
  revokedAt: string | null;
  expiresAt: string | null;
}

interface DriverListItem {
  id: string;
  firstName: string;
  lastName: string;
}

type PickedDriver = { id: string; name: string } | null;

/** A card a station can authorize: active, not revoked or expired. */
export function tokenUsable(token: DriverToken, nowMs: number = Date.now()): boolean {
  return (
    token.isActive &&
    token.revokedAt == null &&
    (token.expiresAt == null || Date.parse(token.expiresAt) > nowMs)
  );
}

/**
 * The driver search beside an ID Token field (Simulate tab, Start Session command):
 * pick a driver, then one of its RFID cards to fill the field. With
 * `simulatorDriverFirst` the simulator test driver is picked when the dialog
 * opens, until the operator picks or clears another. Shown only
 * to users who may read drivers and RFID cards.
 */
export function DriverTokenPicker({
  onPick,
  simulatorDriverFirst = false,
}: {
  onPick: (idToken: string, tokenType: string) => void;
  /** Preselects the simulator test driver, whose RFID cards only simulated stations accept. */
  simulatorDriverFirst?: boolean;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const canReadDrivers = useHasPermission('drivers:read');
  // The driver's RFID cards come from a token route (tokens:read).
  const canReadTokens = useHasPermission('tokens:read');
  const [open, setOpen] = useState(false);
  // Undefined until the operator picks or clears a driver: the test driver applies.
  const [picked, setPicked] = useState<PickedDriver | undefined>(undefined);
  const defaultQuery = useQuery({
    queryKey: ['drivers', 'simulator-test-driver'],
    queryFn: () =>
      api.get<{ data: DriverListItem[] }>(
        '/v1/drivers?simulatorOnly=true&status=active&limit=1&page=1',
      ),
    enabled: open && simulatorDriverFirst,
    staleTime: 60_000,
  });
  const first = defaultQuery.data?.data[0];
  const defaultDriver: PickedDriver =
    first != null ? { id: first.id, name: `${first.firstName} ${first.lastName}`.trim() } : null;
  const driver = picked === undefined ? defaultDriver : picked;
  const tokens = useQuery({
    queryKey: ['drivers', driver?.id ?? '', 'tokens'],
    queryFn: () => api.get<DriverToken[]>(`/v1/drivers/${driver?.id ?? ''}/tokens`),
    enabled: open && driver != null,
  });

  if (!canReadDrivers || !canReadTokens) return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={t('simulate.pickDriverCard')}
        title={t('simulate.pickDriverCard')}
        onClick={() => {
          setOpen(true);
        }}
      >
        <UserSearch className="h-4 w-4" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent scrollable>
          <DialogHeader>
            <DialogTitle>{t('simulate.pickDriverCard')}</DialogTitle>
          </DialogHeader>
          <FormField id="simulate-driver" label={t('simulate.driver')}>
            <DriverCombobox id="simulate-driver" value={driver} onSelect={setPicked} />
          </FormField>
          {driver != null && (
            // Only the card list scrolls: the title and the driver search stay in view.
            <DialogBody className="space-y-2" data-testid="simulate-driver-cards">
              {tokens.isLoading ? (
                <LoadingState />
              ) : tokens.isLoadingError ? (
                <ErrorState
                  onRetry={() => {
                    void tokens.refetch();
                  }}
                />
              ) : (tokens.data ?? []).length === 0 ? (
                <EmptyState>{t('simulate.noDriverCards')}</EmptyState>
              ) : (
                <ul className="divide-y rounded-md border">
                  {(tokens.data ?? []).map((token) => {
                    const usable = tokenUsable(token);
                    return (
                      <li key={token.id}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="row"
                          disabled={!usable}
                          onClick={() => {
                            onPick(token.idToken, token.tokenType);
                            setOpen(false);
                          }}
                        >
                          <span className="min-w-0 flex-1 truncate text-left">{token.idToken}</span>
                          <span className="text-xs text-muted-foreground">{token.tokenType}</span>
                          {!usable && <Badge variant="outline">{t('common.inactive')}</Badge>}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </DialogBody>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
