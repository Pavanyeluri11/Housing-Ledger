/**
 * Root app component: routing, a persistent site header, and a thin auth
 * gate for routes that require a signed-in session of the matching persona.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Link, useNavigate, useLocation } from 'react-router-dom';
import { LandingPage } from './pages/LandingPage';
import { SignInChooserPage } from './pages/SignInChooserPage';
import { TenantStartPage } from './pages/TenantStartPage';
import { LandlordStartPage } from './pages/LandlordStartPage';
import { ReportWizardPage } from './pages/ReportWizardPage';
import { CaseListPage } from './pages/CaseListPage';
import { PropertiesPage } from './pages/PropertiesPage';
import { StaffLogReportPage } from './pages/StaffLogReportPage';
import { CaseDetailPage } from './pages/CaseDetailPage';
import { StaffPage } from './pages/StaffPage';
import { OAuthCallbackPage } from './pages/OAuthCallbackPage';
import { api } from './lib/api';
import { isSignedIn, getActivePersona, signOut, type Persona } from './lib/auth';
import { clearTenantCaseContext } from './lib/tenant-context';

function RequirePersona({ persona, children }: { persona: Persona; children: ReactNode }) {
  const navigate = useNavigate();
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!isSignedIn() || getActivePersona() !== persona) {
      navigate(persona === 'tenant' ? '/tenant/start' : '/landlord/start');
    } else {
      setChecked(true);
    }
  }, [navigate, persona]);

  if (!checked) {
    return (
      <main className="page page--narrow">
        <p className="loading">Loading…</p>
      </main>
    );
  }
  return <>{children}</>;
}

function SiteHeader() {
  const navigate = useNavigate();
  const location = useLocation(); // re-render on navigation so the signed-in state stays current
  const persona = getActivePersona();
  const signedIn = Boolean(persona) && isSignedIn();
  const home = persona === 'landlord' ? '/landlord/dashboard' : persona === 'tenant' ? '/cases' : '/';
  const onLanding = location.pathname === '/';

  return (
    <header className={`site-header${signedIn && persona === 'landlord' ? ' site-header--wide' : ''}`}>
      <div className="site-header__inner">
        <Link to={signedIn ? home : '/'} className="brand" aria-label="HousingLedger home">
          <span className="brand__mark" aria-hidden="true" />
          <span>
            Housing<em>Ledger</em>
          </span>
        </Link>
        {signedIn ? (
          <div className="site-header__meta">
            <span className="role-tag">{persona === 'landlord' ? 'Landlord staff' : 'Tenant'}</span>
            {persona === 'tenant' && (
              <Link to="/tenant/report" className="btn btn--secondary" style={{ minHeight: 44, padding: '8px 18px', fontSize: 15 }}>
                Report a problem
              </Link>
            )}
            <button
              type="button"
              className="btn btn--link"
              style={{ minHeight: 44, fontSize: 15 }}
              onClick={() => {
                signOut();
                clearTenantCaseContext();
                navigate('/');
              }}
            >
              Sign out
            </button>
          </div>
        ) : (
          <nav className="site-nav" aria-label="Main">
            <a href={onLanding ? '#how' : '/#how'}>How it works</a>
            <a href={onLanding ? '#landlords' : '/#landlords'}>For landlords</a>
            <Link to="/sign-in">Sign in</Link>
          </nav>
        )}
      </div>
    </header>
  );
}

// NOTE: a real deployment resolves the signed-in landlord's org id from
// their membership list; the dashboard route takes it as a URL param for
// the MVP rather than adding a separate "my orgs" endpoint, since the
// pilot scale (PRD section 11: 5 organisations) makes a direct
// link/bookmark per org-admin workable without that extra API surface.
export function App() {
  return (
    <BrowserRouter>
      <SiteHeader />
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/sign-in" element={<SignInChooserPage />} />
        <Route path="/tenant/start" element={<TenantStartPage />} />
        <Route path="/landlord/start" element={<LandlordStartPage />} />
        <Route path="/auth/callback" element={<OAuthCallbackPage />} />
        <Route
          path="/tenant/report"
          element={
            <RequirePersona persona="tenant">
              <ReportWizardPage />
            </RequirePersona>
          }
        />
        <Route
          path="/landlord/dashboard"
          element={
            <RequirePersona persona="landlord">
              <DashboardRoute />
            </RequirePersona>
          }
        />
        <Route
          path="/landlord/properties"
          element={
            <RequirePersona persona="landlord">
              <DashboardRoute page="properties" />
            </RequirePersona>
          }
        />
        <Route
          path="/landlord/log-report"
          element={
            <RequirePersona persona="landlord">
              <DashboardRoute page="log-report" />
            </RequirePersona>
          }
        />
        <Route
          path="/landlord/staff"
          element={
            <RequirePersona persona="landlord">
              <DashboardRoute page="staff" />
            </RequirePersona>
          }
        />
        <Route
          path="/cases"
          element={
            <RequirePersona persona="tenant">
              <CaseListPage />
            </RequirePersona>
          }
        />
        <Route path="/cases/:caseId" element={<CaseDetailPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

function DashboardRoute({ page = 'cases' }: { page?: 'cases' | 'properties' | 'log-report' | 'staff' }) {
  // URL param wins; otherwise fall back to the org this browser created or
  // last used (set by LandlordStartPage), so a returning admin lands on a
  // populated queue rather than an empty one.
  const fromUrl = new URLSearchParams(window.location.search).get('orgId');
  const saved = fromUrl ?? localStorage.getItem('hl_landlord_org_id') ?? undefined;
  if (fromUrl) localStorage.setItem('hl_landlord_org_id', fromUrl);
  // HL-007: an invited member has no saved org on this browser; look up their memberships.
  const [lookedUp, setLookedUp] = useState<string | undefined>();
  const [lookupDone, setLookupDone] = useState(Boolean(saved));
  useEffect(() => {
    if (saved) return;
    api
      .get<{ orgs: Array<{ orgId: string }> }>('/me/orgs')
      .then((r) => {
        const first = r.orgs[0]?.orgId;
        if (first) {
          localStorage.setItem('hl_landlord_org_id', first);
          setLookedUp(first);
        }
      })
      .catch(() => undefined)
      .finally(() => setLookupDone(true));
  }, [saved]);
  const orgId = saved ?? lookedUp;
  if (!orgId && !lookupDone) {
    return (
      <main className="page page--narrow">
        <p className="loading">Loading…</p>
      </main>
    );
  }
  if (!orgId) {
    return (
      <main className="page page--narrow">
        <div className="empty-state">
          <p className="empty-state__title">No organisation selected</p>
          <p className="empty-state__text">Open your dashboard link, or set up an organisation to start receiving reports.</p>
          <div style={{ marginTop: 'var(--space-5)' }}>
            <Link to="/landlord/start" className="btn btn--primary">
              Set up an organisation
            </Link>
          </div>
        </div>
      </main>
    );
  }
  if (page === 'log-report') return <StaffLogReportPage orgId={orgId} />;
  if (page === 'staff') return <StaffPage orgId={orgId} />;
  return page === 'properties' ? <PropertiesPage orgId={orgId} /> : <CaseListPage orgId={orgId} />;
}
