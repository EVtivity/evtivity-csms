// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import source from '../DriverDetail.tsx?raw';

describe('Driver detail header', () => {
  it('draws its header through DetailPage: avatar after Back, Prev and Next in the title row', () => {
    expect(source).toMatch(/<DetailPage\b/);
    expect(source).not.toMatch(/<h1\b/);
    const leadingAt = source.indexOf('leading={');
    const avatarAt = source.indexOf('<AccountAvatar', leadingAt);
    const titleAt = source.indexOf('title={', leadingAt);
    expect(leadingAt).toBeGreaterThan(-1);
    expect(avatarAt).toBeGreaterThan(leadingAt);
    expect(titleAt).toBeGreaterThan(avatarAt);
    expect(source).toContain('nav={<EntityNavButtons resource="drivers"');
  });

  it('keeps avatar editing out of the header: it lives in the Details tab edit form', () => {
    expect(source).not.toContain('DriverAvatarEditButton');
    expect(source).not.toContain('DriverAvatarRemoveButton');
    expect(source).not.toContain('AvatarEditor');
    expect(source).not.toContain('AvatarField');
  });

  it('shows the Simulator Only badge only for the simulator test driver', () => {
    const at = source.indexOf('driver.simulatorOnly === true &&');
    expect(at).toBeGreaterThan(-1);
    expect(source.slice(at, at + 200)).toContain("t('drivers.simulatorOnly')");
  });
});
