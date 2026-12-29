/**
 * Status badge — visual system section 06. Ten states, five families.
 * Each family has a colour AND a marker shape, so status never relies on
 * colour alone (WCAG 1.4.1). Staff see the state name; tenants see a
 * plain-language phrase about what is happening.
 */
import type { CaseState } from '../lib/types';

type Family = 'draft' | 'new' | 'active' | 'safe' | 'done' | 'ended' | 'attention' | 'off';
type Marker = 'none' | 'ring' | 'dot' | 'square' | 'diamond';

const STATES: Record<CaseState, { label: string; tenantLabel: string; family: Family; marker: Marker }> = {
  draft: { label: 'Draft', tenantLabel: 'Not sent yet', family: 'draft', marker: 'none' },
  reported: { label: 'New report', tenantLabel: 'Sent to your landlord', family: 'new', marker: 'ring' },
  triaged: { label: 'Needs investigating', tenantLabel: 'Landlord is looking into it', family: 'active', marker: 'ring' },
  investigated: { label: 'Investigated', tenantLabel: 'Investigated, summary to come', family: 'active', marker: 'ring' },
  summary_sent: { label: 'Summary given', tenantLabel: 'Summary sent to you', family: 'active', marker: 'ring' },
  made_safe: { label: 'Made safe', tenantLabel: 'Made safe, repairs continuing', family: 'safe', marker: 'dot' },
  resolved: { label: 'Fixed, awaiting tenant', tenantLabel: 'Fixed. Please confirm', family: 'done', marker: 'dot' },
  closed: { label: 'Closed', tenantLabel: 'Closed', family: 'ended', marker: 'square' },
  disputed: { label: 'Tenant disagrees', tenantLabel: 'You said it is not fixed', family: 'attention', marker: 'diamond' },
  normal_repair: { label: 'Normal repair', tenantLabel: 'Handled as a normal repair', family: 'off', marker: 'none' },
};

export function statusLabel(state: CaseState, audience: 'tenant' | 'staff'): string {
  const s = STATES[state];
  return audience === 'tenant' ? s.tenantLabel : s.label;
}

export function StatusBadge({
  state,
  audience,
  size = 'sm',
}: {
  state: CaseState;
  audience: 'tenant' | 'staff';
  size?: 'sm' | 'lg';
}) {
  const s = STATES[state] ?? STATES.draft;
  const text = audience === 'tenant' ? s.tenantLabel : s.label;
  return (
    <span className={`badge badge--${s.family}${size === 'lg' ? ' badge--lg' : ''}`} aria-label={`Status: ${text}`}>
      {s.marker !== 'none' && <span className={`badge__marker marker--${s.marker}`} aria-hidden="true" />}
      {text}
    </span>
  );
}
