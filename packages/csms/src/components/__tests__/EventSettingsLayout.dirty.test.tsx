// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, putMock, deleteMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  putMock: vi.fn(),
  deleteMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/components/ui/language-select', () => ({
  LanguageSelect: ({ value, onChange }: { value: string; onChange: (next: string) => void }) => (
    <button
      data-testid="to-german"
      onClick={() => {
        onChange('de');
      }}
    >
      {value}
    </button>
  ),
}));

vi.mock('@/lib/auth', () => ({ useHasCompanyWidePermission: () => true }));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, put: putMock, delete: deleteMock, post: vi.fn() },
}));

import { EventSettingsLayout } from '../EventSettingsLayout';

// Email HTML the editor normalizes (attribute order, the table body, a trailing paragraph),
// as the stored and default templates do.
const EMAIL_BODY =
  '<div><table width="100%"><tr><td><h1>Hello {{firstName}}</h1><p>Your session ended.</p></td></tr></table></div>';

function templateFor(url: string): Record<string, unknown> {
  const params = new URL(url, 'http://localhost').searchParams;
  const channel = params.get('channel') ?? 'email';
  const eventType = params.get('eventType') ?? '';
  return {
    eventType,
    channel,
    language: 'en',
    subject: channel === 'email' ? `Subject of ${eventType}` : null,
    bodyHtml: channel === 'email' ? EMAIL_BODY : `Text of ${eventType}`,
    isCustomized: false,
  };
}

const WARNING = 'common.unsavedChangesTitle';

interface RenderOptions {
  withToggle?: boolean;
  isSettingsExtraDirty?: () => boolean;
  onSave?: React.ComponentProps<typeof EventSettingsLayout>['onSave'];
}

function renderLayout(options: RenderOptions = {}): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EventSettingsLayout
        sidebarTitle="Events"
        emptyMessage="Pick one"
        sections={[{ title: 'Events', events: ['event.A', 'event.B'] }]}
        channels={['email', 'sms']}
        {...(options.withToggle === true
          ? {
              toggleEndpoint: '/v1/ocpp-event-settings',
              toggleQueryKey: ['ocpp-event-settings'],
              enabledMap: new Map([['event.A:email', true]]),
              defaultEnabled: false,
              onSave: options.onSave ?? vi.fn().mockResolvedValue(null),
            }
          : {})}
        {...(options.isSettingsExtraDirty != null
          ? { isSettingsExtraDirty: options.isSettingsExtraDirty }
          : {})}
      />
    </QueryClientProvider>,
  );
}

async function openEvent(name: string): Promise<void> {
  fireEvent.click(screen.getByText(name));
  await waitFor(() => {
    expect(document.getElementById('tpl-subject')).not.toBeNull();
  });
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'notifications.save' });
}

beforeEach(() => {
  getMock.mockImplementation((url: string) => Promise.resolve(templateFor(url)));
  putMock.mockResolvedValue({});
  deleteMock.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('EventSettingsLayout unsaved changes', () => {
  it('opens templates and switches between them without a warning when nothing changed', async () => {
    renderLayout();
    await openEvent('event.A');
    // Let the editor settle (normalization, sync effects).
    await waitFor(() => {
      expect(document.querySelector('.ProseMirror')).not.toBeNull();
    });
    expect(saveButton().disabled).toBe(true);

    fireEvent.click(screen.getByText('event.B'));
    await waitFor(() => {
      expect((document.getElementById('tpl-subject') as HTMLInputElement).value).toBe(
        'Subject of event.B',
      );
    });
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('warns after a subject edit and stops warning once the edit is undone', async () => {
    renderLayout();
    await openEvent('event.A');
    const subject = document.getElementById('tpl-subject') as HTMLInputElement;

    fireEvent.change(subject, { target: { value: 'Changed' } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(screen.getByText('event.B'));
    expect(screen.getByText(WARNING)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.keepEditing' }));

    fireEvent.change(subject, { target: { value: 'Subject of event.A' } });
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByText('event.B'));
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('warns after an SMS body edit', async () => {
    renderLayout();
    await openEvent('event.A');
    fireEvent.click(screen.getByRole('radio', { name: 'SMS' }));
    await waitFor(() => {
      expect(document.getElementById('tpl-body')).not.toBeNull();
    });
    const body = document.getElementById('tpl-body') as HTMLTextAreaElement;
    expect(body.value).toBe('Text of event.A');
    expect(saveButton().disabled).toBe(true);

    fireEvent.change(body, { target: { value: 'New text' } });
    fireEvent.click(screen.getByText('event.B'));
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  const switches: [string, () => HTMLElement, () => boolean][] = [
    [
      'channel',
      () => screen.getByRole('radio', { name: 'SMS' }),
      () => document.getElementById('tpl-subject') == null,
    ],
    [
      'language',
      () => screen.getByTestId('to-german'),
      () => screen.getByTestId('to-german').textContent === 'de',
    ],
  ];
  it.each(switches)(
    'asks before another %s drops an unsaved text',
    async (_, control, switched) => {
      renderLayout();
      await openEvent('event.A');
      const subject = () => document.getElementById('tpl-subject') as HTMLInputElement;
      fireEvent.change(subject(), { target: { value: 'Changed' } });

      fireEvent.click(control());
      expect(screen.getByText(WARNING)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'common.keepEditing' }));
      expect(switched()).toBe(false);
      expect(subject().value).toBe('Changed');

      fireEvent.click(control());
      fireEvent.click(screen.getByRole('button', { name: 'common.leaveWithoutSaving' }));
      await waitFor(() => {
        expect(switched()).toBe(true);
      });
      await waitFor(() => {
        expect(saveButton().disabled).toBe(true);
      });
    },
  );

  it.each(switches)(
    'opens another %s without a question when nothing changed',
    async (_, control, switched) => {
      renderLayout();
      await openEvent('event.A');
      fireEvent.click(control());
      expect(switched()).toBe(true);
      expect(screen.queryByText(WARNING)).toBeNull();
    },
  );

  it('does not warn after viewing the HTML source without editing it', async () => {
    renderLayout();
    await openEvent('event.A');
    fireEvent.click(screen.getByTitle('editor.htmlSource'));
    fireEvent.click(screen.getByTitle('editor.htmlSource'));
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByText('event.B'));
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('does not warn after a save', async () => {
    renderLayout();
    await openEvent('event.A');
    fireEvent.change(document.getElementById('tpl-subject') as HTMLInputElement, {
      target: { value: 'Saved subject' },
    });
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith(
        '/v1/notification-templates',
        expect.objectContaining({ eventType: 'event.A', subject: 'Saved subject' }),
      );
    });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(true);
    });
    fireEvent.click(screen.getByText('event.B'));
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('counts a channel toggle only while it differs from the stored state', async () => {
    renderLayout({ withToggle: true });
    await openEvent('event.A');
    const toggle = screen.getByRole('switch');

    fireEvent.click(toggle);
    fireEvent.click(screen.getByText('event.B'));
    expect(screen.getByText(WARNING)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.keepEditing' }));

    fireEvent.click(toggle);
    fireEvent.click(screen.getByText('event.B'));
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('warns when the settings extra reports a change', async () => {
    const isSettingsExtraDirty = vi.fn(() => true);
    renderLayout({ isSettingsExtraDirty });
    await openEvent('event.A');
    expect(isSettingsExtraDirty).toHaveBeenCalledWith({
      selectedEvent: 'event.A',
      channel: 'email',
    });
    fireEvent.click(screen.getByText('event.B'));
    expect(screen.getByText(WARNING)).toBeTruthy();
  });
});

describe('EventSettingsLayout save', () => {
  function editSubject(value: string): void {
    fireEvent.change(document.getElementById('tpl-subject') as HTMLInputElement, {
      target: { value },
    });
  }

  it('hands the changed template to the page and sends no request of its own', async () => {
    const onSave = vi.fn().mockResolvedValue({ subject: 'Stored', bodyHtml: EMAIL_BODY });
    renderLayout({ withToggle: true, onSave });
    await openEvent('event.A');
    editSubject('Mine');
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave).toHaveBeenCalledWith({
      eventType: 'event.A',
      channel: 'email',
      language: 'en',
      template: {
        subject: 'Mine',
        bodyHtml: EMAIL_BODY,
        base: { subject: 'Subject of event.A', bodyHtml: EMAIL_BODY },
      },
    });
    expect(putMock).not.toHaveBeenCalled();
    await waitFor(() => {
      expect((document.getElementById('tpl-subject') as HTMLInputElement).value).toBe('Stored');
    });
  });

  it('hands over no template when its text did not change', async () => {
    const onSave = vi.fn().mockResolvedValue(null);
    renderLayout({ withToggle: true, onSave, isSettingsExtraDirty: () => true });
    await openEvent('event.A');
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ template: null }));
    });
  });

  it('keeps the event on when the edited template is refused while turning it off', async () => {
    putMock.mockRejectedValue(new Error('refused'));
    renderLayout({ withToggle: true });
    await openEvent('event.A');
    editSubject('Mine');
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith(
        '/v1/notification-templates',
        expect.objectContaining({ subject: 'Mine' }),
      );
    });
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('refuses a subject over the limit at the field, before a request', async () => {
    renderLayout();
    await openEvent('event.A');
    editSubject('x'.repeat(501));
    expect(screen.getByText('notifications.templateTooLong')).toBeTruthy();
    fireEvent.click(saveButton());
    expect(putMock).not.toHaveBeenCalled();
    editSubject('x'.repeat(500));
    expect(screen.queryByText('notifications.templateTooLong')).toBeNull();
  });
});
