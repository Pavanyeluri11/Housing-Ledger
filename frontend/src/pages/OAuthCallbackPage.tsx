/**
 * /auth/callback: where Cognito sends the browser back after Google
 * (DECISIONS.md D22). Finishes sign-in, then continues exactly where the
 * email + password path would.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { completeGoogleSignIn } from '../lib/oauth';
import { api } from '../lib/api';
import { resolveTenantCaseContext, setTenantOrgContext, setTenantUnlinkedContext } from '../lib/tenant-context';
import { ErrorSummary } from '../components/Field';

export function OAuthCallbackPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<{ message: string; retryPath: string } | undefined>();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // React strict mode runs effects twice; the code can only be used once
    started.current = true;
    void (async () => {
      const result = await completeGoogleSignIn(window.location.search);
      if ('retrying' in result) return;
      if (!result.ok) {
        const retryPath = result.persona === 'landlord' ? '/landlord/start?mode=signin' : '/tenant/start?mode=signin';
        setError({ message: result.message, retryPath });
        return;
      }
      const { persona, inviteCode, unlinkedRepairsEmail } = result.intent;
      try {
        if (persona === 'landlord') {
          const { orgs } = await api.get<{ orgs: Array<{ orgId: string }> }>('/me/orgs');
          const first = orgs[0]?.orgId;
          if (first) {
            localStorage.setItem('hl_landlord_org_id', first);
            navigate(`/landlord/dashboard?orgId=${first}`, { replace: true });
          } else {
            navigate('/landlord/start?step=create-org', { replace: true });
          }
          return;
        }
        if (inviteCode) {
          const r = await api.post<{ orgId: string; addressLines: string[]; postcode: string }>('/invites/redeem', { code: inviteCode });
          setTenantOrgContext(r.orgId);
          navigate('/tenant/start', { replace: true, state: { property: { addressLines: r.addressLines, postcode: r.postcode } } });
          return;
        }
        if (unlinkedRepairsEmail) {
          setTenantUnlinkedContext(unlinkedRepairsEmail);
          navigate('/tenant/report', { replace: true });
          return;
        }
        const ctx = await resolveTenantCaseContext().catch(() => ({}) as { orgId?: string; unlinkedRepairsEmail?: string });
        navigate(ctx.orgId || ctx.unlinkedRepairsEmail ? '/tenant/report' : '/cases', { replace: true });
      } catch (err) {
        setError({
          message: err instanceof Error ? err.message : 'You are signed in, but something went wrong. Please try again.',
          retryPath: persona === 'landlord' ? '/landlord/dashboard' : '/cases',
        });
      }
    })();
  }, [navigate]);

  if (error) {
    return (
      <main className="page page--narrow auth-page">
        <div className="stack-6">
          <ErrorSummary title="There is a problem">{error.message}</ErrorSummary>
          <Link to={error.retryPath} className="btn btn--primary">
            Try again
          </Link>
        </div>
      </main>
    );
  }
  return (
    <main className="page page--narrow">
      <p className="loading">Signing you in…</p>
    </main>
  );
}
