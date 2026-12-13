// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const held = new Set<string>();
vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: vi.fn((_request: unknown, permission: string) =>
    Promise.resolve(held.has(permission)),
  ),
}));

const { ocppPayloadRedaction, redactOcppPayload } = await import('../lib/ocpp-log-redaction.js');

const R = '[redacted]';
const ALL = { tokens: true, costs: true };
const TOKENS = { tokens: true, costs: false };
const COSTS = { tokens: false, costs: true };
const NONE = { tokens: false, costs: false };

const idToken = (value: string): Record<string, unknown> => ({
  idToken: value,
  type: 'ISO14443',
  additionalInfo: [{ additionalIdToken: `${value}-extra`, type: 'Name' }],
});
const maskedIdToken = {
  idToken: R,
  type: 'ISO14443',
  additionalInfo: [{ additionalIdToken: R, type: 'Name' }],
};

describe('ocppPayloadRedaction', () => {
  it('masks tokens without tokens:read and costs without sessions:read', async () => {
    held.clear();
    expect(await ocppPayloadRedaction({} as never)).toEqual(ALL);
    held.add('tokens:read');
    expect(await ocppPayloadRedaction({} as never)).toEqual(COSTS);
    held.add('sessions:read');
    expect(await ocppPayloadRedaction({} as never)).toEqual(NONE);
    held.delete('tokens:read');
    expect(await ocppPayloadRedaction({} as never)).toEqual(TOKENS);
  });
});

describe('redactOcppPayload, OCPP 1.6', () => {
  it('masks idTag in Authorize, StartTransaction, StopTransaction and RemoteStartTransaction', () => {
    for (const action of [
      'Authorize',
      'StartTransaction',
      'StopTransaction',
      'RemoteStartTransaction',
    ]) {
      const out = redactOcppPayload({ idTag: 'CARD-1', connectorId: 1 }, action, TOKENS);
      expect(out, action).toEqual({ idTag: R, connectorId: 1 });
    }
  });

  it('masks ReserveNow idTag and parentIdTag', () => {
    expect(
      redactOcppPayload(
        { idTag: 'CARD-1', parentIdTag: 'PARENT-1', reservationId: 3 },
        'ReserveNow',
        TOKENS,
      ),
    ).toEqual({ idTag: R, parentIdTag: R, reservationId: 3 });
  });

  it('masks every SendLocalList entry, idTagInfo parent included', () => {
    const out = redactOcppPayload(
      {
        listVersion: 4,
        updateType: 'Full',
        localAuthorizationList: [
          { idTag: 'CARD-1', idTagInfo: { status: 'Accepted', parentIdTag: 'PARENT-1' } },
          { idTag: 'CARD-2' },
        ],
      },
      'SendLocalList',
      TOKENS,
    );
    expect(out).toEqual({
      listVersion: 4,
      updateType: 'Full',
      localAuthorizationList: [
        { idTag: R, idTagInfo: { status: 'Accepted', parentIdTag: R } },
        { idTag: R },
      ],
    });
  });

  it('masks the idTagInfo parent of a reply row without an action', () => {
    expect(
      redactOcppPayload(
        { idTagInfo: { status: 'Accepted', parentIdTag: 'PARENT-1' } },
        null,
        TOKENS,
      ),
    ).toEqual({ idTagInfo: { status: 'Accepted', parentIdTag: R } });
  });
});

describe('redactOcppPayload, OCPP 2.1', () => {
  it('masks the IdTokenType of Authorize, TransactionEvent, BatterySwap and RequestBatterySwap', () => {
    for (const action of ['Authorize', 'TransactionEvent', 'BatterySwap', 'RequestBatterySwap']) {
      expect(redactOcppPayload({ idToken: idToken('CARD-1') }, action, TOKENS), action).toEqual({
        idToken: maskedIdToken,
      });
    }
  });

  it('masks idToken and groupIdToken of RequestStartTransaction and ReserveNow', () => {
    for (const action of ['RequestStartTransaction', 'ReserveNow']) {
      expect(
        redactOcppPayload(
          { idToken: idToken('CARD-1'), groupIdToken: idToken('GROUP-1'), id: 9 },
          action,
          TOKENS,
        ),
        action,
      ).toEqual({ idToken: maskedIdToken, groupIdToken: maskedIdToken, id: 9 });
    }
  });

  it('masks every SendLocalList entry and its groupIdToken', () => {
    const out = redactOcppPayload(
      {
        versionNumber: 2,
        updateType: 'Full',
        localAuthorizationList: [
          {
            idToken: idToken('CARD-1'),
            idTokenInfo: { status: 'Accepted', groupIdToken: idToken('GROUP-1') },
          },
        ],
      },
      'SendLocalList',
      TOKENS,
    );
    expect(out).toEqual({
      versionNumber: 2,
      updateType: 'Full',
      localAuthorizationList: [
        {
          idToken: maskedIdToken,
          idTokenInfo: { status: 'Accepted', groupIdToken: maskedIdToken },
        },
      ],
    });
  });

  it('masks the groupIdToken of the Authorize and TransactionEvent replies', () => {
    expect(
      redactOcppPayload(
        { idTokenInfo: { status: 'Accepted', groupIdToken: idToken('GROUP-1') } },
        null,
        TOKENS,
      ),
    ).toEqual({ idTokenInfo: { status: 'Accepted', groupIdToken: maskedIdToken } });
  });

  it('masks CustomerInformation idToken and customerIdentifier and NotifyCustomerInformation data', () => {
    expect(
      redactOcppPayload(
        {
          requestId: 1,
          report: true,
          clear: false,
          idToken: idToken('CARD-1'),
          customerIdentifier: 'CUST-1',
        },
        'CustomerInformation',
        TOKENS,
      ),
    ).toEqual({
      requestId: 1,
      report: true,
      clear: false,
      idToken: maskedIdToken,
      customerIdentifier: R,
    });
    expect(
      redactOcppPayload(
        { data: 'name=Alice', seqNo: 0, requestId: 1 },
        'NotifyCustomerInformation',
        TOKENS,
      ),
    ).toEqual({ data: R, seqNo: 0, requestId: 1 });
  });

  it('masks the contract certificate exchange and the GetTariffs idTokens', () => {
    expect(
      redactOcppPayload({ certificate: 'PEM', idToken: idToken('EMAID-1') }, 'Authorize', TOKENS),
    ).toEqual({ certificate: R, idToken: maskedIdToken });
    expect(
      redactOcppPayload(
        {
          iso15118SchemaVersion: 'v1',
          action: 'Install',
          exiRequest: 'EXI',
          prioritizedEMAIDs: ['E1', 'E2'],
        },
        'Get15118EVCertificate',
        TOKENS,
      ),
    ).toEqual({
      iso15118SchemaVersion: 'v1',
      action: 'Install',
      exiRequest: R,
      prioritizedEMAIDs: [R, R],
    });
    expect(redactOcppPayload({ status: 'Accepted', exiResponse: 'EXI' }, null, TOKENS)).toEqual({
      status: 'Accepted',
      exiResponse: R,
    });
    expect(
      redactOcppPayload(
        {
          status: 'Accepted',
          tariffAssignments: [{ tariffId: 't1', tariffKind: 'DriverTariff', idTokens: ['CARD-1'] }],
        },
        null,
        TOKENS,
      ),
    ).toEqual({
      status: 'Accepted',
      tariffAssignments: [{ tariffId: 't1', tariffKind: 'DriverTariff', idTokens: [R] }],
    });
  });

  it('keeps a certificate of another action', () => {
    expect(
      redactOcppPayload(
        { certificate: 'CA-PEM', certificateType: 'V2GRootCertificate' },
        'InstallCertificate',
        ALL,
      ),
    ).toEqual({
      certificate: 'CA-PEM',
      certificateType: 'V2GRootCertificate',
    });
  });

  it('masks the session costs, limits, tariffs and settlement without sessions:read', () => {
    expect(
      redactOcppPayload(
        {
          eventType: 'Ended',
          idToken: idToken('CARD-1'),
          costDetails: { totalCost: { currency: 'EUR', total: { exclTax: 5 } } },
          transactionInfo: { transactionId: 'tx1', transactionLimit: { maxCost: 20 } },
        },
        'TransactionEvent',
        COSTS,
      ),
    ).toEqual({
      eventType: 'Ended',
      idToken: idToken('CARD-1'),
      costDetails: R,
      transactionInfo: { transactionId: 'tx1', transactionLimit: { maxCost: R } },
    });
    expect(
      redactOcppPayload({ totalCost: 5.23, transactionId: 'tx1' }, 'CostUpdated', COSTS),
    ).toEqual({
      totalCost: R,
      transactionId: 'tx1',
    });
    expect(
      redactOcppPayload({ totalCost: 5, idTokenInfo: { status: 'Accepted' } }, null, COSTS),
    ).toEqual({
      totalCost: R,
      idTokenInfo: { status: 'Accepted' },
    });
    for (const action of ['SetDefaultTariff', 'ChangeTransactionTariff']) {
      expect(
        redactOcppPayload(
          { evseId: 1, tariff: { tariffId: 't1', currency: 'EUR' } },
          action,
          COSTS,
        ),
        action,
      ).toEqual({
        evseId: 1,
        tariff: R,
      });
    }
    expect(
      redactOcppPayload(
        {
          transactionId: 'tx1',
          pspRef: 'psp',
          status: 'Settled',
          settlementAmount: 5,
          settlementTime: 't',
          receiptId: 'r',
          receiptUrl: 'u',
        },
        'NotifySettlement',
        COSTS,
      ),
    ).toEqual({
      transactionId: 'tx1',
      pspRef: R,
      status: 'Settled',
      settlementAmount: R,
      settlementTime: 't',
      receiptId: R,
      receiptUrl: R,
    });
  });
});

describe('redactOcppPayload, vendor and free-form fields', () => {
  it('masks DataTransfer data whole under either redaction, 1.6 string and 2.x JSON', () => {
    for (const flags of [TOKENS, COSTS]) {
      expect(
        redactOcppPayload(
          {
            vendorId: 'org.openchargealliance.costmsg',
            messageId: 'RunningCost',
            data: '{"price":1.23}',
          },
          'DataTransfer',
          flags,
        ),
      ).toEqual({ vendorId: 'org.openchargealliance.costmsg', messageId: 'RunningCost', data: R });
      expect(
        redactOcppPayload(
          { vendorId: 'acme', data: { idToken: 'CARD-1', nested: { note: 'x' } } },
          'DataTransfer',
          flags,
        ),
      ).toEqual({ vendorId: 'acme', data: R });
    }
  });

  it('masks a DataTransfer reply data on a row without an action', () => {
    expect(
      redactOcppPayload({ status: 'Accepted', data: '{"idTag":"CARD-1"}' }, null, TOKENS),
    ).toEqual({
      status: 'Accepted',
      data: R,
    });
  });

  it('masks customData at any depth under either redaction', () => {
    for (const flags of [TOKENS, COSTS]) {
      expect(
        redactOcppPayload(
          {
            evse: { id: 1, customData: { vendorId: 'acme', card: 'CARD-1' } },
            customData: { vendorId: 'acme' },
          },
          'TransactionEvent',
          flags,
        ),
      ).toEqual({ evse: { id: 1, customData: R }, customData: R });
    }
  });

  it('keeps the structured data of a periodic event stream but masks its customData', () => {
    expect(
      redactOcppPayload(
        {
          id: 1,
          pending: 0,
          basetime: 't',
          data: [{ t: 1, v: '230' }],
          customData: { vendorId: 'acme' },
        },
        'NotifyPeriodicEventStream',
        ALL,
      ),
    ).toEqual({ id: 1, pending: 0, basetime: 't', data: [{ t: 1, v: '230' }], customData: R });
  });

  it('keeps vendor fields when nothing is masked', () => {
    const payload = { vendorId: 'acme', data: 'CARD-1', customData: { vendorId: 'acme' } };
    expect(redactOcppPayload(payload, 'DataTransfer', NONE)).toBe(payload);
  });
});

describe('redactOcppPayload, message text carrying prices', () => {
  const text = (content: string): Record<string, unknown> => ({
    format: 'UTF8',
    language: 'en',
    content,
  });
  const masked = { format: 'UTF8', language: 'en', content: R };

  it('masks SetDisplayMessage and NotifyDisplayMessages content without sessions:read', () => {
    expect(
      redactOcppPayload(
        {
          message: {
            id: 1,
            priority: 'NormalCycle',
            message: text('EUR 4.20'),
            messageExtra: [text('0.30/kWh')],
          },
        },
        'SetDisplayMessage',
        COSTS,
      ),
    ).toEqual({
      message: { id: 1, priority: 'NormalCycle', message: masked, messageExtra: [masked] },
    });
    expect(
      redactOcppPayload(
        {
          requestId: 1,
          messageInfo: [{ id: 1, priority: 'AlwaysFront', message: text('EUR 4.20') }],
        },
        'NotifyDisplayMessages',
        COSTS,
      ),
    ).toEqual({ requestId: 1, messageInfo: [{ id: 1, priority: 'AlwaysFront', message: masked }] });
  });

  it('masks personalMessage and updatedPersonalMessage content without sessions:read', () => {
    expect(
      redactOcppPayload(
        {
          totalCost: 4.2,
          idTokenInfo: { status: 'Accepted', personalMessage: text('Price 0.30/kWh') },
          updatedPersonalMessage: text('Cost so far EUR 4.20'),
          updatedPersonalMessageExtra: [text('EUR 4.20')],
        },
        null,
        COSTS,
      ),
    ).toEqual({
      totalCost: R,
      idTokenInfo: { status: 'Accepted', personalMessage: masked },
      updatedPersonalMessage: masked,
      updatedPersonalMessageExtra: [masked],
    });
  });

  it('keeps message text for a reader with sessions:read', () => {
    expect(
      redactOcppPayload(
        { message: { id: 1, message: text('EUR 4.20') } },
        'SetDisplayMessage',
        TOKENS,
      ),
    ).toEqual({ message: { id: 1, message: text('EUR 4.20') } });
  });
});

describe('redactOcppPayload, station configuration variables', () => {
  const master = { component: { name: 'AuthCtrlr' }, variable: { name: 'MasterPassGroupId' } };
  const fallback = {
    component: { name: 'TariffCostCtrlr' },
    variable: { name: 'TariffFallbackMessage', instance: 'en' },
  };
  const other = { component: { name: 'AuthCtrlr' }, variable: { name: 'Enabled' } };

  it('masks NotifyReport values of sensitive variables by their redaction', () => {
    const payload = {
      requestId: 1,
      reportData: [
        { ...master, variableAttribute: [{ type: 'Actual', value: 'GROUP-1' }] },
        { ...fallback, variableAttribute: [{ type: 'Actual', value: 'EUR 0.30/kWh' }] },
        { ...other, variableAttribute: [{ type: 'Actual', value: 'true' }] },
      ],
    };
    expect(redactOcppPayload(payload, 'NotifyReport', TOKENS)).toEqual({
      requestId: 1,
      reportData: [
        { ...master, variableAttribute: [{ type: 'Actual', value: R }] },
        { ...fallback, variableAttribute: [{ type: 'Actual', value: 'EUR 0.30/kWh' }] },
        { ...other, variableAttribute: [{ type: 'Actual', value: 'true' }] },
      ],
    });
    expect(redactOcppPayload(payload, 'NotifyReport', COSTS)).toEqual({
      requestId: 1,
      reportData: [
        { ...master, variableAttribute: [{ type: 'Actual', value: 'GROUP-1' }] },
        { ...fallback, variableAttribute: [{ type: 'Actual', value: R }] },
        { ...other, variableAttribute: [{ type: 'Actual', value: 'true' }] },
      ],
    });
  });

  it('masks GetVariables, SetVariables and NotifyEvent values', () => {
    expect(
      redactOcppPayload(
        {
          getVariableResult: [
            { attributeStatus: 'Accepted', attributeValue: 'GROUP-1', ...master },
          ],
        },
        null,
        TOKENS,
      ),
    ).toEqual({
      getVariableResult: [{ attributeStatus: 'Accepted', attributeValue: R, ...master }],
    });
    expect(
      redactOcppPayload(
        {
          setVariableData: [
            { attributeValue: 'Offline 0.40/kWh', ...fallback },
            { attributeValue: 'false', ...other },
          ],
        },
        'SetVariables',
        COSTS,
      ),
    ).toEqual({
      setVariableData: [
        { attributeValue: R, ...fallback },
        { attributeValue: 'false', ...other },
      ],
    });
    expect(
      redactOcppPayload(
        { eventData: [{ eventId: 1, trigger: 'Delta', actualValue: 'GROUP-1', ...master }] },
        'NotifyEvent',
        TOKENS,
      ),
    ).toEqual({ eventData: [{ eventId: 1, trigger: 'Delta', actualValue: R, ...master }] });
  });

  it('masks the total cost fallback message', () => {
    const total = {
      component: { name: 'TariffCostCtrlr' },
      variable: { name: 'TotalCostFallbackMessage', instance: 'de' },
    };
    expect(
      redactOcppPayload(
        { getVariableResult: [{ attributeValue: 'Kosten folgen', ...total }] },
        null,
        COSTS,
      ),
    ).toEqual({ getVariableResult: [{ attributeValue: R, ...total }] });
  });

  it('masks the 1.6 price text keys in GetConfiguration and ChangeConfiguration', () => {
    expect(
      redactOcppPayload(
        {
          configurationKey: [
            { key: 'DefaultPriceText', readonly: false, value: '{"priceText":"0.30/kWh"}' },
            { key: 'DefaultPrice', readonly: false, value: '0.30' },
            { key: 'LocalAuthListEnabled', readonly: false, value: 'true' },
          ],
        },
        null,
        COSTS,
      ),
    ).toEqual({
      configurationKey: [
        { key: 'DefaultPriceText', readonly: false, value: R },
        { key: 'DefaultPrice', readonly: false, value: R },
        { key: 'LocalAuthListEnabled', readonly: false, value: 'true' },
      ],
    });
    expect(
      redactOcppPayload(
        { key: 'DefaultPriceText,de', value: '0,30 EUR/kWh' },
        'ChangeConfiguration',
        COSTS,
      ),
    ).toEqual({ key: 'DefaultPriceText,de', value: R });
    expect(
      redactOcppPayload({ key: 'DefaultPriceText', value: '0.30' }, 'ChangeConfiguration', TOKENS),
    ).toEqual({ key: 'DefaultPriceText', value: '0.30' });
  });

  it('matches names case-insensitively, the 2.x variable whatever its component', () => {
    const entry = (component: string, variable: string): Record<string, unknown> => ({
      component: { name: component },
      variable: { name: variable },
      variableAttribute: [{ type: 'Actual', value: 'GROUP-1' }],
    });
    const masked = (component: string, variable: string): Record<string, unknown> => ({
      component: { name: component },
      variable: { name: variable },
      variableAttribute: [{ type: 'Actual', value: R }],
    });
    for (const [component, variable] of [
      ['authctrlr', 'masterpassgroupid'],
      ['AUTHCTRLR', 'MasterPassGroupID'],
      ['AcmeAuthCtrlr', 'MasterPassGroupId'],
    ] as const) {
      expect(
        redactOcppPayload({ reportData: [entry(component, variable)] }, 'NotifyReport', TOKENS),
        `${component}.${variable}`,
      ).toEqual({ reportData: [masked(component, variable)] });
    }
    expect(
      redactOcppPayload(
        {
          getVariableResult: [
            { attributeValue: 'EUR 0.30', ...entry('VendorTariff', 'tariffFALLBACKmessage') },
          ],
        },
        null,
        COSTS,
      ),
    ).toEqual({
      getVariableResult: [
        { attributeValue: R, ...masked('VendorTariff', 'tariffFALLBACKmessage') },
      ],
    });
    expect(
      redactOcppPayload(
        { key: 'defaultpricetext,de', value: '0,30 EUR/kWh' },
        'ChangeConfiguration',
        COSTS,
      ),
    ).toEqual({ key: 'defaultpricetext,de', value: R });
    expect(
      redactOcppPayload({ key: 'DEFAULTPRICE', value: '0.30' }, 'ChangeConfiguration', COSTS),
    ).toEqual({ key: 'DEFAULTPRICE', value: R });
  });

  it('leaves unknown variable names alone', () => {
    const payload = {
      reportData: [
        {
          component: { name: 'AuthCtrlr' },
          variable: { name: 'MasterPassGroupIdHint' },
          variableAttribute: [{ value: 'x' }],
        },
      ],
    };
    expect(redactOcppPayload(payload, 'NotifyReport', ALL)).toEqual(payload);
    expect(redactOcppPayload({ key: 'DefaultPriceTextual', value: 'x' }, null, ALL)).toEqual({
      key: 'DefaultPriceTextual',
      value: 'x',
    });
  });
});

describe('redactOcppPayload, shape handling', () => {
  it('returns the payload untouched when nothing is masked', () => {
    const payload = { idToken: idToken('CARD-1'), totalCost: 5 };
    expect(redactOcppPayload(payload, 'TransactionEvent', NONE)).toBe(payload);
  });

  it('never mutates the payload', () => {
    const payload = { idToken: idToken('CARD-1'), totalCost: 5 };
    const copy = structuredClone(payload);
    redactOcppPayload(payload, 'TransactionEvent', ALL);
    expect(payload).toEqual(copy);
  });

  it('keeps an empty idToken (NoAuthorization) and the token type', () => {
    expect(
      redactOcppPayload(
        { idToken: { idToken: '', type: 'NoAuthorization' } },
        'TransactionEvent',
        ALL,
      ),
    ).toEqual({
      idToken: { idToken: '', type: 'NoAuthorization' },
    });
  });

  it('redacts a payload stored as a JSON string and masks any other string whole', () => {
    const out = redactOcppPayload(
      JSON.stringify({ idTag: 'CARD-1', connectorId: 1 }),
      'Authorize',
      TOKENS,
    );
    expect(JSON.parse(out as string)).toEqual({ idTag: R, connectorId: 1 });
    expect(redactOcppPayload('CARD-1', 'Authorize', TOKENS)).toBe(R);
    expect(redactOcppPayload('"CARD-1"', 'Authorize', TOKENS)).toBe(R);
  });

  it('keeps null and number payloads', () => {
    expect(redactOcppPayload(null, null, ALL)).toBeNull();
    expect(redactOcppPayload(3, null, ALL)).toBe(3);
  });

  it('replaces a subtree nested deeper than the mask depth', () => {
    let deep: Record<string, unknown> = { idTag: 'CARD-1' };
    for (let i = 0; i < 80; i++) deep = { child: deep };
    expect(JSON.stringify(redactOcppPayload(deep, null, TOKENS))).not.toContain('CARD-1');
  });
});
