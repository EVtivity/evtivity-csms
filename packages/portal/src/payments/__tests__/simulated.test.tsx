// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { CardSetupProps, GuestPaymentProps } from '../types';

// The account prompt replaces guest payment where a provider cannot take it.
vi.mock('@/components/GuestAccountPrompt', () => ({
  GuestAccountPrompt: () => <p>guest-account-prompt</p>,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => (key.startsWith('errors.') ? `translated:${key}` : key),
  }),
}));

import { ApiError } from '@/lib/api';
import { SimulatedCardSetup } from '../simulated/SimulatedCardSetup';
import { SimulatedGuestPayment } from '../simulated/SimulatedGuestPayment';
import {
  challengeMethodId,
  formatCardNumber,
  formatExpiry,
  isCardNumber,
  isOpenExpiry,
  readTestCards,
  refusedMessage,
} from '../simulated/cards';
import simulatedModule from '../simulated';

const testCards = [
  { number: '4242424242424242', label: 'Approve (Visa)', scenario: 'approve' },
  { number: '4000000000000002', label: 'Decline: card declined', scenario: 'decline' },
  { number: '4000002500003155', label: 'Requires authentication', scenario: 'action' },
];

function cardProps(overrides: Partial<CardSetupProps> = {}): CardSetupProps {
  return {
    session: { provider: 'simulated', customerId: 'cus_sim_1', resultMode: 'sync', testCards },
    submit: vi.fn().mockResolvedValue({ status: 'saved' }),
    submitDetails: vi.fn().mockResolvedValue({ status: 'saved' }),
    onSaved: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

function guestProps(overrides: Partial<GuestPaymentProps> = {}): GuestPaymentProps {
  return {
    config: { provider: 'simulated', resultMode: 'sync', testCards },
    amountCents: 5000,
    currency: 'USD',
    disabled: false,
    pay: vi.fn().mockResolvedValue({ status: 'done' }),
    payDetails: vi.fn(),
    ...overrides,
  };
}

const t = ((key: string) => key) as never;

/** Types a card into the form; the expiration date is always in the future. */
function typeCard(number = '4242424242424242', expiry = '1299', cvc = '123'): void {
  const type = (label: string, value: string): void => {
    fireEvent.change(screen.getByLabelText(`paymentProviders.simulated.${label}`), {
      target: { value },
    });
  };
  type('cardNumber', number);
  type('expiry', expiry);
  type('cvc', cvc);
}

afterEach(() => {
  cleanup();
});

describe('simulated module', () => {
  it('exposes card setup and guest payment', () => {
    expect(simulatedModule.id).toBe('simulated');
    expect(simulatedModule.CardSetup).toBe(SimulatedCardSetup);
    expect(simulatedModule.GuestPayment).toBe(SimulatedGuestPayment);
  });

  describe('cards', () => {
    it('reads valid test cards and skips malformed entries', () => {
      const cards = readTestCards({
        provider: 'simulated',
        testCards: [...testCards, { number: 42 }, null, 'x'],
      });
      expect(cards).toEqual(testCards);
      expect(readTestCards({ provider: 'simulated' })).toEqual([]);
    });

    it('formats a typed number in blocks of four and drops other characters', () => {
      expect(formatCardNumber('4242424242424242')).toBe('4242 4242 4242 4242');
      expect(formatCardNumber('4242-42a')).toBe('4242 42');
      expect(formatCardNumber('1'.repeat(25)).replace(/ /g, '')).toHaveLength(19);
    });

    it('formats a typed expiration date', () => {
      expect(formatExpiry('1')).toBe('1');
      expect(formatExpiry('5')).toBe('05');
      expect(formatExpiry('12')).toBe('12');
      expect(formatExpiry('123')).toBe('12 / 3');
      expect(formatExpiry('12 / 345')).toBe('12 / 34');
    });

    it('checks the length and the check digit of a card number', () => {
      expect(isCardNumber('4242424242424242')).toBe(true);
      expect(isCardNumber('378282246310005')).toBe(true);
      expect(isCardNumber('4242424242424241')).toBe(false);
      expect(isCardNumber('424242424242')).toBe(false);
      expect(isCardNumber('')).toBe(false);
    });

    it('accepts an expiration date until the end of its month', () => {
      const now = new Date(2026, 11, 23);
      expect(isOpenExpiry('12 / 26', now)).toBe(true);
      expect(isOpenExpiry('11 / 26', now)).toBe(false);
      expect(isOpenExpiry('01 / 27', now)).toBe(true);
      expect(isOpenExpiry('13 / 27', now)).toBe(false);
      expect(isOpenExpiry('00 / 27', now)).toBe(false);
      expect(isOpenExpiry('12 / 2', now)).toBe(false);
    });

    it('maps refusal reasons and falls back to the generic text', () => {
      expect(refusedMessage('insufficient_funds', t)).toBe(
        'paymentProviders.refused.insufficient_funds',
      );
      expect(refusedMessage('do_not_honor', t)).toBe('paymentProviders.refused.default');
    });

    it('reads the method id of a method setup challenge only', () => {
      expect(challengeMethodId({ challenge: 'method_setup', methodId: 'pm_sim_1' })).toBe(
        'pm_sim_1',
      );
      expect(challengeMethodId({ challenge: 'hold', paymentId: 'pi_sim_1' })).toBeNull();
      expect(challengeMethodId({ challenge: 'method_setup', methodId: '' })).toBeNull();
      expect(challengeMethodId(null)).toBeNull();
    });
  });

  describe('SimulatedCardSetup', () => {
    it('opens empty without a test notice and submits the typed test card', async () => {
      const props = cardProps();
      const { container } = render(<SimulatedCardSetup {...props} />);
      const inputs = [...container.querySelectorAll('input')];
      expect(inputs.map((input) => input.value)).toEqual(['', '', '']);
      expect(inputs.map((input) => input.autocomplete)).toEqual(['off', 'off', 'off']);
      expect(container.textContent).not.toMatch(/test/i);
      typeCard();
      fireEvent.click(screen.getByRole('button', { name: 'payments.saveCard' }));
      await waitFor(() => {
        expect(props.onSaved).toHaveBeenCalled();
      });
      expect(props.submit).toHaveBeenCalledWith({ testCard: '4242424242424242' });
    });

    it('shows the refusal reason and keeps the form open', async () => {
      const props = cardProps({
        submit: vi.fn().mockResolvedValue({ status: 'refused', reason: 'card_declined' }),
      });
      render(<SimulatedCardSetup {...props} />);
      typeCard('4000000000000002');
      fireEvent.click(screen.getByRole('button', { name: 'payments.saveCard' }));
      expect(await screen.findByText('paymentProviders.refused.card_declined')).toBeTruthy();
      expect(props.submit).toHaveBeenCalledWith({ testCard: '4000000000000002' });
      expect(props.onSaved).not.toHaveBeenCalled();
    });

    it('answers the challenge with approve and saves', async () => {
      const props = cardProps({
        submit: vi.fn().mockResolvedValue({
          status: 'action_required',
          action: {
            provider: 'simulated',
            data: { challenge: 'method_setup', methodId: 'pm_sim_action' },
          },
        }),
      });
      render(<SimulatedCardSetup {...props} />);
      typeCard();
      fireEvent.click(screen.getByRole('button', { name: 'payments.saveCard' }));
      expect(await screen.findByText('paymentProviders.simulated.challengeTitle')).toBeTruthy();
      fireEvent.click(
        screen.getByRole('button', { name: 'paymentProviders.simulated.challengeApprove' }),
      );
      await waitFor(() => {
        expect(props.onSaved).toHaveBeenCalled();
      });
      expect(props.submitDetails).toHaveBeenCalledWith({
        methodId: 'pm_sim_action',
        outcome: 'approve',
      });
    });

    it('returns to the card form when the challenge fails', async () => {
      const props = cardProps({
        submit: vi.fn().mockResolvedValue({
          status: 'action_required',
          action: {
            provider: 'simulated',
            data: { challenge: 'method_setup', methodId: 'pm_sim_action' },
          },
        }),
        submitDetails: vi
          .fn()
          .mockResolvedValue({ status: 'refused', reason: 'authentication_failed' }),
      });
      render(<SimulatedCardSetup {...props} />);
      typeCard();
      fireEvent.click(screen.getByRole('button', { name: 'payments.saveCard' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'paymentProviders.simulated.challengeFail' }),
      );
      expect(
        await screen.findByText('paymentProviders.refused.authentication_failed'),
      ).toBeTruthy();
      expect(props.submitDetails).toHaveBeenCalledWith({
        methodId: 'pm_sim_action',
        outcome: 'fail',
      });
      expect(screen.getByLabelText('paymentProviders.simulated.cardNumber')).toBeTruthy();
    });

    it('shows a setup failure for an action it cannot answer', async () => {
      const props = cardProps({
        submit: vi.fn().mockResolvedValue({
          status: 'action_required',
          action: { provider: 'simulated', data: { challenge: 'unknown' } },
        }),
      });
      render(<SimulatedCardSetup {...props} />);
      typeCard();
      fireEvent.click(screen.getByRole('button', { name: 'payments.saveCard' }));
      expect(await screen.findByText('payments.cardSetupFailed')).toBeTruthy();
    });

    it('shows the API error when the submit throws', async () => {
      const props = cardProps({
        submit: vi.fn().mockRejectedValue(new ApiError(400, { code: 'VALIDATION_ERROR' })),
      });
      render(<SimulatedCardSetup {...props} />);
      typeCard();
      fireEvent.click(screen.getByRole('button', { name: 'payments.saveCard' }));
      expect(await screen.findByText('translated:errors.VALIDATION_ERROR')).toBeTruthy();
    });

    it('declines a card that is no test card and never sends it', () => {
      const props = cardProps();
      render(<SimulatedCardSetup {...props} />);
      typeCard('4012888888881881');
      fireEvent.click(screen.getByRole('button', { name: 'payments.saveCard' }));
      expect(screen.getByText('paymentProviders.refused.card_declined')).toBeTruthy();
      expect(props.submit).not.toHaveBeenCalled();
    });

    it('shows an error on each field that is not filled in', () => {
      const props = cardProps();
      render(<SimulatedCardSetup {...props} />);
      fireEvent.click(screen.getByRole('button', { name: 'payments.saveCard' }));
      for (const key of ['cardNumberInvalid', 'expiryInvalid', 'cvcInvalid']) {
        expect(screen.getByText(`paymentProviders.simulated.${key}`)).toBeTruthy();
      }
      expect(props.submit).not.toHaveBeenCalled();
    });

    it('drops the error of a field when it is edited, and keeps the others', () => {
      render(<SimulatedCardSetup {...cardProps()} />);
      fireEvent.click(screen.getByRole('button', { name: 'payments.saveCard' }));
      fireEvent.change(screen.getByLabelText('paymentProviders.simulated.cardNumber'), {
        target: { value: '4242424242424242' },
      });
      expect(screen.queryByText('paymentProviders.simulated.cardNumberInvalid')).toBeNull();
      expect(screen.getByText('paymentProviders.simulated.cvcInvalid')).toBeTruthy();
    });

    it('cancels', () => {
      const props = cardProps();
      render(<SimulatedCardSetup {...props} />);
      fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
      expect(props.onCancel).toHaveBeenCalled();
    });

    it('shows a failure without test cards', () => {
      render(
        <SimulatedCardSetup
          {...cardProps({ session: { provider: 'simulated', customerId: 'cus_sim_1' } })}
        />,
      );
      expect(screen.getByText('payments.cardSetupFailed')).toBeTruthy();
    });
  });

  describe('SimulatedGuestPayment', () => {
    it('pays with the typed test card', async () => {
      const props = guestProps();
      render(<SimulatedGuestPayment {...props} />);
      typeCard('4000002500003155');
      fireEvent.click(screen.getByRole('button', { name: 'guest.startCharging' }));
      await waitFor(() => {
        expect(props.pay).toHaveBeenCalledWith({ testCard: '4000002500003155' });
      });
    });

    it('shows the error when pay rejects', async () => {
      const props = guestProps({
        pay: vi.fn().mockRejectedValue(new ApiError(400, { code: 'PAYMENT_FAILED' })),
      });
      render(<SimulatedGuestPayment {...props} />);
      typeCard();
      fireEvent.click(screen.getByRole('button', { name: 'guest.startCharging' }));
      expect(await screen.findByText('translated:errors.PAYMENT_FAILED')).toBeTruthy();
    });

    it('declines a card that is no test card and never sends it', () => {
      const props = guestProps();
      render(<SimulatedGuestPayment {...props} />);
      typeCard('4012888888881881');
      fireEvent.click(screen.getByRole('button', { name: 'guest.startCharging' }));
      expect(screen.getByText('paymentProviders.refused.card_declined')).toBeTruthy();
      expect(props.pay).not.toHaveBeenCalled();
    });

    it('checks the page and the card fields together before paying', () => {
      const props = guestProps({ canPay: vi.fn().mockReturnValue(false) });
      render(<SimulatedGuestPayment {...props} />);
      fireEvent.click(screen.getByRole('button', { name: 'guest.startCharging' }));
      expect(screen.getByText('paymentProviders.simulated.cardNumberInvalid')).toBeTruthy();
      typeCard();
      fireEvent.click(screen.getByRole('button', { name: 'guest.startCharging' }));
      expect(props.canPay).toHaveBeenCalledTimes(2);
      expect(props.pay).not.toHaveBeenCalled();
    });

    it('does not pay while disabled', () => {
      const props = guestProps({ disabled: true });
      render(<SimulatedGuestPayment {...props} />);
      const button = screen.getByRole('button', { name: 'guest.startCharging' });
      expect((button as HTMLButtonElement).disabled).toBe(true);
    });

    it('offers the account prompt without test cards', () => {
      render(<SimulatedGuestPayment {...guestProps({ config: { provider: 'simulated' } })} />);
      expect(screen.getByText('guest-account-prompt')).toBeTruthy();
    });
  });
});
