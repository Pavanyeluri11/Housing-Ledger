/**
 * Tenant case-context: which organisation (linked mode) or which
 * landlord/agent repairs email (unlinked mode) a signed-in tenant's
 * reports should be filed against — PRD section 2's two registration
 * flows and section 4's Flow C.
 *
 * Persisted the same way lib/auth.ts persists the active persona
 * (sessionStorage, so a page refresh mid-flow doesn't lose it), and
 * read by ReportWizardPage instead of taking these as component props —
 * App.tsx renders <ReportWizardPage /> with no props at all, so a prop
 * data flow here would silently carry nothing from onboarding to the
 * report wizard, which was the exact bug this module fixes (found via a
 * live UAT run: submitting a report after unlinked sign-up failed
 * "orgId or unlinkedRepairsEmail is required" because neither value had
 * anywhere to travel from TenantStartPage to ReportWizardPage).
 *
 * Returning tenants: a tenant who completed onboarding in an EARLIER
 * browser session (sessionStorage is gone once the tab closes) is
 * resolved via resolveTenantCaseContext() below, which asks the API for
 * their tenant membership or last unlinked repairs email.
 */

import { api } from './api';

const ORG_ID_KEY = 'hl_tenant_org_id';
const UNLINKED_EMAIL_KEY = 'hl_tenant_unlinked_email';

export function setTenantOrgContext(orgId: string): void {
  sessionStorage.setItem(ORG_ID_KEY, orgId);
  sessionStorage.removeItem(UNLINKED_EMAIL_KEY); // a tenant is in exactly one mode at a time
}

export function setTenantUnlinkedContext(repairsEmail: string): void {
  sessionStorage.setItem(UNLINKED_EMAIL_KEY, repairsEmail);
  sessionStorage.removeItem(ORG_ID_KEY);
}

export function getTenantCaseContext(): { orgId?: string; unlinkedRepairsEmail?: string } {
  const orgId = sessionStorage.getItem(ORG_ID_KEY) ?? undefined;
  const unlinkedRepairsEmail = sessionStorage.getItem(UNLINKED_EMAIL_KEY) ?? undefined;
  return { orgId, unlinkedRepairsEmail };
}

export function clearTenantCaseContext(): void {
  sessionStorage.removeItem(ORG_ID_KEY);
  sessionStorage.removeItem(UNLINKED_EMAIL_KEY);
}

/**
 * Returns the saved context, or — for a returning tenant in a fresh
 * browser session — asks the API (GET /me/report-destination) and saves
 * the answer. Resolves to an empty object when nothing is known.
 */
export async function resolveTenantCaseContext(): Promise<{ orgId?: string; unlinkedRepairsEmail?: string }> {
  const saved = getTenantCaseContext();
  if (saved.orgId || saved.unlinkedRepairsEmail) return saved;
  const result = await api.get<
    { mode: 'linked'; orgId: string } | { mode: 'unlinked'; unlinkedRepairsEmail: string } | { mode: 'none' }
  >('/me/report-destination');
  if (result.mode === 'linked') setTenantOrgContext(result.orgId);
  else if (result.mode === 'unlinked') setTenantUnlinkedContext(result.unlinkedRepairsEmail);
  return getTenantCaseContext();
}
