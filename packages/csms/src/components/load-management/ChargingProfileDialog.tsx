// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { CodeBlock } from '@/components/ai/CodeBlock';

/** The raw charging profile JSON of one limit, shared by the EVSE and station tables. */
export function ChargingProfileDialog({
  value,
  onClose,
}: {
  value: { evseNumber: number; profileId: number; profile: Record<string, unknown> } | null;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Dialog
      open={value != null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[95vw] md:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('stations.chargingProfileDetails')}</DialogTitle>
        </DialogHeader>
        {value != null && (
          <>
            <div className="grid grid-cols-1 gap-2 text-sm md:grid-cols-2">
              <div>
                <span className="text-muted-foreground">{t('loadManagement.evse')}: </span>
                {value.evseNumber}
              </div>
              <div>
                <span className="text-muted-foreground">{t('loadManagement.profile')}: </span>
                {value.profileId}
              </div>
            </div>
            <div className="min-w-0">
              <CodeBlock code={JSON.stringify(value.profile, null, 2)} language="JSON" bounded />
            </div>
          </>
        )}
        <DialogFooter>
          <Button
            onClick={() => {
              onClose();
            }}
          >
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
