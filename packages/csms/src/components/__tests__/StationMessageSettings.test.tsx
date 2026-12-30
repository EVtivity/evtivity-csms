// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, putMock, postMock, deleteMock, toastMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  putMock: vi.fn(),
  postMock: vi.fn(),
  deleteMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

const access = vi.hoisted(() => ({ canWrite: true }));
// Mocked so the test can prove the editor renders no History list of its own.
vi.mock('@/components/EntityHistoryTab', () => ({
  EntityHistoryTab: ({ entityType, entityId }: { entityType: string; entityId: string | null }) => (
    <div data-testid="entity-history">{`${entityType}:${entityId ?? '*'}`}</div>
  ),
}));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasCompanyWidePermission: () => access.canWrite };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, put: putMock, post: postMock, delete: deleteMock },
}));

vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { StationMessageSettings } from '../settings/StationMessageSettings';

const TEMPLATES = {
  data: [
    { state: 'available', language: 'en', body: 'EN available', updatedAt: null, updatedBy: null },
    { state: 'available', language: 'de', body: 'DE verfügbar', updatedAt: null, updatedBy: null },
  ],
};

function renderSettings(settings: Record<string, unknown>): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <StationMessageSettings settings={settings} />
    </QueryClientProvider>,
  );
}

/** The page with other saved settings, as after a save. */
function renderSaved(first: Record<string, unknown>): (next: Record<string, unknown>) => void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (settings: Record<string, unknown>) => (
    <QueryClientProvider client={queryClient}>
      <StationMessageSettings settings={settings} />
    </QueryClientProvider>
  );
  const { rerender } = render(tree(first));
  return (next) => {
    rerender(tree(next));
  };
}

function byId(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (element == null) throw new Error(`Missing element #${id}`);
  return element;
}

function saveButton(index: number): HTMLElement {
  const buttons = screen.getAllByRole('button', { name: /common.save|save/i });
  const button = index < 0 ? buttons[buttons.length + index] : buttons[index];
  if (button == null) throw new Error('Missing save button');
  return button;
}

const body = (): HTMLTextAreaElement => byId('station-message-body') as HTMLTextAreaElement;

beforeEach(() => {
  getMock.mockResolvedValue(TEMPLATES);
  putMock.mockResolvedValue({});
  postMock.mockResolvedValue({ rendered: 'preview' });
  deleteMock.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  access.canWrite = true;
});

describe('StationMessageSettings', () => {
  it('edits the templates of the display language by default', async () => {
    renderSettings({ 'stationMessage.language': 'de' });
    await waitFor(() => {
      expect(body().value).toBe('DE verfügbar');
    });
    // Template changes are listed in the Settings History tab, not under the editor.
    expect(screen.queryByTestId('entity-history')).toBeNull();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/station-message-templates/preview',
        expect.objectContaining({ state: 'available', language: 'de' }),
      );
    });
  });

  it('does not request a preview before the templates load', async () => {
    let resolveTemplates: (value: typeof TEMPLATES) => void = () => {};
    getMock.mockReturnValue(
      new Promise((resolve) => {
        resolveTemplates = resolve;
      }),
    );
    renderSettings({ 'stationMessage.language': 'en' });

    // Longer than the 300 ms preview debounce, while the body is still empty.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(postMock).not.toHaveBeenCalled();

    resolveTemplates(TEMPLATES);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/station-message-templates/preview',
        expect.objectContaining({ body: 'EN available' }),
      );
    });
  });

  it('draws the preview again once another price format or brand line is saved', async () => {
    const save = renderSaved({ 'stationMessage.pricingFormat': 'compact' });
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(1);
    });
    save({ 'stationMessage.pricingFormat': 'standard' });
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(2);
    });
    save({
      'stationMessage.pricingFormat': 'standard',
      'stationMessage.brandLine': 'A brand',
    });
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(3);
    });
  });

  it('switches the edited template language and saves with it', async () => {
    renderSettings({ 'stationMessage.language': 'de' });
    await waitFor(() => {
      expect(body().value).toBe('DE verfügbar');
    });

    fireEvent.change(byId('station-message-template-language'), {
      target: { value: 'en' },
    });
    await waitFor(() => {
      expect(body().value).toBe('EN available');
    });

    fireEvent.change(body(), { target: { value: 'EN edited' } });
    fireEvent.click(saveButton(-1));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/station-message-templates/available?language=en', {
        body: 'EN edited',
      });
    });
  });

  it('says why a template was not saved', async () => {
    putMock.mockRejectedValue(new ApiError(400, { error: 'Unknown variable {{x}}' }));
    renderSettings({ 'stationMessage.language': 'en' });
    await waitFor(() => {
      expect(body().value).toBe('EN available');
    });
    fireEvent.change(body(), { target: { value: 'EN changed' } });
    fireEvent.click(saveButton(-1));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'Unknown variable {{x}}',
        variant: 'destructive',
      });
    });
  });

  it('hides every Save and the template Reset for a site-restricted user', async () => {
    access.canWrite = false;
    renderSettings({ 'stationMessage.language': 'en' });
    await waitFor(() => {
      expect(body().value).toBe('EN available');
    });
    // The settings save through PUT /v1/settings/:key, which needs every site too.
    expect(screen.queryAllByRole('button', { name: /common.save|save/i })).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /messages.resetToDefault/ })).toBeNull();
  });

  it('saves the display language setting', async () => {
    renderSettings({ 'stationMessage.language': 'en' });
    fireEvent.change(byId('station-message-display-language'), {
      target: { value: 'zh' },
    });
    fireEvent.click(saveButton(0));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/settings/stationMessage.language', {
        value: 'zh',
      });
    });
  });

  it('lists the tax note and single price variables for the available state', async () => {
    renderSettings({});
    await waitFor(() => {
      expect(screen.getByText('{{taxRatePercent}}')).toBeTruthy();
    });
    for (const name of ['pricesIncludeTax', 'energyPrice', 'timePrice', 'sessionFee', 'idleFee']) {
      expect(screen.getByText(`{{${name}}}`)).toBeTruthy();
    }
  });

  it('keeps the station OCPP ID in the variable list for the available and occupied states', async () => {
    renderSettings({});
    await waitFor(() => {
      expect(screen.getByText('{{stationOcppId}}')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'messages.stateOccupied' }));
    await waitFor(() => {
      expect(screen.getByText('{{stationOcppId}}')).toBeTruthy();
    });
  });

  it('lists the payment terminal states with their variables', async () => {
    renderSettings({});
    fireEvent.click(await screen.findByRole('button', { name: 'messages.stateTerminalReceipt' }));
    await waitFor(() => {
      expect(screen.getByText('{{receiptUrl}}')).toBeTruthy();
    });
    expect(screen.getByText('{{terminalAmount}}')).toBeTruthy();
    expect(screen.queryByText('{{paymentApproved}}')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'messages.stateTerminalResult' }));
    await waitFor(() => {
      expect(screen.getByText('{{paymentApproved}}')).toBeTruthy();
    });
    expect(screen.getByText('{{plugInAnyConnector}}')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'messages.stateTerminalCard' })).toBeTruthy();
  });
});
