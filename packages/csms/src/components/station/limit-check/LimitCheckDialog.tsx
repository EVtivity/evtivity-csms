// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useUserTimezone } from '@/lib/timezone';
import { StationLimitCheckSection } from './StationLimitCheckSection';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  stationId: string;
  stationOcppId: string;
  isOnline: boolean;
  /** The station's OCPP protocol, for the profile names of the methods; null while not known. */
  ocppProtocol?: string | null;
  /** The station is balanced per EVSE, so the whole-station method adds a TxProfile per EVSE. */
  perEvse?: boolean;
  /** The station takes EVSE Default Limits only (`evseDefaultsOnly`). */
  defaultsOnly?: boolean;
}

/** The Charging Limit Check of one station, opened from its row on the Load Management tab. */
export function LimitCheckDialog({
  open,
  onOpenChange,
  stationId,
  stationOcppId,
  isOnline,
  ocppProtocol = null,
  perEvse = false,
  defaultsOnly = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        scrollable
        className="max-w-[95vw] md:max-w-4xl"
        data-testid="limit-check-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t('limitCheck.dialogTitle', { stationId: stationOcppId })}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {open && (
            <StationLimitCheckSection
              stationId={stationId}
              isOnline={isOnline}
              ocppProtocol={ocppProtocol}
              perEvse={perEvse}
              defaultsOnly={defaultsOnly}
              timezone={timezone}
            />
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
