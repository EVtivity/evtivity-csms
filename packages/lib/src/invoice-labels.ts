// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { UI_LANGUAGES } from './languages.js';

/**
 * Labels of the invoice PDF in the five supported languages: the defaults an
 * invoice template starts from (operators change them per template). The
 * on-screen invoice uses the CSMS locale files (`invoices.*`); keep the
 * wording of both in step. Browser-safe (`@evtivity/lib/invoice-labels`).
 */

export const INVOICE_LANGUAGES = UI_LANGUAGES;
export type InvoiceLanguage = (typeof INVOICE_LANGUAGES)[number];

/** The columns a template can show in the line table, in no particular order. */
export const SESSION_TABLE_COLUMNS = [
  'description',
  'date',
  'startTime',
  'endTime',
  'duration',
  'site',
  'station',
  'unit',
  'evse',
  'connector',
  'token',
  'driver',
  'energyKwh',
  'pricePerKwh',
  'quantity',
  'unitPrice',
  'energyFee',
  'timeFee',
  'sessionFee',
  'idleFee',
  'net',
  'taxRate',
  'tax',
  'gross',
  'transactionId',
  'tariff',
] as const;
export type SessionTableColumn = (typeof SESSION_TABLE_COLUMNS)[number];

export interface InvoiceLabels {
  /** BCP 47 locale for numbers, amounts, and dates. */
  locale: string;
  title: string;
  /** Title of a credit note. */
  creditNoteTitle: string;
  billedTo: string;
  from: string;
  /** The invoice or credit note number row of the DIN 5008 information block. */
  documentNumber: string;
  status: string;
  issued: string;
  due: string;
  statuses: Record<'draft' | 'issued' | 'paid' | 'void' | 'credited', string>;
  /** On a credit note: the invoice it credits. */
  creditsInvoice: string;
  /** On a credited invoice: the credit note that credited it. */
  creditedBy: string;
  /** The reason of a credit note. */
  reason: string;
  /** On a credit note of a paid invoice: the refund is made outside EVtivity. */
  creditNotePaidNote: string;
  /** Fleet invoice: the billed calendar month. */
  period: string;
  /** Fleet invoice bill-to block: the VAT or tax ID; "{id}" is replaced. */
  taxId: string;
  /** "From" block: the seller's VAT ID (company.vatId); "{id}" is replaced. */
  sellerVatId: string;
  /** "From" block: the seller's tax number (company.taxNumber); "{id}" is replaced. */
  sellerTaxNumber: string;
  /** "From" block: the company registration number; "{id}" is replaced. */
  registrationNumber: string;
  /** Fleet invoice: the subtotal row of a driver's sessions; "{driver}" is replaced. */
  driverSubtotal: string;
  /** Fleet invoice: the group of sessions whose driver was deleted. */
  unknownDriver: string;
  /** Fleet invoice: the group of sessions of the fleet's RFID cards no member held. */
  fleetCards: string;
  /** Member invoice and its credit note: the fleet whose account the sessions were charged on; "{fleet}" is replaced. */
  viaFleet: string;
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  /** A tax rate value; "{rate}" is replaced with the number (formatTaxRatePercent). */
  taxRateValue: string;
  amount: string;
  taxSummary: string;
  netAmount: string;
  tax: string;
  grossAmount: string;
  subtotal: string;
  totalTax: string;
  total: string;
  amountsNote: string;
  kinds: Record<
    | 'energy'
    | 'time'
    | 'sessionFee'
    | 'idleFee'
    | 'reservationFee'
    | 'cancellationFee'
    | 'noShowFee',
    string
  >;
  /** "{date}" and "{kwh}" are replaced. */
  session: string;
  /** "{n}" and "{label}" are replaced. */
  segment: string;
  /** Fleet invoice idle fee line: "{label}" (kinds.idleFee) and "{minutes}" are replaced. */
  idleFeeMinutes: string;
  /** Heading of the payment block below the totals (printed when an IBAN is set). */
  paymentInformation: string;
  paymentAccountHolder: string;
  paymentIban: string;
  paymentBic: string;
  paymentBank: string;
  /** The reference to quote with a transfer (the invoice number), or of a recorded payment. */
  paymentReference: string;
  /** Open invoice with a due date: "{amount}", "{date}" and "{reference}" are replaced. */
  paymentTransfer: string;
  /** Open invoice without a due date: "{amount}" and "{reference}" are replaced. */
  paymentTransferNoDue: string;
  /** Printed next to the EPC QR code. */
  paymentQrHint: string;
  /** Paid invoice: "{date}" is replaced. */
  paymentPaid: string;
  /** Driver invoice paid by card when it was issued: "{date}" is replaced. */
  paymentPaidByCard: string;
  /** Credit note: nothing to pay. */
  paymentCreditNote: string;
  /** Meta row: the time of the supply, first to last session. */
  servicePeriod: string;
  /** Line table headers per column. */
  columns: Record<SessionTableColumn, string>;
  /** Discount sub-row under a discounted line: "{label}" is the operator's discount label. */
  discountRow: string;
  /** Totals: the sum of the line discounts. */
  discountsTotal: string;
  /** Totals: the net before discounts. */
  listSubtotal: string;
  /** Footer page number: "{page}" and "{pages}" are replaced. */
  pageNumber: string;
  /** Printed next to a payment QR code that is not an EPC code. */
  paymentQrFallbackHint: string;
  /** Printed on a reverse charge invoice (VAT Directive Art. 226(11a), § 14a Abs. 5 UStG). */
  reverseChargeNote: string;
}

export const INVOICE_LABELS: Record<InvoiceLanguage, InvoiceLabels> = {
  en: {
    locale: 'en-US',
    title: 'INVOICE',
    creditNoteTitle: 'CREDIT NOTE',
    billedTo: 'BILLED TO',
    from: 'FROM',
    documentNumber: 'Number',
    status: 'Status',
    issued: 'Issued',
    due: 'Due',
    statuses: {
      draft: 'Draft',
      issued: 'Issued',
      paid: 'Paid',
      void: 'Void',
      credited: 'Credited',
    },
    creditsInvoice: 'Credits invoice',
    creditedBy: 'Credit note',
    reason: 'Reason',
    creditNotePaidNote: 'The credited invoice was paid. The amount is refunded separately.',
    period: 'Period',
    taxId: 'VAT ID: {id}',
    sellerVatId: 'VAT ID: {id}',
    sellerTaxNumber: 'Tax ID: {id}',
    registrationNumber: 'Registration no.: {id}',
    driverSubtotal: 'Subtotal {driver}',
    unknownDriver: 'Unknown driver',
    fleetCards: 'Fleet RFID Cards',
    viaFleet: 'Charged on account of {fleet}',
    description: 'DESCRIPTION',
    quantity: 'QTY',
    unitPrice: 'UNIT PRICE',
    taxRate: 'TAX RATE',
    taxRateValue: '{rate}%',
    amount: 'AMOUNT',
    taxSummary: 'TAX SUMMARY',
    netAmount: 'Net amount',
    tax: 'Tax',
    grossAmount: 'Gross amount',
    subtotal: 'Subtotal (net)',
    totalTax: 'Total tax',
    total: 'Total',
    amountsNote: 'Unit prices and amounts exclude tax.',
    kinds: {
      energy: 'Energy',
      time: 'Charging time',
      sessionFee: 'Session fee',
      idleFee: 'Idle fee',
      reservationFee: 'Reservation fee',
      cancellationFee: 'Reservation cancellation fee',
      noShowFee: 'Reservation no-show fee',
    },
    session: 'Charging session {date} ({kwh} kWh)',
    segment: 'Segment {n}: {label}',
    idleFeeMinutes: '{label}, {minutes} min',
    paymentInformation: 'PAYMENT INFORMATION',
    paymentAccountHolder: 'Account holder',
    paymentIban: 'IBAN',
    paymentBic: 'BIC',
    paymentBank: 'Bank',
    paymentReference: 'Payment reference',
    paymentTransfer:
      'Please transfer {amount} by {date}, quoting the payment reference {reference}.',
    paymentTransferNoDue: 'Please transfer {amount}, quoting the payment reference {reference}.',
    paymentQrHint: 'Scan with your banking app to pay by SEPA transfer.',
    paymentPaid: 'Paid on {date}. No payment is due.',
    paymentPaidByCard: 'Paid by card on {date}. No payment is due.',
    paymentCreditNote: 'No payment is due. The amount is refunded or offset against open invoices.',
    servicePeriod: 'Service period',
    discountRow: 'Discount: {label}',
    discountsTotal: 'Discounts',
    listSubtotal: 'Subtotal before discounts',
    pageNumber: 'Page {page} of {pages}',
    paymentQrFallbackHint: 'Scan the QR code to pay.',
    reverseChargeNote: 'Reverse charge: the recipient is liable for the VAT.',
    columns: {
      description: 'DESCRIPTION',
      date: 'DATE',
      startTime: 'START',
      endTime: 'END',
      duration: 'DURATION',
      site: 'SITE',
      station: 'STATION',
      unit: 'UNIT',
      evse: 'EVSE',
      connector: 'CONNECTOR',
      token: 'RFID CARD',
      driver: 'DRIVER',
      energyKwh: 'KWH',
      pricePerKwh: 'PRICE/KWH',
      quantity: 'QTY',
      unitPrice: 'UNIT PRICE',
      energyFee: 'ENERGY',
      timeFee: 'TIME',
      sessionFee: 'SESSION FEE',
      idleFee: 'IDLE FEE',
      net: 'AMOUNT',
      taxRate: 'TAX RATE',
      tax: 'TAX',
      gross: 'GROSS',
      transactionId: 'TRANSACTION',
      tariff: 'TARIFF',
    },
  },
  de: {
    locale: 'de-DE',
    title: 'RECHNUNG',
    creditNoteTitle: 'STORNORECHNUNG',
    billedTo: 'RECHNUNGSEMPFÄNGER',
    from: 'RECHNUNGSSTELLER',
    documentNumber: 'Nummer',
    status: 'Status',
    issued: 'Rechnungsdatum',
    due: 'Fällig am',
    statuses: {
      draft: 'Entwurf',
      issued: 'Ausgestellt',
      paid: 'Bezahlt',
      void: 'Storniert',
      credited: 'Storniert (Stornorechnung)',
    },
    creditsInvoice: 'Zu Rechnung',
    creditedBy: 'Stornorechnung',
    reason: 'Grund',
    creditNotePaidNote:
      'Die stornierte Rechnung wurde bezahlt. Der Betrag wird gesondert erstattet.',
    period: 'Zeitraum',
    taxId: 'USt-IdNr.: {id}',
    sellerVatId: 'USt-IdNr.: {id}',
    sellerTaxNumber: 'Steuernummer: {id}',
    registrationNumber: 'Registernummer: {id}',
    driverSubtotal: 'Zwischensumme {driver}',
    unknownDriver: 'Unbekannter Fahrer',
    fleetCards: 'RFID-Karten der Flotte',
    viaFleet: 'Abgerechnet über das Konto von {fleet}',
    description: 'BESCHREIBUNG',
    quantity: 'MENGE',
    unitPrice: 'EINZELPREIS',
    taxRate: 'STEUERSATZ',
    taxRateValue: '{rate}\u00a0%',
    amount: 'BETRAG',
    taxSummary: 'STEUERAUFSTELLUNG',
    netAmount: 'Nettobetrag',
    tax: 'Steuer',
    grossAmount: 'Bruttobetrag',
    subtotal: 'Zwischensumme (netto)',
    totalTax: 'Steuer gesamt',
    total: 'Gesamtbetrag',
    amountsNote: 'Einzelpreise und Beträge ohne Steuer.',
    kinds: {
      energy: 'Energie',
      time: 'Ladezeit',
      sessionFee: 'Gebühr pro Vorgang',
      idleFee: 'Standgebühr',
      reservationFee: 'Reservierungsgebühr',
      cancellationFee: 'Stornogebühr Reservierung',
      noShowFee: 'Gebühr für nicht genutzte Reservierung',
    },
    session: 'Ladevorgang {date} ({kwh} kWh)',
    segment: 'Abschnitt {n}: {label}',
    idleFeeMinutes: '{label}, {minutes} Min.',
    paymentInformation: 'ZAHLUNGSINFORMATIONEN',
    paymentAccountHolder: 'Kontoinhaber',
    paymentIban: 'IBAN',
    paymentBic: 'BIC',
    paymentBank: 'Bank',
    paymentReference: 'Verwendungszweck',
    paymentTransfer:
      'Bitte überweisen Sie {amount} bis zum {date} unter Angabe des Verwendungszwecks {reference}.',
    paymentTransferNoDue:
      'Bitte überweisen Sie {amount} unter Angabe des Verwendungszwecks {reference}.',
    paymentQrHint: 'Mit der Banking-App scannen, um per SEPA-Überweisung zu bezahlen.',
    paymentPaid: 'Bezahlt am {date}. Es ist keine Zahlung fällig.',
    paymentPaidByCard: 'Am {date} per Karte bezahlt. Es ist keine Zahlung fällig.',
    paymentCreditNote:
      'Es ist keine Zahlung fällig. Der Betrag wird erstattet oder mit offenen Rechnungen verrechnet.',
    servicePeriod: 'Leistungszeitraum',
    discountRow: 'Rabatt: {label}',
    discountsTotal: 'Rabatte',
    listSubtotal: 'Zwischensumme vor Rabatten',
    pageNumber: 'Seite {page} von {pages}',
    paymentQrFallbackHint: 'QR-Code scannen, um zu bezahlen.',
    reverseChargeNote: 'Steuerschuldnerschaft des Leistungsempfängers',
    columns: {
      description: 'BESCHREIBUNG',
      date: 'DATUM',
      startTime: 'BEGINN',
      endTime: 'ENDE',
      duration: 'DAUER',
      site: 'STANDORT',
      station: 'LADESTATION',
      unit: 'EINHEIT',
      evse: 'EVSE',
      connector: 'ANSCHLUSS',
      token: 'RFID-KARTE',
      driver: 'FAHRER',
      energyKwh: 'KWH',
      pricePerKwh: 'PREIS/KWH',
      quantity: 'MENGE',
      unitPrice: 'EINZELPREIS',
      energyFee: 'ENERGIE',
      timeFee: 'ZEIT',
      sessionFee: 'STARTGEBÜHR',
      idleFee: 'BLOCKIERGEBÜHR',
      net: 'BETRAG',
      taxRate: 'STEUERSATZ',
      tax: 'STEUER',
      gross: 'BRUTTO',
      transactionId: 'TRANSAKTION',
      tariff: 'TARIF',
    },
  },
  es: {
    locale: 'es-ES',
    title: 'FACTURA',
    creditNoteTitle: 'NOTA DE CRÉDITO',
    billedTo: 'FACTURADO A',
    from: 'EMISOR',
    documentNumber: 'Número',
    status: 'Estado',
    issued: 'Emitida',
    due: 'Vencimiento',
    statuses: {
      draft: 'Borrador',
      issued: 'Emitida',
      paid: 'Pagada',
      void: 'Anulada',
      credited: 'Acreditada',
    },
    creditsInvoice: 'Acredita la factura',
    creditedBy: 'Nota de crédito',
    reason: 'Motivo',
    creditNotePaidNote: 'La factura acreditada fue pagada. El importe se reembolsa por separado.',
    period: 'Periodo',
    taxId: 'NIF/CIF: {id}',
    sellerVatId: 'NIF-IVA: {id}',
    sellerTaxNumber: 'Identificación fiscal: {id}',
    registrationNumber: 'N.º de registro: {id}',
    driverSubtotal: 'Subtotal {driver}',
    unknownDriver: 'Conductor desconocido',
    fleetCards: 'Tarjetas RFID de la flota',
    viaFleet: 'Cargado a la cuenta de {fleet}',
    description: 'DESCRIPCIÓN',
    quantity: 'CANT.',
    unitPrice: 'PRECIO UNITARIO',
    taxRate: 'TIPO IMPOSITIVO',
    taxRateValue: '{rate}\u00a0%',
    amount: 'IMPORTE',
    taxSummary: 'DESGLOSE DE IMPUESTOS',
    netAmount: 'Base imponible',
    tax: 'Impuesto',
    grossAmount: 'Importe bruto',
    subtotal: 'Subtotal (base imponible)',
    totalTax: 'Total impuestos',
    total: 'Total',
    amountsNote: 'Los precios unitarios y los importes no incluyen impuestos.',
    kinds: {
      energy: 'Energía',
      time: 'Tiempo de carga',
      sessionFee: 'Tarifa por sesión',
      idleFee: 'Tarifa de inactividad',
      reservationFee: 'Tarifa de reserva',
      cancellationFee: 'Tarifa de cancelación de reserva',
      noShowFee: 'Tarifa por reserva no utilizada',
    },
    session: 'Sesión de carga {date} ({kwh} kWh)',
    segment: 'Tramo {n}: {label}',
    idleFeeMinutes: '{label}, {minutes} min',
    paymentInformation: 'INFORMACIÓN DE PAGO',
    paymentAccountHolder: 'Titular de la cuenta',
    paymentIban: 'IBAN',
    paymentBic: 'BIC',
    paymentBank: 'Banco',
    paymentReference: 'Referencia de pago',
    paymentTransfer:
      'Transfiera {amount} antes del {date} indicando la referencia de pago {reference}.',
    paymentTransferNoDue: 'Transfiera {amount} indicando la referencia de pago {reference}.',
    paymentQrHint: 'Escanee el código con su app bancaria para pagar por transferencia SEPA.',
    paymentPaid: 'Pagada el {date}. No hay ningún pago pendiente.',
    paymentPaidByCard: 'Pagada con tarjeta el {date}. No hay ningún pago pendiente.',
    paymentCreditNote:
      'No hay ningún pago pendiente. El importe se reembolsa o se compensa con facturas pendientes.',
    // Spelled as in the invoice templates that migration 0492 stored; both spellings are right.
    servicePeriod: 'Período del servicio',
    discountRow: 'Descuento: {label}',
    discountsTotal: 'Descuentos',
    listSubtotal: 'Subtotal antes de descuentos',
    pageNumber: 'Página {page} de {pages}',
    paymentQrFallbackHint: 'Escanee el código QR para pagar.',
    reverseChargeNote: 'Inversión del sujeto pasivo',
    columns: {
      description: 'DESCRIPCIÓN',
      date: 'FECHA',
      startTime: 'INICIO',
      endTime: 'FIN',
      duration: 'DURACIÓN',
      site: 'UBICACIÓN',
      station: 'ESTACIÓN',
      unit: 'UNIDAD',
      evse: 'EVSE',
      connector: 'CONECTOR',
      token: 'TARJETA RFID',
      driver: 'CONDUCTOR',
      energyKwh: 'KWH',
      pricePerKwh: 'PRECIO/KWH',
      quantity: 'CANT.',
      unitPrice: 'PRECIO UNITARIO',
      energyFee: 'ENERGÍA',
      timeFee: 'TIEMPO',
      sessionFee: 'TARIFA DE SESIÓN',
      idleFee: 'TARIFA DE INACTIVIDAD',
      net: 'IMPORTE',
      taxRate: 'TIPO IMPOSITIVO',
      tax: 'IMPUESTO',
      gross: 'BRUTO',
      transactionId: 'TRANSACCIÓN',
      tariff: 'TARIFA',
    },
  },
  zh: {
    locale: 'zh-CN',
    title: '发票',
    creditNoteTitle: '贷项通知单',
    billedTo: '账单对象',
    from: '开票方',
    documentNumber: '编号',
    status: '状态',
    issued: '开具日期',
    due: '到期日',
    statuses: {
      draft: '草稿',
      issued: '已开具',
      paid: '已支付',
      void: '已作废',
      credited: '已贷记',
    },
    creditsInvoice: '对应发票',
    creditedBy: '贷项通知单',
    reason: '原因',
    creditNotePaidNote: '被贷记的发票已支付。款项将另行退还。',
    period: '账期',
    taxId: '税号：{id}',
    sellerVatId: '增值税号：{id}',
    sellerTaxNumber: '税号：{id}',
    registrationNumber: '注册号：{id}',
    driverSubtotal: '{driver} 小计',
    unknownDriver: '未知驾驶员',
    fleetCards: '车队 RFID 卡',
    viaFleet: '通过 {fleet} 账户计费',
    description: '描述',
    quantity: '数量',
    unitPrice: '单价',
    taxRate: '税率',
    taxRateValue: '{rate}%',
    amount: '金额',
    taxSummary: '税额明细',
    netAmount: '不含税金额',
    tax: '税额',
    grossAmount: '含税金额',
    subtotal: '小计（不含税）',
    totalTax: '税额合计',
    total: '合计',
    amountsNote: '单价和金额均不含税。',
    kinds: {
      energy: '电量',
      time: '充电时长',
      sessionFee: '每次会话费用',
      idleFee: '闲置费',
      reservationFee: '预约保留费',
      cancellationFee: '预约取消费',
      noShowFee: '预约未到场费',
    },
    session: '充电会话 {date}（{kwh} kWh）',
    segment: '第 {n} 段：{label}',
    idleFeeMinutes: '{label}，{minutes} 分钟',
    paymentInformation: '付款信息',
    paymentAccountHolder: '账户持有人',
    paymentIban: 'IBAN',
    paymentBic: 'BIC',
    paymentBank: '银行',
    paymentReference: '付款备注',
    paymentTransfer: '请于 {date} 前转账 {amount}，并注明付款备注 {reference}。',
    paymentTransferNoDue: '请转账 {amount}，并注明付款备注 {reference}。',
    paymentQrHint: '使用银行应用扫描二维码，通过 SEPA 转账付款。',
    paymentPaid: '已于 {date} 付款，无需再付款。',
    paymentPaidByCard: '已于 {date} 通过银行卡付款，无需再付款。',
    paymentCreditNote: '无需付款。该金额将退还或与未结发票抵销。',
    servicePeriod: '服务期间',
    discountRow: '折扣：{label}',
    discountsTotal: '折扣',
    listSubtotal: '折扣前小计',
    pageNumber: '第 {page} 页，共 {pages} 页',
    paymentQrFallbackHint: '扫描二维码付款。',
    reverseChargeNote: '反向征收（Reverse charge）：由收票方缴纳增值税。',
    columns: {
      description: '描述',
      date: '日期',
      startTime: '开始',
      endTime: '结束',
      duration: '时长',
      site: '站点',
      station: '充电桩',
      unit: '单元',
      evse: 'EVSE',
      connector: '接口',
      token: 'RFID 卡',
      driver: '驾驶员',
      energyKwh: '千瓦时',
      pricePerKwh: '每千瓦时价格',
      quantity: '数量',
      unitPrice: '单价',
      energyFee: '电量费',
      timeFee: '时长费',
      sessionFee: '启动费',
      idleFee: '占位费',
      net: '金额',
      taxRate: '税率',
      tax: '税额',
      gross: '含税金额',
      transactionId: '交易',
      tariff: '资费',
    },
  },
  'zh-TW': {
    locale: 'zh-TW',
    title: '發票',
    creditNoteTitle: '貸項通知單',
    billedTo: '帳單對象',
    from: '開立方',
    documentNumber: '編號',
    status: '狀態',
    issued: '開立日期',
    due: '到期日',
    statuses: {
      draft: '草稿',
      issued: '已開立',
      paid: '已付款',
      void: '已作廢',
      credited: '已貸記',
    },
    creditsInvoice: '對應發票',
    creditedBy: '貸項通知單',
    reason: '原因',
    creditNotePaidNote: '被貸記的發票已付款。款項將另行退還。',
    period: '帳期',
    taxId: '統一編號：{id}',
    sellerVatId: '加值稅號：{id}',
    sellerTaxNumber: '稅號：{id}',
    registrationNumber: '登記字號：{id}',
    driverSubtotal: '{driver} 小計',
    unknownDriver: '未知駕駛員',
    fleetCards: '車隊 RFID 卡',
    viaFleet: '透過 {fleet} 帳戶計費',
    description: '描述',
    quantity: '數量',
    unitPrice: '單價',
    taxRate: '稅率',
    taxRateValue: '{rate}%',
    amount: '金額',
    taxSummary: '稅額明細',
    netAmount: '未稅金額',
    tax: '稅額',
    grossAmount: '含稅金額',
    subtotal: '小計（未稅）',
    totalTax: '稅額合計',
    total: '合計',
    amountsNote: '單價與金額均未稅。',
    kinds: {
      energy: '電量',
      time: '充電時長',
      sessionFee: '每次會話費用',
      idleFee: '閒置費',
      reservationFee: '預約保留費',
      cancellationFee: '預約取消費',
      noShowFee: '預約未到場費',
    },
    session: '充電會話 {date}（{kwh} kWh）',
    segment: '第 {n} 段：{label}',
    idleFeeMinutes: '{label}，{minutes} 分鐘',
    paymentInformation: '付款資訊',
    paymentAccountHolder: '帳戶持有人',
    paymentIban: 'IBAN',
    paymentBic: 'BIC',
    paymentBank: '銀行',
    paymentReference: '付款備註',
    paymentTransfer: '請於 {date} 前轉帳 {amount}，並註明付款備註 {reference}。',
    paymentTransferNoDue: '請轉帳 {amount}，並註明付款備註 {reference}。',
    paymentQrHint: '使用銀行應用程式掃描 QR 碼，以 SEPA 轉帳付款。',
    paymentPaid: '已於 {date} 付款，無需再付款。',
    paymentPaidByCard: '已於 {date} 以卡片付款，無需再付款。',
    paymentCreditNote: '無需付款。該金額將退還或與未結發票抵銷。',
    servicePeriod: '服務期間',
    discountRow: '折扣：{label}',
    discountsTotal: '折扣',
    listSubtotal: '折扣前小計',
    pageNumber: '第 {page} 頁，共 {pages} 頁',
    paymentQrFallbackHint: '掃描 QR 碼付款。',
    reverseChargeNote: '反向課稅（Reverse charge）：由買受人繳納加值稅。',
    columns: {
      description: '描述',
      date: '日期',
      startTime: '開始',
      endTime: '結束',
      duration: '時長',
      site: '站點',
      station: '充電樁',
      unit: '單元',
      evse: 'EVSE',
      connector: '插頭',
      token: 'RFID 卡',
      driver: '駕駛員',
      energyKwh: '千瓦時',
      pricePerKwh: '每千瓦時價格',
      quantity: '數量',
      unitPrice: '單價',
      energyFee: '電量費',
      timeFee: '時長費',
      sessionFee: '啟動費',
      idleFee: '佔位費',
      net: '金額',
      taxRate: '稅率',
      tax: '稅額',
      gross: '含稅金額',
      transactionId: '交易',
      tariff: '費率',
    },
  },
};

export function isInvoiceLanguage(value: unknown): value is InvoiceLanguage {
  return typeof value === 'string' && (INVOICE_LANGUAGES as readonly string[]).includes(value);
}

type ComponentKind = keyof InvoiceLabels['kinds'];

function isComponentKind(value: unknown): value is ComponentKind {
  return (
    value === 'energy' ||
    value === 'time' ||
    value === 'sessionFee' ||
    value === 'idleFee' ||
    value === 'reservationFee' ||
    value === 'cancellationFee' ||
    value === 'noShowFee'
  );
}

/**
 * Localized description of a line item from its metadata (`kind`, `segment`,
 * `sessionDate`, `energyWh`). Falls back to the stored English description
 * when the metadata does not say what the line bills.
 */
export function describeLineItem(
  labels: InvoiceLabels,
  description: string,
  metadata: unknown,
): string {
  const summary = describeLineSummary(labels, description, metadata);
  // A fleet invoice line names the station; its driver heads the group.
  const place = lineItemPlace(metadata);
  return place !== '' ? `${summary} · ${place}` : summary;
}

/**
 * The site and station a fleet invoice charging session line recorded at
 * issue; empty on every other line.
 */
export function lineItemPlace(metadata: unknown): string {
  if (metadata == null || typeof metadata !== 'object') return '';
  const meta = metadata as Record<string, unknown>;
  if (meta['kind'] !== 'session') return '';
  return typeof meta['stationName'] === 'string' ? meta['stationName'] : '';
}

/**
 * What the line bills, without the place: the session with date and kWh, or
 * the fee. `formatNumber` prints the kWh and the minutes in the number format
 * of the template, else they follow the invoice language.
 */
export function describeLineSummary(
  labels: InvoiceLabels,
  description: string,
  metadata: unknown,
  formatNumber: (value: number, fractionDigits: number) => string = (value, fractionDigits) =>
    new Intl.NumberFormat(labels.locale, {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(value),
): string {
  if (metadata == null || typeof metadata !== 'object') return description;
  const meta = metadata as Record<string, unknown>;
  const kind = meta['kind'];

  if (kind === 'session') {
    const energyWh = typeof meta['energyWh'] === 'number' ? meta['energyWh'] : 0;
    const kwh = formatNumber(energyWh / 1000, 2);
    const rawDate = typeof meta['sessionDate'] === 'string' ? meta['sessionDate'] : '';
    const parsed = new Date(`${rawDate}T00:00:00Z`);
    const date = Number.isNaN(parsed.getTime())
      ? rawDate
      : new Intl.DateTimeFormat(labels.locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
          parsed,
        );
    return labels.session.replace('{date}', date).replace('{kwh}', kwh);
  }

  if (!isComponentKind(kind)) return description;
  const label = labels.kinds[kind];
  // A fleet invoice shows a session's idle fee as its own line with the
  // billable idle minutes.
  if (kind === 'idleFee' && typeof meta['idleMinutes'] === 'number') {
    const minutes = formatNumber(meta['idleMinutes'], 0);
    return labels.idleFeeMinutes.replace('{label}', label).replace('{minutes}', minutes);
  }
  const segment = meta['segment'];
  return typeof segment === 'number'
    ? labels.segment.replace('{n}', String(segment)).replace('{label}', label)
    : label;
}
