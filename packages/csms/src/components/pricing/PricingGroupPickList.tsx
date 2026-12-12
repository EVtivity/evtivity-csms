// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { EntityPickForm } from '@/components/entity-pick-form';
import {
  PricingGroupCombobox,
  type PricingGroupComboboxItem,
} from '@/components/pricing-group-combobox';

export interface PricingGroupPickListProps {
  /** The group assigned now: named above the field and left out of the results. */
  currentGroup: { id: string; name: string } | null | undefined;
  /** The assign request runs. */
  isPending: boolean;
  /** The submit button label (the page's Assign Pricing Group text). */
  actionLabel: string;
  /** Called with the picked group when the user asks to assign it. */
  onSelect: (group: PricingGroupComboboxItem) => void;
}

/**
 * The pricing group pick on the Assign Pricing Group pages (station, site,
 * driver, fleet): a search combobox over every group (searched and paged on the
 * server) and the Assign Pricing Group button.
 */
export function PricingGroupPickList({
  currentGroup,
  isPending,
  actionLabel,
  onSelect,
}: PricingGroupPickListProps): React.JSX.Element {
  const { t } = useTranslation();
  const [group, setGroup] = useState<PricingGroupComboboxItem | null>(null);

  return (
    <div className="space-y-4">
      {currentGroup != null && (
        <p className="text-sm text-muted-foreground" data-testid="pricing-group-current">
          {t('pricing.currentGroup')}: <span className="text-foreground">{currentGroup.name}</span>
        </p>
      )}
      <EntityPickForm
        id="assign-pricing-group"
        label={t('pricing.pricingGroup')}
        picked={group != null}
        onSubmit={() => {
          if (group != null) onSelect(group);
        }}
        action={
          <Button type="submit" disabled={isPending} className="relative">
            <ButtonPendingLabel pending={isPending}>{actionLabel}</ButtonPendingLabel>
          </Button>
        }
      >
        {(field) => (
          <PricingGroupCombobox
            id={field.id}
            invalid={field.invalid}
            aria-describedby={field['aria-describedby']}
            value={group?.id ?? ''}
            valueLabel={group?.name ?? null}
            excludeIds={currentGroup == null ? undefined : [currentGroup.id]}
            onChange={(_groupId, next) => {
              setGroup(next);
            }}
          />
        )}
      </EntityPickForm>
    </div>
  );
}
