/** Header "Sign in": tenants and landlords use separate accounts, so ask which. */
import { Link } from 'react-router-dom';

export function SignInChooserPage() {
  return (
    <main className="page page--narrow auth-page">
      <div className="stack-6">
        <div className="stack-3">
          <p className="eyebrow">Welcome back</p>
          <h1 className="t-h1">Sign in to HousingLedger</h1>
          <p className="t-body" style={{ color: 'var(--ink-3)' }}>
            Tenant and landlord accounts are separate. Choose the one you signed up with.
          </p>
        </div>
        <div className="stack-3">
          <Link to="/tenant/start?mode=signin" className="btn btn--primary btn--block">
            I'm a tenant <span aria-hidden="true">→</span>
          </Link>
          <Link to="/landlord/start?mode=signin" className="btn btn--secondary btn--block">
            I'm a landlord or housing provider
          </Link>
        </div>
        <p className="inline-alt">
          New here? <Link to="/">See how it works</Link>
        </p>
      </div>
    </main>
  );
}
