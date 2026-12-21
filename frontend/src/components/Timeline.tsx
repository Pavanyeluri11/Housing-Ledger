/**
 * Timeline entry — visual system section 10. Each ledger event is a card
 * on a rail. Legal milestones get a filled node and a badge; routine
 * entries a hollow node; deadline events a diamond. The tenant's own
 * entries sit on a tinted card, so "what I said" and "what they did"
 * separate at a glance. Newest-first for tenants, oldest-first for staff.
 */
import type { CaseEventView } from '../lib/types';
import { HAZARD_LABELS, type HazardType } from '../lib/types';

type Kind = 'routine' | 'milestone' | 'deadline' | 'breached';

interface EventCopy {
  tenant: string;
  staff: string;
  kind: Kind;
  milestone?: string;
}

const EVENT_COPY: Record<string, EventCopy> = {
  draft_saved: { tenant: 'You saved a draft', staff: 'Draft saved', kind: 'routine' },
  submitted: { tenant: 'Your report was received', staff: 'Report submitted', kind: 'milestone', milestone: 'Landlord now aware' },
  classified: { tenant: 'Your landlord assessed the problem', staff: 'Classified', kind: 'milestone', milestone: 'Legal step: triage' },
  investigation_logged: {
    tenant: 'Your landlord investigated',
    staff: 'Investigation logged',
    kind: 'milestone',
    milestone: 'Legal step: investigation',
  },
  summary_sent: {
    tenant: 'Your landlord sent a written summary',
    staff: 'Written summary sent',
    kind: 'milestone',
    milestone: 'Legal step: written summary',
  },
  made_safe: { tenant: 'Your home was made safe', staff: 'Made safe', kind: 'milestone', milestone: 'Legal step: made safe' },
  alt_accommodation_offered: {
    tenant: 'You were offered somewhere else to stay',
    staff: 'Alternative accommodation offered',
    kind: 'milestone',
    milestone: 'Legal step: made safe',
  },
  further_works_done: { tenant: 'Repair work was finished', staff: 'Further works done', kind: 'milestone' },
  tenant_confirmed: { tenant: 'You confirmed it is fixed', staff: 'Tenant confirmed resolution', kind: 'routine' },
  tenant_disputed: { tenant: 'You said it is not fixed', staff: 'Tenant disputed', kind: 'routine' },
  staff_responded: { tenant: 'Your landlord responded to your concern', staff: 'Staff responded to dispute', kind: 'routine' },
  auto_closed: { tenant: 'The case was closed', staff: 'Auto-closed (no tenant response)', kind: 'routine' },
  comment_added: { tenant: 'A comment was added', staff: 'Comment', kind: 'routine' },
  attachment_added: { tenant: 'A photo was added', staff: 'Attachment added', kind: 'routine' },
  ai_photo_check_completed: { tenant: 'Photo quality checked', staff: 'AI photo check completed', kind: 'routine' },
  ai_skipped: { tenant: 'Photo check skipped', staff: 'AI photo check skipped', kind: 'routine' },
  ai_report_summary_completed: { tenant: 'Your report was summarised for staff', staff: 'AI report summary created', kind: 'routine' },
  ai_summary_drafted: { tenant: 'Your landlord drafted a letter', staff: 'AI written-summary draft created', kind: 'routine' },
  deadline_warning_sent: { tenant: 'A deadline is coming up', staff: 'Deadline warning sent', kind: 'deadline' },
  deadline_breached: { tenant: 'Your landlord missed a deadline', staff: 'Deadline breached', kind: 'breached' },
  email_delivered: { tenant: 'Your report was emailed to your landlord', staff: 'Email delivered', kind: 'routine' },
  escalation_pack_generated: { tenant: 'You created an escalation pack', staff: 'Escalation pack generated', kind: 'routine' },
  evidence_pack_exported: { tenant: 'An evidence pack was downloaded', staff: 'Evidence pack exported', kind: 'routine' },
};

const CLASSIFICATION_TEXT: Record<string, string> = {
  emergency: 'Assessed as an emergency hazard.',
  significant: 'Assessed as a significant hazard.',
  not_significant: 'Assessed as not significant. It will be handled as a normal repair.',
};

const TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
});

function bodyFor(event: CaseEventView, audience: 'tenant' | 'staff'): string | undefined {
  const p = event.payload;
  if (typeof p['note'] === 'string' && p['note'].trim()) return p['note'];
  if (event.eventType === 'submitted') {
    const parts: string[] = [];
    const hazard = p['hazard_type'];
    if (typeof hazard === 'string' && hazard in HAZARD_LABELS) parts.push(HAZARD_LABELS[hazard as HazardType]);
    if (typeof p['room'] === 'string' && p['room']) parts.push(`in the ${String(p['room']).toLowerCase()}`);
    const lead = parts.join(' ');
    const desc = typeof p['description'] === 'string' && p['description'] ? ` “${p['description']}”` : '';
    return lead ? `${lead}.${desc}` : desc || undefined;
  }
  if (event.eventType === 'investigation_logged' && typeof p['findings'] === 'string') return audience === 'staff' ? p['findings'] : undefined;
  if (event.eventType === 'summary_sent' && typeof p['summary'] === 'string') return p['summary'];
  if (event.eventType === 'classified' && typeof p['classification'] === 'string') {
    return CLASSIFICATION_TEXT[p['classification']];
  }
  if (event.eventType === 'deadline_breached' && typeof p['description'] === 'string') {
    return `${p['description']} was not done in time.`;
  }
  return undefined;
}

function actorFor(event: CaseEventView, viewerId: string | undefined, audience: 'tenant' | 'staff'): string {
  if (event.actorRole === 'system') return 'Automatic';
  if (viewerId && event.actorId === viewerId) return 'By you';
  if (event.actorRole === 'tenant') return audience === 'tenant' ? 'By you' : 'By tenant';
  return audience === 'tenant' ? 'By your landlord' : event.actorRole === 'landlord_admin' ? 'By admin' : 'By staff';
}

export function Timeline({
  events,
  audience,
  viewerId,
}: {
  events: readonly CaseEventView[];
  audience: 'tenant' | 'staff';
  viewerId?: string;
}) {
  const ordered = audience === 'tenant' ? [...events].sort((a, b) => b.seq - a.seq) : [...events].sort((a, b) => a.seq - b.seq);
  return (
    <ol className="timeline">
      {ordered.map((event) => {
        const copy = EVENT_COPY[event.eventType] ?? {
          tenant: event.eventType.replace(/_/g, ' '),
          staff: event.eventType.replace(/_/g, ' '),
          kind: 'routine' as Kind,
        };
        const isYou = event.actorRole === 'tenant' && audience === 'tenant';
        const body = bodyFor(event, audience);
        return (
          <li key={event.seq} className="timeline__item">
            <span className="timeline__rail" aria-hidden="true" />
            <span className={`timeline__node${copy.kind !== 'routine' ? ` timeline__node--${copy.kind}` : ''}`} aria-hidden="true" />
            <article className={`timeline__card${isYou ? ' timeline__card--you' : ''}`}>
              <header className="timeline__head">
                <h3 className="timeline__title">{audience === 'tenant' ? copy.tenant : copy.staff}</h3>
                <time className="timeline__time" dateTime={event.at}>
                  {TIME_FMT.format(new Date(event.at))}
                </time>
              </header>
              {copy.milestone && (
                <span>
                  <span className={`badge badge--teal${audience === 'tenant' ? ' badge--lg' : ''}`}>
                    <span className="badge__marker marker--dot" aria-hidden="true" />
                    {copy.milestone}
                  </span>
                </span>
              )}
              {body && <p className="timeline__body">{body}</p>}
              <footer className="timeline__foot">
                <span>{actorFor(event, viewerId, audience)}</span>
                <span className="mono">
                  Entry #{event.seq + 1}
                  {audience === 'staff' && ` · ${event.hash.slice(0, 8)}`}
                </span>
              </footer>
            </article>
          </li>
        );
      })}
    </ol>
  );
}
