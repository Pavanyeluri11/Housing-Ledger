/**
 * Flow B: tenant onboarding (linked) — enter invite code, sign up, confirm
 * the property address. Also supports Flow F's "unlinked mode" (PRD
 * section 2: "if the tenant's landlord is not on HousingLedger"), and a
 * plain sign-in for tenants who already have an account.
 */
import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { signUp, confirmSignUp, signIn } from '../lib/auth';
import { setTenantOrgContext, setTenantUnlinkedContext, getTenantCaseContext } from '../lib/tenant-context';
import { api } from '../lib/api';
import { Field, ErrorSummary } from '../components/Field';
import { GoogleSignInButton } from '../components/GoogleSignInButton';

type Step = 'code' | 'signup' | 'unlinked-signup' | 'confirm-email' | 'confirm-property' | 'signin';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function TenantStartPage() {
  const navigate = useNavigate();
  // D22: back from Google with an invite redeemed (OAuthCallbackPage) -> confirm the address.
  const returnedProperty = (useLocation().state as { property?: { addressLines: string[]; postcode: string } } | null)?.property;
  const [step, setStep] = useState<Step>(() =>
    returnedProperty ? 'confirm-property' : new URLSearchParams(window.location.search).get('mode') === 'signin' ? 'signin' : 'code',
  );
  const [inviteCode, setInviteCode] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmationCode, setConfirmationCode] = useState('');
  const [unlinkedEmail, setUnlinkedEmail] = useState('');
  const [property, setProperty] = useState<{ addressLines: string[]; postcode: string } | undefined>(returnedProperty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  function go(next: Step): void {
    setErrors({});
    setFormError(undefined);
    setStep(next);
  }

  async function run(action: () => Promise<void>, fallback: string): Promise<void> {
    setBusy(true);
    setFormError(undefined);
    try {
      await action();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  function submitCode(e: FormEvent): void {
    e.preventDefault();
    const code = inviteCode.trim();
    if (!/^[A-Z0-9]{10}$/.test(code)) {
      setErrors({ code: "Enter the 10 letters and numbers from your landlord's letter or email" });
      return;
    }
    go('signup');
  }

  function submitSignUp(e: FormEvent): void {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (step === 'unlinked-signup' && !EMAIL_RE.test(unlinkedEmail.trim())) {
      next['landlord'] = "Enter your landlord's repairs email, like repairs@example.co.uk";
    }
    if (!EMAIL_RE.test(email.trim())) next['email'] = 'Enter your email address, like name@example.com';
    if (password.length < 12) next['password'] = 'Use at least 12 characters, with a capital letter and a number';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    void run(async () => {
      await signUp('tenant', email.trim(), password);
      go('confirm-email');
    }, 'We could not create your account. Please try again.');
  }

  function submitConfirm(e: FormEvent): void {
    e.preventDefault();
    if (!confirmationCode.trim()) {
      setErrors({ confirm: 'Enter the code from the email we sent you' });
      return;
    }
    void run(async () => {
      await confirmSignUp('tenant', email.trim(), confirmationCode.trim());
      await signIn('tenant', email.trim(), password);
      if (inviteCode.trim()) {
        // AC-14 surfaces here as a plain-English error if the code is bad.
        const result = await api.post<{ orgId: string; propertyId: string; addressLines: string[]; postcode: string }>(
          '/invites/redeem',
          { code: inviteCode.trim() },
        );
        setTenantOrgContext(result.orgId);
        setProperty({ addressLines: result.addressLines, postcode: result.postcode });
        go('confirm-property');
      } else {
        if (unlinkedEmail.trim()) setTenantUnlinkedContext(unlinkedEmail.trim());
        navigate('/tenant/report');
      }
    }, 'We could not confirm your account.');
  }

  function submitSignIn(e: FormEvent): void {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!EMAIL_RE.test(email.trim())) next['email'] = 'Enter your email address, like name@example.com';
    if (!password) next['password'] = 'Enter your password';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    void run(async () => {
      await signIn('tenant', email.trim(), password);
      const ctx = getTenantCaseContext();
      navigate(ctx.orgId || ctx.unlinkedRepairsEmail ? '/tenant/report' : '/cases');
    }, 'Your email or password is not right.');
  }

  const signInLink = (
    <p className="inline-alt">
      Already have an account?{' '}
      <button type="button" className="btn--link" style={{ minHeight: 0, fontSize: 16 }} onClick={() => go('signin')}>
        Sign in
      </button>
    </p>
  );

  if (step === 'code') {
    return (
      <main className="page page--narrow auth-page">
        <form className="stack-6" onSubmit={submitCode} noValidate>
          <div className="stack-3">
            <h1 className="t-h1">Enter your invite code</h1>
            <p className="t-body" style={{ color: 'var(--ink-2)' }}>
              This links your account to your home, so your report goes to the right landlord.
            </p>
          </div>
          <Field
            label="Invite code"
            hint="Your landlord sent this by letter or email. It's 10 letters and numbers."
            error={errors['code']}
          >
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                className="input input--code"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value.toUpperCase().replace(/\s/g, ''))}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                autoComplete="off"
                spellCheck={false}
                maxLength={10}
              />
            )}
          </Field>
          <div className="btn-row">
            <button type="submit" className="btn btn--primary">
              Continue
            </button>
          </div>
          <hr className="divider" />
          <div className="stack-3">
            <h2 className="t-h3">No code?</h2>
            <p className="t-hint">If your landlord isn't on HousingLedger, you can still report a problem. We'll email it to them.</p>
            <div>
              <button type="button" className="btn btn--secondary" onClick={() => go('unlinked-signup')}>
                Report without a code
              </button>
            </div>
          </div>
          {signInLink}
        </form>
      </main>
    );
  }

  if (step === 'signup' || step === 'unlinked-signup') {
    return (
      <main className="page page--narrow auth-page">
        <form className="stack-6" onSubmit={submitSignUp} noValidate>
          <button type="button" className="back-link" onClick={() => go('code')}>
            Back
          </button>
          <div className="stack-3">
            <h1 className="t-h1">Create your account</h1>
            <p className="t-body" style={{ color: 'var(--ink-2)' }}>
              You'll use this to follow your report and see what your landlord does.
            </p>
          </div>
          {formError && <ErrorSummary title="There is a problem">{formError}</ErrorSummary>}
          {step === 'signup' && (
            <GoogleSignInButton intent={{ persona: 'tenant', inviteCode: inviteCode.trim() }} />
          )}
          <div>
            {step === 'unlinked-signup' && (
              <Field
                label="Your landlord or agent's repairs email"
                hint="We'll send your report here. Check your tenancy agreement or a recent letter."
                error={errors['landlord']}
              >
                {({ id, describedBy, invalid }) => (
                  <input
                    id={id}
                    type="email"
                    className="input"
                    value={unlinkedEmail}
                    onChange={(e) => setUnlinkedEmail(e.target.value)}
                    aria-describedby={describedBy}
                    aria-invalid={invalid}
                    autoComplete="off"
                  />
                )}
              </Field>
            )}
            {step === 'unlinked-signup' && (
              <GoogleSignInButton
                intent={{ persona: 'tenant', unlinkedRepairsEmail: unlinkedEmail.trim() }}
                onBeforeStart={() => {
                  if (EMAIL_RE.test(unlinkedEmail.trim())) return true;
                  setErrors({ landlord: "Enter your landlord's repairs email, like repairs@example.co.uk" });
                  return false;
                }}
              />
            )}
            <Field label="Your email" error={errors['email']}>
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  type="email"
                  className="input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  autoComplete="email"
                />
              )}
            </Field>
            <Field label="Create a password" hint="At least 12 characters, with a capital letter and a number." error={errors['password']}>
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  type="password"
                  className="input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  autoComplete="new-password"
                />
              )}
            </Field>
          </div>
          <div className="btn-row">
            <button type="submit" className="btn btn--primary" aria-busy={busy}>
              {busy ? 'Creating account…' : 'Create account'}
            </button>
          </div>
          {signInLink}
        </form>
      </main>
    );
  }

  if (step === 'confirm-email') {
    return (
      <main className="page page--narrow auth-page">
        <form className="stack-6" onSubmit={submitConfirm} noValidate>
          <div className="stack-3">
            <h1 className="t-h1">Check your email</h1>
            <p className="t-body">
              We sent a 6-digit code to <strong>{email}</strong>. It can take a minute to arrive.
            </p>
          </div>
          {formError && <ErrorSummary title="There is a problem">{formError}</ErrorSummary>}
          <Field label="Confirmation code" error={errors['confirm']}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                className="input input--code"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={confirmationCode}
                onChange={(e) => setConfirmationCode(e.target.value)}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                maxLength={6}
              />
            )}
          </Field>
          <div className="btn-row">
            <button type="submit" className="btn btn--primary" aria-busy={busy}>
              {busy ? 'Confirming…' : 'Confirm'}
            </button>
          </div>
        </form>
      </main>
    );
  }

  if (step === 'signin') {
    return (
      <main className="page page--narrow auth-page">
        <form className="stack-6" onSubmit={submitSignIn} noValidate>
          <button type="button" className="back-link" onClick={() => go('code')}>
            Back
          </button>
          <h1 className="t-h1">Sign in</h1>
          {formError && <ErrorSummary title="There is a problem">{formError}</ErrorSummary>}
          <GoogleSignInButton intent={{ persona: 'tenant' }} />
          <div>
            <Field label="Email" error={errors['email']}>
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  type="email"
                  className="input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  autoComplete="email"
                />
              )}
            </Field>
            <Field label="Password" error={errors['password']}>
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  type="password"
                  className="input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  autoComplete="current-password"
                />
              )}
            </Field>
          </div>
          <div className="btn-row">
            <button type="submit" className="btn btn--primary" aria-busy={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>
      </main>
    );
  }

  // confirm-property: PRD Flow B step 3.
  return (
    <main className="page page--narrow auth-page">
      <div className="stack-6">
        <div className="stack-3">
          <h1 className="t-h1">Is this your home?</h1>
          <p className="t-body" style={{ color: 'var(--ink-2)' }}>
            Your reports will go to the landlord for this address.
          </p>
        </div>
        {property && (
          <address className="address">
            {property.addressLines.map((line) => (
              <span key={line} style={{ display: 'block' }}>
                {line}
              </span>
            ))}
            <strong style={{ display: 'block' }}>{property.postcode}</strong>
          </address>
        )}
        <div className="btn-row">
          <button type="button" className="btn btn--primary" onClick={() => navigate('/tenant/report')}>
            Yes, that's my home
          </button>
        </div>
        <p className="t-hint">If this isn't right, contact your landlord for a new invite code.</p>
      </div>
    </main>
  );
}
