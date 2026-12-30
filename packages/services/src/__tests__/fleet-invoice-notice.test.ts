// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

interface NoticeState {
  contacts: { emails: string[]; language: string | null };
  // The claim of a send (empty: somebody else has it, or it was emailed).
  claimRows: Array<{ claim: string }>;
  sent: boolean;
  statements: string[];
  detail: unknown;
  managers: Array<Record<string, unknown>>;
  managerClaim: boolean;
  fleetEnabled: boolean;
}

const h = vi.hoisted(
  (): NoticeState => ({
    contacts: { emails: [], language: 'de' },
    claimRows: [],
    sent: false,
    statements: [],
    detail: null,
    managers: [],
    managerClaim: true,
    fleetEnabled: true,
  }),
);

const { announceInvoiceChange, announceLedgerChange } = vi.hoisted(() => ({
  announceInvoiceChange: vi.fn(),
  announceLedgerChange: vi.fn(),
}));
vi.mock('@evtivity/database', () => ({
  announceInvoiceChange,
  announceLedgerChange,
  client: vi.fn((strings: TemplateStringsArray) => {
    const text = strings.join('?').replace(/\s+/g, ' ');
    h.statements.push(text);
    if (text.includes('AS sent FROM')) return Promise.resolve([{ sent: h.sent }]);
    return Promise.resolve(h.claimRows);
  }),
  getSystemTimezone: vi.fn(() => Promise.resolve('Europe/Berlin')),
  loadFleetBillingContacts: vi.fn(() => Promise.resolve(h.contacts)),
  loadFleetManagerRecipients: vi.fn(() => Promise.resolve(h.managers)),
  FLEET_MANAGER_INVOICE_NOTICE_PERMISSION: 'invoices:read',
  claimFleetManagerInvoiceNotice: vi.fn(() => Promise.resolve(h.managerClaim)),
  isFleetEnabled: vi.fn(() => Promise.resolve(h.fleetEnabled)),
}));

vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/lib')>()),
  dispatchSystemNotification: vi.fn((_sql: unknown, _event: string, to: { email: string }) =>
    Promise.resolve({ delivered: [{ channel: 'email', recipient: to.email }] }),
  ),
  dispatchDriverNotification: vi.fn(() =>
    Promise.resolve({ delivered: [{ channel: 'email', recipient: 'mia@example.com' }] }),
  ),
}));

vi.mock('../invoice-audit.js', () => ({
  writeInvoiceSentAudit: vi.fn(() => Promise.resolve()),
}));

vi.mock('../invoice.service.js', () => ({
  getInvoice: vi.fn(() => Promise.resolve(h.detail)),
}));

const LOGO = vi.hoisted(() => ({
  filename: 'logo.png',
  content: Buffer.from('png'),
  contentType: 'image/png',
  cid: 'invoice-logo',
}));
vi.mock('../invoice-email-branding.js', () => ({
  invoiceEmailBrandingOrDefault: vi.fn(() =>
    Promise.resolve({
      variables: { invoiceLogo: true, invoiceAccentColor: '#0a7f5a' },
      attachments: [LOGO],
    }),
  ),
}));

const einvoice = vi.hoisted(() => ({
  invoiceEmailAttachments: vi.fn(
    (_detail: unknown, plain: Record<string, unknown>, _log: unknown) => Promise.resolve([plain]),
  ),
}));
vi.mock('../einvoice-store.js', () => einvoice);

vi.mock('../invoice-pdf.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../invoice-pdf.service.js')>()),
  generateInvoicePdf: vi.fn(() => Promise.resolve(Buffer.from('%PDF-1.3'))),
}));

import { dispatchDriverNotification, dispatchSystemNotification } from '@evtivity/lib';
import {
  isFleetEnabled,
  loadFleetBillingContacts,
  loadFleetManagerRecipients,
} from '@evtivity/database';
import { generateInvoicePdf } from '../invoice-pdf.service.js';
import { writeInvoiceSentAudit } from '../invoice-audit.js';
import {
  FLEET_CREDIT_NOTE_EVENT,
  FLEET_INVOICE_EVENT,
  FLEET_MANAGER_INVOICE_EVENT,
  MEMBER_CREDIT_NOTE_EVENT,
  MEMBER_INVOICE_EVENT,
  fleetInvoiceVariables,
  notifyFleetManagersOfInvoice,
  sendAccountInvoiceEmail,
} from '../fleet-invoice-notice.js';

const issuedAt = new Date('2026-10-02T09:00:00Z');

function detail(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    invoice: {
      id: 'inv_f1',
      invoiceNumber: 'INV-202610-0007',
      kind: 'invoice',
      fleetId: 'flt_1',
      periodStart: '2026-09-01',
      language: 'de',
      issuedAt,
      dueAt: new Date('2026-10-16T09:00:00Z'),
      status: 'issued',
      totalCents: 4165,
      amountPaidCents: 0,
      currency: 'EUR',
      creditReason: null,
      memberBilled: false,
      ...overrides,
    },
    lineItems: [{ sessionId: 'ses_1' }, { sessionId: 'ses_1' }, { sessionId: 'ses_2' }],
    driver: null,
    fleet: { id: 'flt_1', name: 'Acme Logistics' },
    taxBreakdown: [],
    creditedInvoice: null,
    creditNote: null,
  };
}

const deps = { templatesDirs: ['/templates'] };
const audit = {
  actor: { actor: 'operator' as const, actorUserId: 'usr_1' },
  log: { warn: vi.fn() },
};

beforeEach(() => {
  vi.clearAllMocks();
  h.contacts = { emails: ['ap@acme.test', 'cfo@acme.test'], language: 'en' };
  h.claimRows = [{ claim: '2026-10-02 09:00:00+00' }];
  h.sent = false;
  h.statements = [];
  h.detail = detail();
  h.fleetEnabled = true;
});

describe('fleetInvoiceVariables', () => {
  it('describes the invoice in the language stored on it', () => {
    const vars = fleetInvoiceVariables(detail() as never);
    expect(vars).toMatchObject({
      invoiceId: 'inv_f1',
      fleetName: 'Acme Logistics',
      invoiceNumber: 'INV-202610-0007',
      periodLabel: 'September 2026',
      issuedAt: issuedAt.toISOString(),
      totalCents: 4165,
      currency: 'EUR',
      sessionCount: 2,
    });
  });

  it('describes a credit note with the credited invoice and a positive amount', () => {
    const vars = fleetInvoiceVariables({
      ...detail({
        kind: 'credit_note',
        invoiceNumber: 'CN-202610-0001',
        totalCents: -4165,
        creditReason: 'Wrong tariff',
      }),
      creditedInvoice: { invoiceNumber: 'INV-202610-0007', paidAt: issuedAt },
    } as never);
    expect(vars).toMatchObject({
      creditNoteNumber: 'CN-202610-0001',
      invoiceNumber: 'INV-202610-0007',
      creditReason: 'Wrong tariff',
      totalCents: 4165,
      wasPaid: true,
    });
  });

  it('fills empty values for a missing fleet, credited invoice, reason and dates', () => {
    const note = fleetInvoiceVariables({
      ...detail({ kind: 'credit_note', issuedAt: null, creditReason: null, totalCents: -100 }),
      fleet: null,
    } as never);
    expect(note).toMatchObject({
      fleetName: '',
      issuedAt: '',
      invoiceNumber: '',
      creditReason: '',
      wasPaid: false,
      totalCents: 100,
    });
    const invoice = fleetInvoiceVariables({
      ...detail({ dueAt: null }),
      lineItems: [{ sessionId: null }, { sessionId: 'ses_1' }],
    } as never);
    expect(invoice).toMatchObject({ dueAt: '', sessionCount: 1 });
  });
});

describe('sendAccountInvoiceEmail', () => {
  it('emails each billing contact once with the PDF attached, in the invoice language', async () => {
    const result = await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit);

    expect(result).toEqual({ status: 'sent', recipients: 2, emailed: true });
    expect(dispatchSystemNotification).toHaveBeenCalledTimes(2);
    expect(dispatchSystemNotification).toHaveBeenCalledWith(
      expect.anything(),
      FLEET_INVOICE_EVENT,
      { email: 'ap@acme.test', language: 'de', timezone: 'Europe/Berlin' },
      expect.objectContaining({
        invoiceNumber: 'INV-202610-0007',
        invoiceLogo: true,
        invoiceAccentColor: '#0a7f5a',
      }),
      ['/templates'],
      [
        {
          filename: 'INV-202610-0007.pdf',
          content: Buffer.from('%PDF-1.3'),
          contentType: 'application/pdf',
        },
        LOGO,
      ],
    );
    expect(h.statements[0]).toContain('SET email_claimed_at = now()');
    expect(h.statements[0]).toContain('sent_at IS NULL');
    expect(h.statements[0]).toContain("interval '15 minutes'");
    expect(h.statements[1]).toContain('SET sent_at = now(), email_claimed_at = NULL');
    // The sent time shows in the invoice lists: refreshed at once (autocommit).
    expect(announceInvoiceChange.mock.calls).toEqual([[]]);
  });

  it('sends the files the e-invoice decision picks in place of the plain PDF', async () => {
    const file = {
      filename: 'INV-202610-0007-zugferd.pdf',
      content: Buffer.from('%PDF zugferd'),
      contentType: 'application/pdf',
    };
    einvoice.invoiceEmailAttachments.mockResolvedValueOnce([file]);
    await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit);
    expect(einvoice.invoiceEmailAttachments).toHaveBeenCalledWith(
      expect.objectContaining({ invoice: expect.objectContaining({ id: 'inv_f1' }) }),
      expect.objectContaining({ filename: 'INV-202610-0007.pdf' }),
      expect.anything(),
    );
    const attachments = vi.mocked(dispatchSystemNotification).mock.calls[0]?.[5];
    expect(attachments).toEqual([file, LOGO]);
  });

  it('audits the send as invoice_sent with the accepted deliveries', async () => {
    await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit);
    expect(writeInvoiceSentAudit).toHaveBeenCalledWith(
      {
        invoiceId: 'inv_f1',
        invoiceNumber: 'INV-202610-0007',
        eventType: FLEET_INVOICE_EVENT,
        delivered: [
          { channel: 'email', recipient: 'ap@acme.test' },
          { channel: 'email', recipient: 'cfo@acme.test' },
        ],
        resend: false,
        actor: audit.actor,
      },
      audit.log,
    );
  });

  it('audits a resend of an invoice emailed before', async () => {
    h.detail = detail({ sentAt: issuedAt });
    await sendAccountInvoiceEmail('inv_f1', 'resend', deps, audit);
    expect(vi.mocked(writeInvoiceSentAudit).mock.calls[0]?.[0]).toMatchObject({ resend: true });
  });

  it('sends nothing when the issue was emailed already', async () => {
    h.claimRows = [];
    h.sent = true;
    expect(await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit)).toEqual({
      status: 'already_sent',
    });
    h.sent = false;
    // Not emailed yet, another process has the claim.
    expect(await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit)).toEqual({
      status: 'sending',
    });
    expect(dispatchSystemNotification).not.toHaveBeenCalled();
    expect(writeInvoiceSentAudit).not.toHaveBeenCalled();
    expect(announceInvoiceChange).not.toHaveBeenCalled();
  });

  it('gives the claim back and sets no sent time when no mail server accepts it', async () => {
    vi.mocked(dispatchSystemNotification)
      .mockResolvedValueOnce({ delivered: [] })
      .mockResolvedValueOnce({ delivered: [] });
    expect(await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit)).toEqual({
      status: 'sent',
      recipients: 2,
      emailed: false,
    });
    expect(h.statements).toHaveLength(2);
    expect(h.statements[1]).toContain('SET email_claimed_at = NULL');
    // Only its own claim, never one that another process took after it ran out.
    expect(h.statements[1]).toContain('AND email_claimed_at = ?::timestamptz');
    expect(announceInvoiceChange).not.toHaveBeenCalled();
  });

  it('gives the claim back when the send throws', async () => {
    vi.mocked(dispatchSystemNotification).mockRejectedValueOnce(new Error('down'));
    await expect(sendAccountInvoiceEmail('inv_f1', 'once', deps, audit)).rejects.toThrow('down');
    expect(h.statements[1]).toContain('SET email_claimed_at = NULL');
  });

  it('keeps the time of the last email when a resend fails', async () => {
    vi.mocked(dispatchSystemNotification)
      .mockResolvedValueOnce({ delivered: [] })
      .mockResolvedValueOnce({ delivered: [] });
    await sendAccountInvoiceEmail('inv_f1', 'resend', deps, audit);
    expect(h.statements).toEqual([]);
  });

  it('resends without the once guard', async () => {
    await sendAccountInvoiceEmail('inv_f1', 'resend', deps, audit);
    expect(h.statements[0]).not.toContain('sent_at IS NULL');
    expect(dispatchSystemNotification).toHaveBeenCalledTimes(2);
  });

  it('sends the credit note event for a credit note', async () => {
    h.detail = detail({ kind: 'credit_note', invoiceNumber: 'CN-202610-0001', totalCents: -4165 });
    await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit);
    expect(vi.mocked(dispatchSystemNotification).mock.calls[0]?.[1]).toBe(FLEET_CREDIT_NOTE_EVENT);
  });

  it('marks nothing and sends nothing without billing contacts', async () => {
    h.contacts = { emails: [], language: 'en' };
    expect(await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit)).toEqual({
      status: 'no_contacts',
    });
    expect(generateInvoicePdf).not.toHaveBeenCalled();
    expect(h.statements).toHaveLength(0);
  });

  it('skips a driver invoice and an unknown invoice', async () => {
    h.detail = detail({ fleetId: null });
    expect(await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit)).toEqual({
      status: 'not_fleet',
    });
    h.detail = null;
    expect(await sendAccountInvoiceEmail('inv_x', 'once', deps, audit)).toEqual({
      status: 'not_found',
    });
  });

  it('renders the PDF before it marks the invoice sent', async () => {
    vi.mocked(generateInvoicePdf).mockRejectedValueOnce(new Error('font missing'));
    await expect(sendAccountInvoiceEmail('inv_f1', 'once', deps, audit)).rejects.toThrow(
      'font missing',
    );
    expect(h.statements).toHaveLength(0);
  });
});

describe('sendAccountInvoiceEmail for a member invoice', () => {
  const memberDriver = { id: 'drv_1', firstName: 'Mia', lastName: 'M', email: 'mia@example.com' };

  beforeEach(() => {
    h.detail = { ...detail({ memberBilled: true, driverId: 'drv_1' }), driver: memberDriver };
  });

  it('sends nothing and leaves the invoice unsent while Fleets is off', async () => {
    h.fleetEnabled = false;
    const result = await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit);
    expect(result).toEqual({ status: 'fleets_off' });
    expect(isFleetEnabled).toHaveBeenCalledWith({ failClosed: true });
    expect(h.statements.some((s) => s.includes('sent_at'))).toBe(false);
    expect(dispatchDriverNotification).not.toHaveBeenCalled();
  });

  it('says that no email went out when no mail server accepted one', async () => {
    vi.mocked(dispatchDriverNotification).mockResolvedValueOnce({ delivered: [] });
    const result = await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit);
    expect(result).toEqual({ status: 'sent', recipients: 1, emailed: false });
  });

  it('emails the driver only, with the PDF and no SMS, never the fleet contacts', async () => {
    const result = await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit);

    expect(result).toEqual({ status: 'sent', recipients: 1, emailed: true });
    expect(loadFleetBillingContacts).not.toHaveBeenCalled();
    expect(dispatchSystemNotification).not.toHaveBeenCalled();
    expect(dispatchDriverNotification).toHaveBeenCalledWith(
      expect.anything(),
      MEMBER_INVOICE_EVENT,
      'drv_1',
      expect.objectContaining({
        invoiceId: 'inv_f1',
        invoiceNumber: 'INV-202610-0007',
        invoiceLogo: true,
      }),
      ['/templates'],
      expect.anything(),
      {
        attachments: [
          {
            filename: 'INV-202610-0007.pdf',
            content: Buffer.from('%PDF-1.3'),
            contentType: 'application/pdf',
          },
          LOGO,
        ],
        sms: false,
      },
    );
    expect(h.statements[0]).toContain('sent_at IS NULL');
    expect(vi.mocked(writeInvoiceSentAudit).mock.calls[0]?.[0]).toMatchObject({
      eventType: MEMBER_INVOICE_EVENT,
      delivered: [{ channel: 'email', recipient: 'mia@example.com' }],
      resend: false,
    });
  });

  // A member who opted in gets the e-invoice by email.
  it('sends the member the e-invoice the opt-in decided in place of the plain PDF', async () => {
    const file = {
      filename: 'INV-202610-0007-zugferd.pdf',
      content: Buffer.from('%PDF zugferd'),
      contentType: 'application/pdf',
    };
    einvoice.invoiceEmailAttachments.mockResolvedValueOnce([file]);
    await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit);
    expect(einvoice.invoiceEmailAttachments).toHaveBeenCalledWith(
      expect.objectContaining({ invoice: expect.objectContaining({ id: 'inv_f1' }) }),
      expect.objectContaining({ filename: 'INV-202610-0007.pdf' }),
      expect.anything(),
    );
    const options = vi.mocked(dispatchDriverNotification).mock.calls[0]?.[6] as {
      attachments: unknown[];
    };
    expect(options.attachments).toEqual([file, LOGO]);
  });

  it('sends the member credit note event for the credit note of a member invoice', async () => {
    h.detail = {
      ...detail({
        memberBilled: true,
        kind: 'credit_note',
        invoiceNumber: 'CN-202610-0001',
        totalCents: -4165,
      }),
      driver: memberDriver,
    };
    await sendAccountInvoiceEmail('inv_f1', 'resend', deps, audit);
    expect(vi.mocked(dispatchDriverNotification).mock.calls[0]?.[1]).toBe(MEMBER_CREDIT_NOTE_EVENT);
    expect(h.statements[0]).not.toContain('sent_at IS NULL');
  });

  it('marks nothing when the driver is gone or has no email', async () => {
    h.detail = { ...detail({ memberBilled: true, driverId: null }), driver: null };
    expect(await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit)).toEqual({
      status: 'no_driver',
    });
    h.detail = {
      ...detail({ memberBilled: true }),
      driver: { ...memberDriver, email: null },
    };
    expect(await sendAccountInvoiceEmail('inv_f1', 'resend', deps, audit)).toEqual({
      status: 'no_email',
    });
    expect(generateInvoicePdf).not.toHaveBeenCalled();
    expect(h.statements).toHaveLength(0);
    expect(dispatchDriverNotification).not.toHaveBeenCalled();
  });

  it('sends nothing when the issue was emailed already', async () => {
    h.claimRows = [];
    h.sent = true;
    expect(await sendAccountInvoiceEmail('inv_f1', 'once', deps, audit)).toEqual({
      status: 'already_sent',
    });
    expect(dispatchDriverNotification).not.toHaveBeenCalled();
  });
});

describe('notifyFleetManagersOfInvoice', () => {
  const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const manager = {
    userId: 'usr_fm',
    email: 'manager@fleet.example',
    phone: undefined,
    firstName: 'Fleet',
    lastName: 'Manager',
    language: 'es',
    timezone: 'Europe/Madrid',
  };

  beforeEach(() => {
    vi.mocked(dispatchSystemNotification).mockClear();
    h.detail = detail();
    h.managers = [manager];
    h.managerClaim = true;
    h.fleetEnabled = true;
  });

  it('tells each fleet user of a new fleet invoice once, with a link to it', async () => {
    const told = await notifyFleetManagersOfInvoice(
      'inv_f1',
      { templatesDirs: ['/t'], csmsUrl: 'https://csms.example/' },
      log,
    );
    expect(told).toBe(1);
    // Invoice notices go to fleet users who may read invoices.
    expect(vi.mocked(loadFleetManagerRecipients).mock.calls[0]?.[2]).toBe('invoices:read');
    const call = vi.mocked(dispatchSystemNotification).mock.calls[0];
    expect(call?.[1]).toBe(FLEET_MANAGER_INVOICE_EVENT);
    expect(call?.[2]).toMatchObject({ email: 'manager@fleet.example', language: 'es' });
    expect(call?.[3]).toMatchObject({
      invoiceNumber: 'INV-202610-0007',
      fleetName: 'Acme Logistics',
      invoiceUrl: 'https://csms.example/invoices/inv_f1',
    });
    h.managerClaim = false;
    expect(await notifyFleetManagersOfInvoice('inv_f1', { templatesDirs: ['/t'] }, log)).toBe(0);
    expect(vi.mocked(dispatchSystemNotification)).toHaveBeenCalledTimes(1);
  });

  it('tells nobody of a credit note, a member invoice or while Fleets is off', async () => {
    for (const overrides of [{ kind: 'credit_note' }, { memberBilled: true }, { fleetId: null }]) {
      h.detail = detail(overrides);
      expect(await notifyFleetManagersOfInvoice('inv_f1', { templatesDirs: ['/t'] }, log)).toBe(0);
    }
    h.detail = detail();
    h.fleetEnabled = false;
    expect(await notifyFleetManagersOfInvoice('inv_f1', { templatesDirs: ['/t'] }, log)).toBe(0);
    expect(vi.mocked(dispatchSystemNotification)).not.toHaveBeenCalled();
  });

  it('logs a failure and goes on', async () => {
    vi.mocked(dispatchSystemNotification).mockRejectedValueOnce(new Error('smtp down'));
    expect(await notifyFleetManagersOfInvoice('inv_f1', { templatesDirs: ['/t'] }, log)).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceId: 'inv_f1' }),
      'Fleet manager invoice notice failed; continuing',
    );
  });
});
