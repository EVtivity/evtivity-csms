// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A floor's name typed in place: Enter or leaving the field keeps it, Escape
// leaves the name as it was.

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { DesignFloor } from '@evtivity/lib/site-layout-design';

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
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onDone(name.trim() === '' ? null : name.trim().slice(0, 80));
      }}
    >
      <Label htmlFor={id} className="sr-only">
        {t('layoutDesigner.floorName')}
      </Label>
      <Input
        id={id}
        autoFocus
        className="w-32"
        value={name}
        onChange={(e) => {
          setName(e.target.value);
        }}
        onBlur={() => {
          onDone(name.trim() === '' ? null : name.trim().slice(0, 80));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onDone(null);
          }
        }}
      />
    </form>
  );
}
