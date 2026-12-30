// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get },
}));

import { SiteCombobox } from '../site-combobox';
import { UserCombobox, userComboboxLabel } from '../user-combobox';
import { PartnerCombobox } from '../partner-combobox';
import { StationIdCombobox } from '../station-id-combobox';
import { SiteMultiPicker } from '../site-multi-picker';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';
import { ApiError } from '@/lib/api';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

function wrap(node: React.ReactNode): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
});

describe('SiteCombobox', () => {
  it('lists the first sites on focus and searches the whole list on the server', async () => {
    h.get.mockResolvedValue({ data: [{ id: 'sit_1', name: 'North', city: 'Albany' }], total: 1 });
    const onChange = vi.fn();
    wrap(<SiteCombobox aria-label="site" value="" onChange={onChange} />);
    const field = screen.getByLabelText('site');
    fireEvent.focus(field);
    expect(await screen.findByRole('option', { name: /^North/ })).toBeTruthy();
    expect(h.get).toHaveBeenCalledWith('/v1/sites?page=1&limit=10');

    fireEvent.change(field, { target: { value: 'Nor' } });
    await waitFor(() => {
      expect(h.get).toHaveBeenCalledWith('/v1/sites?page=1&limit=10&search=Nor');
    });
    fireEvent.click(await screen.findByRole('option', { name: /^North/ }));
    expect(onChange).toHaveBeenCalledWith('sit_1', expect.objectContaining({ id: 'sit_1' }));
  });

  it('says that the search failed, not that nothing was found, and lists the sites after Retry', async () => {
    h.get.mockRejectedValue(new Error('offline'));
    wrap(<SiteCombobox aria-label="site" value="" onChange={vi.fn()} />);
    const field = screen.getByLabelText('site');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'Nor' } });
    await waitFor(() => {
      expect(h.get).toHaveBeenCalledWith('/v1/sites?page=1&limit=10&search=Nor');
    });
    expect(await screen.findByText('common.searchFailed')).toBeTruthy();
    expect(screen.queryByText('common.noResults')).toBeNull();

    h.get.mockResolvedValue({ data: [{ id: 'sit_1', name: 'North' }], total: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(await screen.findByRole('option', { name: /^North/ })).toBeTruthy();
    expect(screen.queryByText('common.searchFailed')).toBeNull();
  });

  it('says that nothing was found when the search worked', async () => {
    h.get.mockResolvedValue({ data: [], total: 0 });
    wrap(<SiteCombobox aria-label="site" value="" onChange={vi.fn()} />);
    const field = screen.getByLabelText('site');
    fireEvent.change(field, { target: { value: 'Nor' } });
    expect(await screen.findByText('common.noResults')).toBeTruthy();
    expect(screen.queryByText('common.searchFailed')).toBeNull();
  });

  it('shows no failed search beside a picked site', async () => {
    h.get.mockRejectedValue(new Error('offline'));
    const picker = (value: string) => (
      <SiteCombobox aria-label="site" value={value} valueLabel="North" onChange={vi.fn()} />
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const shown = (value: string) => (
      <QueryClientProvider client={queryClient}>{picker(value)}</QueryClientProvider>
    );
    const { rerender } = render(shown(''));
    expect(await screen.findByText('common.searchFailed')).toBeTruthy();
    rerender(shown('sit_1'));
    expect(screen.queryByText('common.searchFailed')).toBeNull();
  });

  it('says that there are more sites than the list shows', async () => {
    h.get.mockResolvedValue({ data: [{ id: 'sit_1', name: 'North' }], total: 42 });
    wrap(<SiteCombobox aria-label="site" value="" onChange={vi.fn()} />);
    fireEvent.focus(screen.getByLabelText('site'));
    const more = await screen.findByText('common.moreResults');
    expect(more.getAttribute('aria-disabled')).toBe('true');
  });

  function goneSite(): void {
    h.get.mockImplementation((url: string) =>
      url === '/v1/sites/sit_gone'
        ? Promise.reject(new ApiError(404, { error: 'Site not found', code: 'SITE_NOT_FOUND' }))
        : Promise.resolve({ data: [{ id: 'sit_1', name: 'North' }], total: 1 }),
    );
  }

  it('keeps a pick that is gone as an error and holds back the form until it is cleared', async () => {
    goneSite();
    const onSubmit = vi.fn((e: React.SyntheticEvent) => {
      e.preventDefault();
    });
    const onChange = vi.fn();
    function Form(): React.JSX.Element {
      const [value, setValue] = useState('sit_gone');
      return (
        <form aria-label="form" onSubmit={onSubmit}>
          <SiteCombobox
            aria-label="site"
            value={value}
            onChange={(id) => {
              onChange(id);
              setValue(id);
            }}
          />
        </form>
      );
    }
    wrap(<Form />);
    expect(await screen.findByText('common.choiceGone')).toBeTruthy();
    const field = screen.getByLabelText<HTMLInputElement>('site');
    expect(field.value).toBe('common.na');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    fireEvent.submit(screen.getByRole('form'));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field);

    fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.queryByText('common.choiceGone')).toBeNull();
    fireEvent.submit(screen.getByRole('form'));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('leaves the words to the form when it shows an error of its own', async () => {
    goneSite();
    wrap(<SiteCombobox aria-label="site" value="sit_gone" invalid onChange={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('site').value).toBe('common.na');
    });
    expect(screen.queryByText('common.choiceGone')).toBeNull();
  });

  it('names a picked site by id and clears back to none', async () => {
    h.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/v1/sites/sit_far' ? { id: 'sit_far', name: 'Far Away' } : { data: [], total: 0 },
      ),
    );
    const onChange = vi.fn();
    wrap(<SiteCombobox aria-label="site" value="sit_far" onChange={onChange} />);
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('site').value).toBe('Far Away');
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
    expect(onChange).toHaveBeenCalledWith('', null);
  });

  it('reads nothing by id when the caller knows the name', () => {
    h.get.mockResolvedValue({ data: [], total: 0 });
    wrap(<SiteCombobox aria-label="site" value="sit_1" valueLabel="North" onChange={vi.fn()} />);
    expect(screen.getByLabelText<HTMLInputElement>('site').value).toBe('North');
    expect(h.get).not.toHaveBeenCalled();
  });
});

describe('UserCombobox', () => {
  it('names a user by full name, else by email', () => {
    expect(userComboboxLabel({ id: 'u', email: 'a@b.c', firstName: 'Ann', lastName: 'Lee' })).toBe(
      'Ann Lee',
    );
    expect(userComboboxLabel({ id: 'u', email: 'a@b.c', firstName: null, lastName: '' })).toBe(
      'a@b.c',
    );
  });

  it('searches the users and names a picked one by id', async () => {
    h.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/v1/users/usr_9'
          ? { id: 'usr_9', email: 'z@x.y', firstName: 'Zoe', lastName: 'Ng' }
          : {
              data: [{ id: 'usr_1', email: 'a@b.c', firstName: 'Ann', lastName: 'Lee' }],
              total: 1,
            },
      ),
    );
    const onChange = vi.fn();
    wrap(<UserCombobox aria-label="user" value="" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('user'), { target: { value: 'Ann' } });
    await waitFor(() => {
      expect(h.get).toHaveBeenCalledWith('/v1/users?page=1&limit=10&search=Ann');
    });
    fireEvent.click(await screen.findByRole('option', { name: /^Ann Lee/ }));
    expect(onChange).toHaveBeenCalledWith('usr_1', expect.objectContaining({ id: 'usr_1' }));

    cleanup();
    wrap(<UserCombobox aria-label="user" value="usr_9" onChange={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('user').value).toBe('Zoe Ng');
    });
  });
});

describe('PartnerCombobox', () => {
  it('searches the roaming partners', async () => {
    h.get.mockResolvedValue({
      data: [{ id: 'opr_1', name: 'Roam', countryCode: 'DE', partyId: 'ABC' }],
      total: 1,
    });
    const onChange = vi.fn();
    wrap(<PartnerCombobox aria-label="partner" value="" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('partner'), { target: { value: 'Ro' } });
    await waitFor(() => {
      expect(h.get).toHaveBeenCalledWith('/v1/ocpi/partners?page=1&limit=10&search=Ro');
    });
    fireEvent.click(await screen.findByRole('option', { name: /^Roam/ }));
    expect(onChange).toHaveBeenCalledWith('opr_1', expect.objectContaining({ id: 'opr_1' }));
  });
});

describe('StationIdCombobox', () => {
  it('searches the stations of one site and names a picked one by id', async () => {
    h.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/v1/stations/sta_9'
          ? { id: 'sta_9', stationId: 'CS-9' }
          : { data: [{ id: 'sta_1', stationId: 'CS-1' }], total: 1 },
      ),
    );
    wrap(<StationIdCombobox aria-label="station" value="" siteId="sit_1" onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('station'), { target: { value: 'CS' } });
    await waitFor(() => {
      expect(h.get).toHaveBeenCalledWith('/v1/stations?page=1&limit=10&search=CS&siteId=sit_1');
    });

    cleanup();
    wrap(<StationIdCombobox aria-label="station" value="sta_9" onChange={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('station').value).toBe('CS-9');
    });
  });
});

describe('SiteMultiPicker', () => {
  it('names the picked sites by id, adds a searched one and leaves picked ones out of results', async () => {
    h.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/v1/sites?ids=sit_far&limit=100'
          ? { data: [{ id: 'sit_far', name: 'Far' }], total: 1 }
          : {
              data: [
                { id: 'sit_far', name: 'Far' },
                { id: 'sit_1', name: 'North' },
              ],
              total: 2,
            },
      ),
    );
    const onChange = vi.fn();
    wrap(<SiteMultiPicker idPrefix="p" siteIds={['sit_far']} onSiteIdsChange={onChange} />);
    expect(await screen.findByText('Far')).toBeTruthy();
    fireEvent.focus(screen.getByLabelText('sites.searchPlaceholder'));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['North']);
    fireEvent.click(options[0] as HTMLElement);
    expect(onChange).toHaveBeenCalledWith(['sit_far', 'sit_1']);
    fireEvent.click(screen.getByRole('button', { name: 'sites.picker.removeSite' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
