// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { focusFirstInvalidOnSubmit } from '@evtivity/lib/focus-invalid';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { registerMock, getMock, recaptchaMock, i18nState } = vi.hoisted(() => ({
  i18nState: { language: 'en' },
  registerMock: vi.fn(),
  getMock: vi.fn(),
  recaptchaMock: vi.fn(),
}));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return {
    api: { get: getMock, post: vi.fn() },
    ApiError,
    getApiErrorCode: (err: unknown) =>
      err instanceof ApiError ? ((err.body as { code?: string } | null)?.code ?? null) : null,
    getApiErrorFieldDetails: (err: unknown) =>
      err instanceof ApiError
        ? ((err.body as { details?: Record<string, string> } | null)?.details ?? {})
        : {},
  };
});

vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: { register: typeof registerMock }) => unknown) =>
    selector({ register: registerMock }),
}));

vi.mock('@/lib/recaptcha', () => ({
  executeRecaptcha: recaptchaMock,
  RecaptchaError: class RecaptchaError extends Error {},
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      key === 'validation.passwordMissing'
        ? `missing: ${String(opts?.['rules'])}`
        : key.startsWith('validation.passwordRule.')
          ? key.slice('validation.passwordRule.'.length)
          : key.startsWith('errors.')
            ? `translated:${key}`
            : key,
    i18n: { language: i18nState.language, changeLanguage: vi.fn() },
  }),
}));

vi.mock('@/components/AuthBranding', () => ({
  AuthBranding: () => null,
  AuthFooter: () => null,
  useAuthBranding: () => ({ companyName: null, companyLogo: null, branding: undefined }),
}));

import { ApiError } from '@/lib/api';
import { Register } from '../Register';

// Every GET answers the public features: registration open unless a test says otherwise.
function mockFeatures(features: Record<string, unknown>): void {
  getMock.mockResolvedValue({ registrationEnabled: true, ...features });
}

// Renders the page and waits for the form, which shows once registration is confirmed open.
async function renderPage(): Promise<void> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/register']}>
        <Register />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByLabelText('auth.email');
}

function fill(password: string): void {
  fireEvent.change(screen.getByLabelText('auth.firstName'), { target: { value: 'Jane' } });
  fireEvent.change(screen.getByLabelText('auth.lastName'), { target: { value: 'Doe' } });
  fireEvent.change(screen.getByLabelText('auth.email'), { target: { value: 'jane@example.com' } });
  fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: password } });
}

// The submit stays disabled until the reCAPTCHA config answers.
async function submitWhenReady(): Promise<void> {
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'auth.createAccount' });
  await waitFor(() => {
    expect(button.disabled).toBe(false);
  });
  fireEvent.click(button);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Register', () => {
  it('sends a direct visit to sign-in while registration is closed', async () => {
    getMock.mockResolvedValue({
      recaptchaEnabled: false,
      recaptchaSiteKey: '',
      registrationEnabled: false,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/register']}>
          <Routes>
            <Route path="/register" element={<Register />} />
            <Route path="/login" element={<p>login page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('login page')).toBeTruthy();
    expect(screen.queryByLabelText('auth.email')).toBeNull();
  });

  it('shows the password requirements before submit', async () => {
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    await renderPage();
    expect(screen.getByTestId('password-requirements')).toBeTruthy();
    expect(screen.getByLabelText('auth.password').getAttribute('aria-describedby')).toBe(
      'password-requirements',
    );
  });

  it('names the missing rules and does not call the API', async () => {
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    await renderPage();
    fill('abcdefghijkl');
    await submitWhenReady();
    expect(screen.getByText('missing: uppercase and number')).toBeTruthy();
    expect(registerMock).not.toHaveBeenCalled();
  });

  it('explains a WEAK_PASSWORD reply at the password field', async () => {
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    registerMock.mockRejectedValue(new ApiError(400, { error: 'x', code: 'WEAK_PASSWORD' }));
    await renderPage();
    fill('Abcdefghijk1');
    await submitWhenReady();
    expect(await screen.findByText('translated:errors.WEAK_PASSWORD')).toBeTruthy();
  });

  it('marks the rules a WEAK_PASSWORD reply names', async () => {
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    registerMock.mockRejectedValue(
      new ApiError(400, { error: 'x', code: 'WEAK_PASSWORD', missing: ['symbol'] }),
    );
    await renderPage();
    fill('Abcdefghijk1');
    await submitWhenReady();
    expect(await screen.findByText('missing: symbol')).toBeTruthy();
    const symbol = screen
      .getByTestId('password-requirements')
      .querySelector<HTMLElement>('[data-rule="symbol"]');
    expect(symbol?.dataset.met).toBe('false');
  });

  it('checks the policy the API publishes', async () => {
    mockFeatures({
      recaptchaEnabled: false,
      recaptchaSiteKey: '',
      passwordPolicy: {
        minLength: 14,
        requireUppercase: true,
        requireLowercase: true,
        requireNumber: true,
        requireSymbol: true,
      },
    });
    await renderPage();
    await waitFor(() => {
      expect(
        screen.getByTestId('password-requirements').querySelector('[data-rule="symbol"]'),
      ).toBeTruthy();
    });
    fill('Abcdefghijk1');
    await submitWhenReady();
    expect(screen.getByText('missing: minLength and symbol')).toBeTruthy();
    expect(registerMock).not.toHaveBeenCalled();
  });

  it('sends a reCAPTCHA token when reCAPTCHA is on', async () => {
    mockFeatures({ recaptchaEnabled: true, recaptchaSiteKey: 'site-key' });
    recaptchaMock.mockResolvedValue('captcha-token');
    registerMock.mockResolvedValue(undefined);
    await renderPage();
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/security/public?app=portal');
    });
    // Let the security query settle before submitting.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fill('Abcdefghijk1');
    await submitWhenReady();
    await waitFor(() => {
      expect(registerMock).toHaveBeenCalledWith(
        expect.objectContaining({ recaptchaToken: 'captcha-token', password: 'Abcdefghijk1' }),
      );
    });
    expect(recaptchaMock).toHaveBeenCalledWith('site-key', 'register');
  });

  it('sends the portal language the visitor uses', async () => {
    i18nState.language = 'zh-Hant';
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    registerMock.mockResolvedValue(undefined);
    try {
      await renderPage();
      fill('Abcdefghijk1');
      await submitWhenReady();
      await waitFor(() => {
        expect(registerMock).toHaveBeenCalledWith(expect.objectContaining({ language: 'zh-TW' }));
      });
    } finally {
      i18nState.language = 'en';
    }
  });

  it('sends the generated avatar chosen in the editor', async () => {
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    registerMock.mockResolvedValue(undefined);
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'account.editAvatar' }));
    const dialog = await screen.findByRole('dialog');
    // Generator only: no upload before the account exists.
    expect(screen.queryByRole('radio', { name: 'account.avatarUpload' })).toBeNull();
    const top = await screen.findByLabelText<HTMLSelectElement>('account.avatarOptions.topVariant');
    fireEvent.change(top, { target: { value: 'bob' } });
    fireEvent.click(
      Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'common.save',
      ) as HTMLButtonElement,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    fill('Abcdefghijk1');
    await submitWhenReady();
    await waitFor(() => {
      expect(registerMock).toHaveBeenCalled();
    });
    const body = registerMock.mock.calls[0]?.[0] as { avatar?: Record<string, unknown> };
    expect(body.avatar).toMatchObject({ style: 'avataaars', options: { topVariant: 'bob' } });
    expect(body.avatar).not.toHaveProperty('kind');
  });

  it('asks to check the inbox after the request, for a new and a known email alike', async () => {
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    registerMock.mockResolvedValue(undefined);
    await renderPage();
    fill('Abcdefghijk1');
    await submitWhenReady();
    expect(await screen.findByText('auth.registerCheckEmailTitle')).toBeTruthy();
    expect(screen.getByText('auth.registerCheckEmail')).toBeTruthy();
    expect(screen.queryByLabelText('auth.password')).toBeNull();
    expect(registerMock.mock.calls[0]?.[0]).not.toHaveProperty('avatar');
  });

  it('keeps the check-your-email card when registration closes after the request', async () => {
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    registerMock.mockResolvedValue(undefined);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/register']}>
          <Routes>
            <Route path="/register" element={<Register />} />
            <Route path="/login" element={<p>login page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByLabelText('auth.email');
    fill('Abcdefghijk1');
    await submitWhenReady();
    expect(await screen.findByText('auth.registerCheckEmailTitle')).toBeTruthy();
    mockFeatures({ registrationEnabled: false });
    await queryClient.refetchQueries({ queryKey: ['portal-features'] });
    expect(screen.getByText('auth.registerCheckEmailTitle')).toBeTruthy();
    expect(screen.queryByText('login page')).toBeNull();
  });

  it('shows no form while the features load', () => {
    getMock.mockReturnValue(new Promise(() => undefined));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/register']}>
          <Register />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByLabelText('auth.email')).toBeNull();
    expect(screen.getByRole('link', { name: 'auth.backToLogin' })).toBeTruthy();
  });

  it('shows no form and offers a retry when the features cannot be read', async () => {
    getMock.mockRejectedValue(new ApiError(500, null));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/register']}>
          <Routes>
            <Route path="/register" element={<Register />} />
            <Route path="/login" element={<p>login page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByLabelText('auth.email')).toBeNull();
    expect(screen.queryByText('login page')).toBeNull();
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(await screen.findByLabelText('auth.email')).toBeTruthy();
  });

  describe('legal documents', () => {
    const LEGAL_URL = '/v1/portal/legal/current?lang=en';
    const DOCUMENTS = [
      { key: 'terms_of_service', name: 'Terms of Service', system: true },
      { key: 'charging_rules', name: 'Charging Rules', system: false },
      { key: 'privacy_policy', name: 'Privacy Policy', system: true },
    ].map((d) => ({ ...d, requirement: 'accept', current: null }));
    const OWED = [
      { key: 'terms_of_service', versionId: 'ldv_t1', versionNumber: 1, requirement: 'accept' },
      { key: 'privacy_policy', versionId: 'ldv_p1', versionNumber: 1, requirement: 'acknowledge' },
    ];

    function mockWithLegal(): void {
      getMock.mockImplementation((url: string) =>
        Promise.resolve(
          url === LEGAL_URL ? { documents: DOCUMENTS, owed: OWED } : { registrationEnabled: true },
        ),
      );
    }

    function fillForm(): void {
      fireEvent.change(screen.getByLabelText('auth.firstName'), { target: { value: 'Ada' } });
      fireEvent.change(screen.getByLabelText('auth.lastName'), { target: { value: 'Lovelace' } });
      fireEvent.change(screen.getByLabelText('auth.email'), { target: { value: 'ada@test.com' } });
      fireEvent.change(screen.getByLabelText('auth.password'), {
        target: { value: 'Str0ng-Passw0rd!' },
      });
    }

    it('shows a separate unchecked box per document with its link', async () => {
      mockWithLegal();
      await renderPage();
      const consent = await screen.findByTestId('legal-consent');
      const boxes = consent.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
      expect(boxes).toHaveLength(2);
      expect([...boxes].every((b) => !b.checked)).toBe(true);
      expect(consent.textContent).toContain('legal.acceptPrefix');
      expect(consent.textContent).toContain('legal.acknowledgePrefix');
    });

    it('registers only with every box checked and sends the owed versions', async () => {
      mockWithLegal();
      registerMock.mockResolvedValue(undefined);
      await renderPage();
      fillForm();
      fireEvent.click(await screen.findByRole('button', { name: 'auth.createAccount' }));
      expect(registerMock).not.toHaveBeenCalled();

      const consent = screen.getByTestId('legal-consent');
      for (const box of consent.querySelectorAll('input[type="checkbox"]')) fireEvent.click(box);
      fireEvent.click(screen.getByRole('button', { name: 'auth.createAccount' }));
      await waitFor(() => {
        expect(registerMock).toHaveBeenCalledWith(
          expect.objectContaining({
            legalAcceptances: [
              { documentKey: 'terms_of_service', versionId: 'ldv_t1' },
              { documentKey: 'privacy_policy', versionId: 'ldv_p1' },
            ],
          }),
        );
      });
    });

    it('reloads the documents unchecked when a version was published while the form was open (LA-L6, LA-L4)', async () => {
      const NEWER = [
        { key: 'terms_of_service', versionId: 'ldv_t2', versionNumber: 2, requirement: 'accept' },
        OWED[1] as (typeof OWED)[number],
      ];
      let owed = OWED;
      getMock.mockImplementation((url: string) =>
        Promise.resolve(
          url === LEGAL_URL ? { documents: DOCUMENTS, owed } : { registrationEnabled: true },
        ),
      );
      registerMock.mockImplementation(() => {
        owed = NEWER;
        return Promise.reject(
          new ApiError(409, {
            error: 'stale',
            code: 'LEGAL_DOCUMENT_VERSION_STALE',
            details: {
              owed: [
                {
                  key: 'terms_of_service',
                  versionId: 'ldv_t2',
                  versionNumber: 2,
                  requirement: 'accept',
                },
              ],
            },
          }),
        );
      });
      await renderPage();
      fillForm();
      const consent = await screen.findByTestId('legal-consent');
      for (const box of consent.querySelectorAll('input[type="checkbox"]')) fireEvent.click(box);
      fireEvent.click(screen.getByRole('button', { name: 'auth.createAccount' }));

      expect(
        await screen.findByText('translated:errors.LEGAL_DOCUMENT_VERSION_STALE'),
      ).toBeTruthy();
      await waitFor(() => {
        const boxes = screen
          .getByTestId('legal-consent')
          .querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
        expect([...boxes].map((b) => b.checked)).toEqual([false, false]);
      });

      // Ticking again sends the newer version.
      registerMock.mockReset();
      registerMock.mockResolvedValue(undefined);
      for (const box of screen
        .getByTestId('legal-consent')
        .querySelectorAll('input[type="checkbox"]')) {
        fireEvent.click(box);
      }
      fireEvent.click(screen.getByRole('button', { name: 'auth.createAccount' }));
      await waitFor(() => {
        expect(registerMock).toHaveBeenCalledWith(
          expect.objectContaining({
            legalAcceptances: [
              { documentKey: 'terms_of_service', versionId: 'ldv_t2' },
              { documentKey: 'privacy_policy', versionId: 'ldv_p1' },
            ],
          }),
        );
      });
    });

    it('shows a newer version unchecked after a refetch, even when its type was ticked (LA-L4)', async () => {
      let owed = OWED;
      getMock.mockImplementation((url: string) =>
        Promise.resolve(
          url === LEGAL_URL ? { documents: DOCUMENTS, owed } : { registrationEnabled: true },
        ),
      );
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={['/register']}>
            <Register />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      const consent = await screen.findByTestId('legal-consent');
      const first = consent.querySelector<HTMLInputElement>('#legal-consent-terms_of_service');
      if (first == null) throw new Error('no terms box');
      fireEvent.click(first);
      expect(first.checked).toBe(true);

      owed = [
        { key: 'terms_of_service', versionId: 'ldv_t2', versionNumber: 2, requirement: 'accept' },
        OWED[1] as (typeof OWED)[number],
      ];
      await queryClient.invalidateQueries({ queryKey: ['portal-legal-current'] });
      await waitFor(() => {
        const box = screen
          .getByTestId('legal-consent')
          .querySelector<HTMLInputElement>('#legal-consent-terms_of_service');
        expect(box?.checked).toBe(false);
      });
    });

    it('shows one box per owed document in the API order, an operator-added one included, and sends each by key', async () => {
      const three = [
        OWED[0] as (typeof OWED)[number],
        { key: 'charging_rules', versionId: 'ldv_r1', versionNumber: 1, requirement: 'accept' },
        OWED[1] as (typeof OWED)[number],
      ];
      getMock.mockImplementation((url: string) =>
        Promise.resolve(
          url === LEGAL_URL ? { documents: DOCUMENTS, owed: three } : { registrationEnabled: true },
        ),
      );
      registerMock.mockResolvedValue(undefined);
      await renderPage();
      fillForm();
      const consent = await screen.findByTestId('legal-consent');
      const boxes = [...consent.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
      expect(boxes.map((b) => b.id)).toEqual([
        'legal-consent-terms_of_service',
        'legal-consent-charging_rules',
        'legal-consent-privacy_policy',
      ]);
      const links = [...consent.querySelectorAll('a')];
      expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
        ['Terms of Service', '/terms-of-service'],
        ['Charging Rules', '/legal/charging_rules'],
        ['Privacy Policy', '/privacy-policy'],
      ]);

      // The operator-added box alone left unticked blocks the registration.
      fireEvent.click(boxes[0] as HTMLInputElement);
      fireEvent.click(boxes[2] as HTMLInputElement);
      fireEvent.click(screen.getByRole('button', { name: 'auth.createAccount' }));
      expect(registerMock).not.toHaveBeenCalled();

      fireEvent.click(boxes[1] as HTMLInputElement);
      fireEvent.click(screen.getByRole('button', { name: 'auth.createAccount' }));
      await waitFor(() => {
        expect(registerMock).toHaveBeenCalledWith(
          expect.objectContaining({
            legalAcceptances: [
              { documentKey: 'terms_of_service', versionId: 'ldv_t1' },
              { documentKey: 'charging_rules', versionId: 'ldv_r1' },
              { documentKey: 'privacy_policy', versionId: 'ldv_p1' },
            ],
          }),
        );
      });
    });
  });

  describe('phone number', () => {
    // Every GET answers the features, and the branding the company country.
    function mockCountry(country: string): void {
      getMock.mockImplementation((path: string) =>
        Promise.resolve(
          path === '/v1/portal/branding'
            ? { country }
            : { registrationEnabled: true, recaptchaEnabled: false, recaptchaSiteKey: '' },
        ),
      );
    }

    it('names an invalid phone number at the field and sends nothing', async () => {
      mockCountry('US');
      await renderPage();
      fill('Abcdefghijk1');
      fireEvent.change(screen.getByLabelText('auth.phoneOptional'), {
        target: { value: '123-123-1231' },
      });
      await submitWhenReady();
      expect(await screen.findByText('validation.phone')).toBeTruthy();
      expect(screen.getByLabelText('auth.phoneOptional').getAttribute('aria-invalid')).toBe('true');
      expect(registerMock).not.toHaveBeenCalled();
    });

    it('gives a national number the company country code and sends it in E.164', async () => {
      mockCountry('DE');
      registerMock.mockResolvedValue(undefined);
      await renderPage();
      fill('Abcdefghijk1');
      const field = screen.getByLabelText<HTMLInputElement>('auth.phoneOptional');
      await waitFor(() => {
        fireEvent.change(field, { target: { value: '030 1234567' } });
        fireEvent.blur(field);
        expect(field.value).toBe('+49 30 1234567');
      });
      await submitWhenReady();
      await waitFor(() => {
        expect(registerMock).toHaveBeenCalledWith(
          expect.objectContaining({ phone: '+49301234567' }),
        );
      });
    });

    it('shows a phone number the server refused at the field, not the generic error', async () => {
      mockCountry('US');
      registerMock.mockRejectedValue(
        new ApiError(400, {
          error: 'Enter a valid phone number',
          code: 'VALIDATION_ERROR',
          details: { phone: 'Enter a valid phone number' },
        }),
      );
      await renderPage();
      fill('Abcdefghijk1');
      await submitWhenReady();
      expect(await screen.findByText('validation.phone')).toBeTruthy();
      expect(screen.queryByText('translated:errors.VALIDATION_ERROR')).toBeNull();
      // An edit of the number clears the refusal.
      fireEvent.change(screen.getByLabelText('auth.phoneOptional'), {
        target: { value: '+1 201 555 0123' },
      });
      expect(screen.queryByText('validation.phone')).toBeNull();
    });
  });

  it('moves to the first field that is missing', async () => {
    // main.tsx installs it for every form.
    focusFirstInvalidOnSubmit(document);
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    await renderPage();
    fill('Long-enough-pass-1');
    fireEvent.change(screen.getByLabelText('auth.lastName'), { target: { value: '' } });
    await submitWhenReady();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('auth.lastName'));
    });
  });

  it('sends again after the API refused a field, whichever field it was', async () => {
    mockFeatures({ recaptchaEnabled: false, recaptchaSiteKey: '' });
    registerMock.mockRejectedValueOnce(
      new ApiError(400, {
        code: 'VALIDATION_ERROR',
        details: { language: 'Invalid option', email: 'Invalid email' },
      }),
    );
    await renderPage();
    fill('Long-enough-pass-1');
    await submitWhenReady();
    await waitFor(() => {
      expect(registerMock).toHaveBeenCalledTimes(1);
    });
    registerMock.mockResolvedValueOnce(undefined);
    await submitWhenReady();
    expect(await screen.findByText('auth.registerCheckEmail')).toBeTruthy();
    expect(registerMock).toHaveBeenCalledTimes(2);
  });
});
