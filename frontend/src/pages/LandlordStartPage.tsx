/**
 * Flow A: landlord onboarding — sign up, confirm email, enrol an
 * authenticator app (FR-01: MFA is REQUIRED on the landlord pool), then
 * create the organisation. Also a sign-in path for returning staff.
 */
import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { useNavigate } from 'react-router-dom';
import { signUp, confirmSignUp, signIn, isSignedIn, getActivePersona, submitMfaCode, startTotpSetup, completeTotpSetup, completeNewPassword, type SignInResult } from '../lib/auth';
import { api } from '../lib/api';
import { Field, ErrorSummary } from '../components/Field';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import { IconLock } from '../components/Icons';
import type { CognitoUser } from 'amazon-cognito-identity-js';

type Step = 'signup' | 'confirm-email' | 'new-password' | 'mfa-setup' | 'mfa-code' | 'create-org' | 'signin' | 'done';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ORG_KEY = 'hl_landlord_org_id';

function groupSecret(secret: string): string {
  return secret.match(/.{1,4}/g)?.join(' ') ?? secret;
}

export function LandlordStartPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>(() => {
    const params = new URLSearchParams(window.location.search);
    // D22: a Google sign-in with no organisation yet comes back here to create one.
    if (params.get('step') === 'create-org' && isSignedIn() && getActivePersona() === 'landlord') return 'create-org';
    return params.get('mode') === 'signin' ? 'signin' : 'signup';
  });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmationCode, setConfirmationCode] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [secret, setSecret] = useState<{ secret: string; otpauthUri: string } | undefined>();
  const [qrDataUrl, setQrDataUrl] = useState<string | undefined>();
  const [pendingUser, setPendingUser] = useState<CognitoUser | undefined>();
  const [afterMfa, setAfterMfa] = useState<'create-org' | 'dashboard'>('create-org');
  const [orgName, setOrgName] = useState('');
  const [repairsEmail, setRepairsEmail] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [rshRegNo, setRshRegNo] = useState('');
  const [createdOrgId, setCreatedOrgId] = useState<string | undefined>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  // Rendered locally: the otpauth URI contains the TOTP secret, so it must
  // never be sent to a third-party QR image service.
  useEffect(() => {
    if (!secret) {
      setQrDataUrl(undefined);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(secret.otpauthUri, { margin: 1, width: 352, errorCorrectionLevel: 'M' })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => undefined); // the typed key and the link still work
    return () => {
      cancelled = true;
    };
  }, [secret]);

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

  function goToDashboard(orgId: string | undefined): void {
    navigate(orgId ? `/landlord/dashboard?orgId=${orgId}` : '/landlord/dashboard');
  }

  async function handleSignInResult(next: 'create-org' | 'dashboard'): Promise<void> {
    setAfterMfa(next);
    await continueSignIn(await signIn('landlord', email.trim(), password), next);
  }

  async function continueSignIn(result: SignInResult, next: 'create-org' | 'dashboard'): Promise<void> {
    if (result.newPasswordRequired) {
      // HL-007: an invited colleague's first sign-in with the temporary password.
      setPendingUser(result.cognitoUser);
      setPassword('');
      go('new-password');
      return;
    }
    if (!result.mfaRequired) {
      if (next === 'create-org') go('create-org');
      else goToDashboard(localStorage.getItem(ORG_KEY) ?? undefined);
      return;
    }
    setPendingUser(result.cognitoUser);
    if (result.mfaMode === 'setup' && result.cognitoUser) {
      setSecret(await startTotpSetup(result.cognitoUser, email.trim()));
      go('mfa-setup');
    } else {
      go('mfa-code');
    }
  }

  function submitSignUp(e: FormEvent): void {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!EMAIL_RE.test(email.trim())) next['email'] = 'Enter your work email, like name@housing.org.uk';
    if (password.length < 12) next['password'] = 'Use at least 12 characters, with a capital letter and a number';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    void run(async () => {
      await signUp('landlord', email.trim(), password);
      go('confirm-email');
    }, 'We could not create your account.');
  }

  function submitConfirm(e: FormEvent): void {
    e.preventDefault();
    if (!confirmationCode.trim()) {
      setErrors({ confirm: 'Enter the code from the email we sent you' });
      return;
    }
    void run(async () => {
      await confirmSignUp('landlord', email.trim(), confirmationCode.trim());
      await handleSignInResult('create-org');
    }, 'We could not confirm your account.');
  }

  function submitMfa(e: FormEvent): void {
    e.preventDefault();
    if (!/^\d{6}$/.test(mfaCode.trim())) {
      setErrors({ mfa: 'Enter the 6-digit code shown in your authenticator app' });
      return;
    }
    if (!pendingUser) return;
    void run(async () => {
      try {
        if (step === 'mfa-setup') await completeTotpSetup(pendingUser, mfaCode.trim());
        else await submitMfaCode(pendingUser, mfaCode.trim());
      } catch (err) {
        const name = (err as { code?: string; name?: string }).code ?? (err as { name?: string }).name;
        if (name === 'EnableSoftwareTokenMFAException' || name === 'CodeMismatchException') {
          setMfaCode('');
          throw new Error(
            step === 'mfa-setup'
              ? "That code didn't match. Wait for a new code in your app and try once more. If it still fails, delete HousingLedger from your app, scan the QR code again, then enter the newest code."
              : "That code didn't match. Wait for a new code in your app and enter it straight away.",
          );
        }
        if (name === 'NotAuthorizedException') {
          throw new Error('This setup screen has expired. Refresh the page and sign in again to get a new key.');
        }
        throw err;
      }
      if (afterMfa === 'create-org') go('create-org');
      else goToDashboard(localStorage.getItem(ORG_KEY) ?? undefined);
    }, 'That code did not work. Codes change every 30 seconds, so try the newest one.');
  }

  function submitNewPassword(e: FormEvent): void {
    e.preventDefault();
    if (password.length < 12 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password)) {
      setErrors({ password: 'Use at least 12 characters, with a capital letter, a small letter and a number' });
      return;
    }
    setErrors({});
    if (!pendingUser) return;
    void run(async () => {
      await continueSignIn(await completeNewPassword(pendingUser, password), 'dashboard');
    }, 'We could not set your new password.');
  }

  function submitSignIn(e: FormEvent): void {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!EMAIL_RE.test(email.trim())) next['email'] = 'Enter your work email';
    if (!password) next['password'] = 'Enter your password';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    void run(() => handleSignInResult('dashboard'), 'Your email or password is not right.');
  }

  function submitOrg(e: FormEvent): void {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!orgName.trim()) next['org'] = 'Enter the name of your organisation';
    if (!EMAIL_RE.test(repairsEmail.trim())) next['repairs'] = 'Enter an email address, like repairs@housing.org.uk';
    if (!emergencyPhone.trim()) next['phone'] = 'Enter the number tenants should call in an emergency';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    void run(async () => {
      const result = await api.post<{ orgId: string }>('/orgs', {
        name: orgName.trim(),
        repairsEmail: repairsEmail.trim(),
        emergencyPhone: emergencyPhone.trim(),
        ...(rshRegNo.trim() ? { rshRegNo: rshRegNo.trim() } : {}),
      });
      localStorage.setItem(ORG_KEY, result.orgId);
      setCreatedOrgId(result.orgId);
      go('done');
    }, 'We could not create your organisation.');
  }

  const emailField = (
    <Field label="Work email" error={errors['email']}>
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
  );

  if (step === 'new-password') {
    return (
      <main className="page page--narrow auth-page">
        <form className="stack-6" onSubmit={submitNewPassword} noValidate>
          <div className="stack-3">
            <p className="eyebrow">You've been invited</p>
            <h1 className="t-h1">Choose your own password</h1>
            <p className="t-body" style={{ color: 'var(--ink-2)' }}>
              You signed in with the temporary password from your invite email. Choose a new one. Next you'll add HousingLedger to an
              authenticator app.
            </p>
          </div>
          {formError && <ErrorSummary title="There is a problem">{formError}</ErrorSummary>}
          <Field label="New password" hint="At least 12 characters, with a capital letter and a number." error={errors['password']}>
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
          <div className="btn-row">
            <button type="submit" className="btn btn--primary" aria-busy={busy}>
              {busy ? 'Please wait…' : 'Set password'}
            </button>
          </div>
        </form>
      </main>
    );
  }

  if (step === 'signup' || step === 'signin') {
    const isSignIn = step === 'signin';
    return (
      <main className="page page--narrow auth-page">
        <form className="stack-6" onSubmit={isSignIn ? submitSignIn : submitSignUp} noValidate>
          <div className="stack-3">
            <p className="eyebrow">For landlords and housing providers</p>
            <h1 className="t-h1">{isSignIn ? 'Sign in' : 'Set up your account'}</h1>
            {!isSignIn && (
              <p className="t-body" style={{ color: 'var(--ink-2)' }}>
                You'll see every open repair and how long you have left on each, and keep a record of what your team has done.
              </p>
            )}
          </div>
          {!isSignIn && (
            <div className="notice">
              <span className="notice__icon">
                <IconLock />
              </span>
              <span>
                You'll need an authenticator app, like Google Authenticator or Microsoft Authenticator. It's required for every landlord
                account to keep tenant data safe.
              </span>
            </div>
          )}
          {formError && <ErrorSummary title="There is a problem">{formError}</ErrorSummary>}
          <GoogleSignInButton intent={{ persona: 'landlord' }} label={isSignIn ? 'Sign in with Google' : 'Continue with Google'} />
          <div>
            {emailField}
            <Field
              label={isSignIn ? 'Password' : 'Create a password'}
              hint={isSignIn ? undefined : 'At least 12 characters, with a capital letter and a number.'}
              error={errors['password']}
            >
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  type="password"
                  className="input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  autoComplete={isSignIn ? 'current-password' : 'new-password'}
                />
              )}
            </Field>
          </div>
          <div className="btn-row">
            <button type="submit" className="btn btn--primary" aria-busy={busy}>
              {busy ? 'Please wait…' : isSignIn ? 'Sign in' : 'Create account'}
            </button>
          </div>
          <p className="inline-alt">
            {isSignIn ? "Don't have an account? " : 'Already have an account? '}
            <button type="button" className="btn--link" style={{ minHeight: 0, fontSize: 16 }} onClick={() => go(isSignIn ? 'signup' : 'signin')}>
              {isSignIn ? 'Set one up' : 'Sign in'}
            </button>
          </p>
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
              We sent a 6-digit code to <strong>{email}</strong>.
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
                maxLength={6}
                value={confirmationCode}
                onChange={(e) => setConfirmationCode(e.target.value)}
                aria-describedby={describedBy}
                aria-invalid={invalid}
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

  if (step === 'mfa-setup' || step === 'mfa-code') {
    const setup = step === 'mfa-setup';
    return (
      <main className="page page--narrow auth-page">
        <form className="stack-6" onSubmit={submitMfa} noValidate>
          <div className="stack-3">
            <h1 className="t-h1">{setup ? 'Add HousingLedger to your authenticator app' : 'Enter your security code'}</h1>
            <p className="t-body" style={{ color: 'var(--ink-2)' }}>
              {setup
                ? "Open your authenticator app, choose to add an account, then enter this key. On a phone, you can tap the link instead."
                : 'Open your authenticator app and enter the 6-digit code for HousingLedger.'}
            </p>
          </div>
          {setup && secret && (
            <div className="secret">
              {qrDataUrl && (
                <img
                  src={qrDataUrl}
                  width={176}
                  height={176}
                  alt="QR code to add HousingLedger to your authenticator app"
                  style={{ display: 'block', marginBottom: 'var(--space-3)', borderRadius: 'var(--radius-s)' }}
                />
              )}
              <span className="t-caption">{qrDataUrl ? 'Scan with your app, or type this key' : 'Setup key'}</span>
              <span className="secret__value">{groupSecret(secret.secret)}</span>
              <span className="t-hint">
                Choose a time-based key if your app asks. Spaces don't matter. The key only uses letters and the numbers 2 to 7, so a 0 is
                the letter O and a 1 is the letter I.
              </span>
              <a href={secret.otpauthUri} style={{ fontSize: 16 }}>
                Open in authenticator app
              </a>
            </div>
          )}
          {formError && <ErrorSummary title="There is a problem">{formError}</ErrorSummary>}
          <Field label="6-digit code" hint={setup ? 'Your app shows a new code every 30 seconds.' : undefined} error={errors['mfa']}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                className="input input--code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
                aria-describedby={describedBy}
                aria-invalid={invalid}
              />
            )}
          </Field>
          <div className="btn-row">
            <button type="submit" className="btn btn--primary" aria-busy={busy}>
              {busy ? 'Checking…' : setup ? 'Finish setup' : 'Continue'}
            </button>
          </div>
        </form>
      </main>
    );
  }

  if (step === 'done') {
    return (
      <main className="page page--narrow auth-page">
        <div className="stack-6">
          <div className="stack-3">
            <h1 className="t-h1">{orgName} is set up</h1>
            <p className="t-body" style={{ color: 'var(--ink-2)' }}>
              Next, add your properties and send tenants their invite codes. New reports will appear on your dashboard.
            </p>
          </div>
          {createdOrgId && (
            <div className="secret">
              <span className="t-caption">Organisation ID</span>
              <span className="secret__value" style={{ fontSize: 15 }}>
                {createdOrgId}
              </span>
              <span className="t-hint">Bookmark your dashboard after you continue so you can come straight back.</span>
            </div>
          )}
          <div className="btn-row">
            <button type="button" className="btn btn--primary" onClick={() => goToDashboard(createdOrgId)}>
              Go to your dashboard
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="page page--narrow auth-page">
      <form className="stack-6" onSubmit={submitOrg} noValidate>
        <div className="stack-3">
          <h1 className="t-h1">Tell us about your organisation</h1>
          <p className="t-body" style={{ color: 'var(--ink-2)' }}>
            Tenants will see these details on their reports and emergency screens.
          </p>
        </div>
        {formError && <ErrorSummary title="There is a problem">{formError}</ErrorSummary>}
        <div>
          <Field label="Organisation name" error={errors['org']}>
            {({ id, describedBy, invalid }) => (
              <input id={id} className="input" value={orgName} onChange={(e) => setOrgName(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid} />
            )}
          </Field>
          <Field label="Repairs contact email" hint="Where new reports, and reminders before a time limit runs out, are sent." error={errors['repairs']}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="email"
                className="input"
                value={repairsEmail}
                onChange={(e) => setRepairsEmail(e.target.value)}
                aria-describedby={describedBy}
                aria-invalid={invalid}
              />
            )}
          </Field>
          <Field label="Emergency phone number" hint="Shown to tenants who report gas, electrical or other emergencies." error={errors['phone']}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="tel"
                className="input input--short"
                value={emergencyPhone}
                onChange={(e) => setEmergencyPhone(e.target.value)}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                autoComplete="tel"
              />
            )}
          </Field>
          <Field label="Regulator of Social Housing registration number" hint="For example, L1234 or 4567." optional>
            {({ id, describedBy }) => (
              <input id={id} className="input input--short" value={rshRegNo} onChange={(e) => setRshRegNo(e.target.value)} aria-describedby={describedBy} />
            )}
          </Field>
        </div>
        <div className="btn-row">
          <button type="submit" className="btn btn--primary" aria-busy={busy}>
            {busy ? 'Creating…' : 'Create organisation'}
          </button>
        </div>
      </form>
    </main>
  );
}
