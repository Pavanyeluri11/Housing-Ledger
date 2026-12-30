/**
 * Shared case list: "my cases" for tenants (comfortable cards) and the
 * staff queue (compact table, FR-12: sortable by time left, filter by
 * status) when an orgId is in scope.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import type { CaseSummary } from '../lib/types';
import { hazardLabel, isEmergencyCase } from '../lib/types';
import { DeadlineCountdown } from '../components/DeadlineCountdown';
import { StatusBadge } from '../components/StatusBadge';
import { HazardIcon } from '../components/HazardIcon';
import { IconAlert, IconClock, IconInbox, IconCheckCircle } from '../components/Icons';
import { CHANNEL_LABELS, STAFF_CHANNELS, channelLabel } from '../lib/channel-labels';
import { canWrite, memberName, useStaffList } from '../lib/staff';

const CHANNEL_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ['', 'All channels'],
  ['app', CHANNEL_LABELS['app']!],
  ...STAFF_CHANNELS.map((c) => [c, CHANNEL_LABELS[c]!] as const),
];

const DATE_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });

const STATUS_OPTIONS = [
  ['', 'All statuses'],
  ['reported', 'New report'],
  ['triaged', 'Needs checking'],
  ['investigated', 'Checked, letter due'],
  ['summary_sent', 'Summary given'],
  ['made_safe', 'Made safe'],
  ['resolved', 'Fixed, awaiting tenant'],
  ['disputed', 'Tenant disagrees'],
] as const;

function shortRef(caseId: string): string {
  return `HL-${caseId.slice(0, 8).toUpperCase()}`;
}

/** The list endpoint can return the same case twice (pointer + primary item); keep one. */
function dedupe(cases: CaseSummary[]): CaseSummary[] {
  const seen = new Map<string, CaseSummary>();
  for (const c of cases) {
    const prev = seen.get(c.caseId);
    if (!prev || (prev.state === 'draft' && c.state !== 'draft')) seen.set(c.caseId, c);
  }
  return [...seen.values()];
}

export function CaseListPage({ orgId }: { orgId?: string }) {
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [channelFilter, setChannelFilter] = useState('');
  // HL-007: "" = all, "me" = My cases, "unassigned" = Unassigned.
  const [ownerFilter, setOwnerFilter] = useState('');
  const { list: staffList } = useStaffList(orgId);
  const myRole = staffList?.you.role;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>();
  const navigate = useNavigate();
  const isStaff = Boolean(orgId);

  useEffect(() => {
    const query = orgId
      ? `?orgId=${orgId}${statusFilter ? `&status=${statusFilter}` : ''}${channelFilter ? `&channel=${channelFilter}` : ''}${ownerFilter ? `&owner=${ownerFilter}` : ''}`
      : '';
    setLoading(true);
    setError(undefined);
    api
      .get<{ cases: CaseSummary[] }>(`/cases${query}`)
      .then((result) => setCases(dedupe(result.cases)))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load cases'))
      .finally(() => setLoading(false));
  }, [orgId, statusFilter, channelFilter, ownerFilter]);

  const visible = useMemo(() => {
    // Tenants never need to see unsent drafts in their list.
    const list = isStaff ? cases : cases.filter((c) => c.state !== 'draft');
    // Spec: queue default sort puts the nearest deadline first; no deadline sinks to the bottom.
    return [...list].sort((a, b) => {
      if (isStaff) return (a.nearestDueAt ?? '9999').localeCompare(b.nearestDueAt ?? '9999');
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [cases, isStaff]);

  // Headline counts for the staff dashboard. Computed from the unfiltered
  // list so the tiles stay stable while the status filter changes.
  const stats = useMemo(() => {
    const now = Date.now();
    const open = cases.filter((c) => c.state !== 'closed' && c.state !== 'draft');
    const due = (c: CaseSummary) => (c.nearestDueAt ? new Date(c.nearestDueAt).getTime() : undefined);
    return {
      open: open.length,
      newReports: open.filter((c) => c.state === 'reported').length,
      dueSoon: open.filter((c) => {
        const d = due(c);
        return d !== undefined && d > now && d - now < 48 * 3_600_000;
      }).length,
      overdue: open.filter((c) => {
        const d = due(c);
        return d !== undefined && d <= now;
      }).length,
      unassignedOverdue: open.filter((c) => c.unassignedOverdue).length,
    };
  }, [cases]);

  if (isStaff) {
    return (
      <main className="page page--wide page--compact">
        <div className="stack-5">
          <div className="toolbar">
            <div className="stack-1">
              <h1 className="s-h1">Open cases</h1>
              <p className="s-meta">{loading ? 'Loading…' : `${visible.length} case${visible.length === 1 ? '' : 's'}, nearest deadline first`}</p>
            </div>
            <div className="toolbar__filters">
              {canWrite(myRole) && (
                <Link to={`/landlord/log-report?orgId=${orgId}`} className="btn btn--primary" style={{ alignSelf: 'flex-end' }}>
                  Log a report
                </Link>
              )}
              {canWrite(myRole) && (
                <Link to={`/landlord/properties?orgId=${orgId}`} className="btn btn--secondary" style={{ alignSelf: 'flex-end' }}>
                  Properties and invites
                </Link>
              )}
              {myRole === 'admin' && (
                <Link to={`/landlord/staff?orgId=${orgId}`} className="btn btn--secondary" style={{ alignSelf: 'flex-end' }}>
                  Staff and roles
                </Link>
              )}
              <div className="field">
                <label className="field__label" htmlFor="owner-filter">
                  Owner
                </label>
                <div className="field__control select-wrap" style={{ marginTop: 6 }}>
                  <select id="owner-filter" className="select" value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)}>
                    <option value="">All cases</option>
                    {canWrite(myRole) && <option value="me">My cases</option>}
                    <option value="unassigned">No one in charge</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="channel-filter">
                  Channel
                </label>
                <div className="field__control select-wrap" style={{ marginTop: 6 }}>
                  <select id="channel-filter" className="select" value={channelFilter} onChange={(e) => setChannelFilter(e.target.value)}>
                    {CHANNEL_OPTIONS.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label className="field__label" htmlFor="status-filter">
                  Status
                </label>
                <div className="field__control select-wrap" style={{ marginTop: 6 }}>
                  <select id="status-filter" className="select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                    {STATUS_OPTIONS.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>

          {!loading && !error && (
            <ul className="stat-grid" aria-label="Case summary" style={{ listStyle: 'none', padding: 0 }}>
              <li className="stat">
                <span className="stat__label">
                  <IconInbox size={16} />
                  Open cases
                </span>
                <span className="stat__value">{stats.open}</span>
                <span className="stat__hint">Not yet closed</span>
              </li>
              <li className="stat">
                <span className="stat__label">
                  <IconCheckCircle size={16} />
                  New reports
                </span>
                <span className="stat__value">{stats.newReports}</span>
                <span className="stat__hint">Waiting to be assessed</span>
              </li>
              <li className="stat">
                <span className="stat__label" style={{ color: stats.dueSoon ? 'var(--urgent-fg)' : undefined }}>
                  <IconClock size={16} />
                  Due within 48 hours
                </span>
                <span className="stat__value">{stats.dueSoon}</span>
                <span className="stat__hint">Act on these first</span>
              </li>
              <li className="stat">
                <span className="stat__label" style={{ color: stats.overdue ? 'var(--danger)' : undefined }}>
                  <IconAlert size={16} />
                  Late
                </span>
                <span className="stat__value">{stats.overdue}</span>
                <span className="stat__hint">A time limit has passed</span>
              </li>
            </ul>
          )}

          {myRole === 'viewer' && (
            <p className="s-meta" role="note">
              You have read-only access: you can open cases and download case histories, but not change them.
            </p>
          )}

          {!loading && stats.unassignedOverdue > 0 && (
            <p className="error-message" role="status">
              {stats.unassignedOverdue} open case{stats.unassignedOverdue === 1 ? ' has' : 's have'} had no one in charge for over a working day.
            </p>
          )}

          {error && <p className="error-message">{error}</p>}

          {!orgId ? null : !loading && visible.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state__title">No open cases</p>
              <p className="empty-state__text">
                {statusFilter || channelFilter || ownerFilter
                  ? 'Nothing matches these filters. Try "All cases", "All statuses" and "All channels".'
                  : 'New reports from your tenants, and reports you log, will appear here.'}
              </p>
            </div>
          ) : (
            <div className="card card--flush">
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Case</th>
                      <th scope="col">Problem</th>
                      <th scope="col">How it came in</th>
                      <th scope="col">Status</th>
                      <th scope="col">Owner</th>
                      <th scope="col">Reported</th>
                      <th scope="col">Time left</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((c) => (
                      <tr key={c.caseId} onClick={() => navigate(`/cases/${c.caseId}`)}>
                        <td>
                          <Link to={`/cases/${c.caseId}`} className="data-table__primary mono" onClick={(e) => e.stopPropagation()}>
                            {shortRef(c.caseId)}
                          </Link>
                        </td>
                        <td>
                          <span className="hazard-cell">
                            <HazardIcon hazard={c.hazardType} category={c.hazardCategory} emergency={isEmergencyCase(c)} size={16} className="hazard-cell__icon" />
                            {hazardLabel(c)}
                            {isEmergencyCase(c) && <span className="choice__tag">Emergency</span>}
                          </span>
                        </td>
                        <td>
                          <span className="hazard-cell">
                            <ChannelIcon channel={c.channel} />
                            {channelLabel(c.channel)}
                          </span>
                        </td>
                        <td>
                          <StatusBadge state={c.state} audience="staff" />
                        </td>
                        <td>
                          {c.assigneeUserId ? (
                            memberName(staffList, c.assigneeUserId)
                          ) : (
                            <span className={c.unassignedOverdue ? 'choice__tag' : 's-meta'} style={c.unassignedOverdue ? { color: 'var(--danger)' } : undefined}>
                              {c.unassignedOverdue ? 'No one in charge (over a day)' : 'No one in charge'}
                            </span>
                          )}
                        </td>
                        <td className="tabular">{DATE_FMT.format(new Date(c.awarenessAt ?? c.createdAt))}</td>
                        <td>{c.nearestDueAt ? <DeadlineCountdown dueAt={c.nearestDueAt} showBar /> : <span className="s-meta">No time limit</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="page page--narrow">
      <div className="stack-6">
        <div className="section-title">
          <h1 className="t-h1">Your reports</h1>
        </div>

        {error && (
          <p className="error-message">
            We couldn't load your reports. Check your connection, then refresh the page.
          </p>
        )}

        {loading ? (
          <p className="loading">Loading your reports…</p>
        ) : error ? null : visible.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state__title">You haven't reported anything yet</p>
            <p className="empty-state__text">When you report a problem, you'll be able to follow every step here.</p>
            <div style={{ marginTop: 'var(--space-5)' }}>
              <Link to="/tenant/report" className="btn btn--primary">
                Report a problem
              </Link>
            </div>
          </div>
        ) : (
          <>
            <ul className="case-cards">
              {visible.map((c) => (
                <li key={c.caseId}>
                  <Link to={`/cases/${c.caseId}`} className="case-card">
                    <span className="case-card__top">
                      <span className="case-card__lead">
                      <HazardIcon hazard={c.hazardType} category={c.hazardCategory} emergency={isEmergencyCase(c)} />
                      <span className="stack-1">
                        <span className="case-card__title" style={{ display: 'block' }}>
                          {hazardLabel(c)}
                        </span>
                        <span className="t-meta" style={{ display: 'block' }}>
                          Reported {DATE_FMT.format(new Date(c.createdAt))} · <span className="mono">{shortRef(c.caseId)}</span>
                        </span>
                      </span>
                      </span>
                      <span className="case-card__chevron" aria-hidden="true" />
                    </span>
                    <span className="case-card__meta">
                      <StatusBadge state={c.state} audience="tenant" size="lg" />
                      {c.nearestDueAt && <DeadlineCountdown dueAt={c.nearestDueAt} />}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="btn-row">
              <Link to="/tenant/report" className="btn btn--secondary">
                Report another problem
              </Link>
            </div>
          </>
        )}
      </div>
    </main>
  );
}

/** HL-002: a small icon per channel so the queue can be scanned by shape. Decorative; the label carries the meaning. */
function ChannelIcon({ channel }: { channel?: string | undefined }) {
  const common = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, className: 'hazard-cell__icon' };
  switch (channel ?? 'app') {
    case 'phone':
      return (
        <svg {...common}>
          <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
        </svg>
      );
    case 'email':
    case 'letter':
    case 'letter_of_claim':
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m3 7 9 6 9-6" />
        </svg>
      );
    case 'app':
      return (
        <svg {...common}>
          <rect x="7" y="2" width="10" height="20" rx="2" />
          <path d="M11 18h2" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21a8 8 0 0 1 16 0" />
        </svg>
      );
  }
}
