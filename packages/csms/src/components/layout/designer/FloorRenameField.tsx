// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A floor's name typed in place: Enter or leaving the field keeps it, Escape
// leaves the name as it was.

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FieldError } from '@/components/ui/field-error';
import { FLOOR_NAME_MAX, type DesignFloor } from '@evtivity/lib/site-layout-design';
import { textFits } from './shape-ops';

export function FloorRenameField({
  floor,
  onDone,
}: {
  floor: DesignFloor;
  onDone: (name: string | null) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState(floor.name);
  const tooLong = !textFits(name, FLOOR_NAME_MAX);
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!tooLong) onDone(name.trim() === '' ? null : name.trim());
      }}
    >
      <Label htmlFor={id} className="sr-only">
        {t('layoutDesigner.floorName')}
      </Label>
      <Input
        id={id}
        autoFocus
        className="w-32"
        aria-invalid={tooLong}
        aria-describedby={tooLong ? `${id}-error` : undefined}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
        }}
        onBlur={() => {
          // A name too long stays open with its limit.
          if (!tooLong) onDone(name.trim() === '' ? null : name.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onDone(null);
          }
        }}
      />
      {tooLong && (
        <FieldError id={`${id}-error`}>
          {t('validation.maxLength', { max: FLOOR_NAME_MAX })}
        </FieldError>
      )}
    </form>
  );
}
