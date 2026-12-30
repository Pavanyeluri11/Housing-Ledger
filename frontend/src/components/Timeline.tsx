/**
 * Timeline entry — visual system section 10. Each case event is a card
 * on a rail. Legal milestones get a filled node and a badge; routine
 * entries a hollow node; deadline events a diamond. The tenant's own
 * entries sit on a tinted card, so "what I said" and "what they did"
 * separate at a glance. Newest-first for tenants, oldest-first for staff.
 */
import { plainStep } from '../../../backend/src/domain/plain-steps';
import type { CaseEventView } from '../lib/types';
import { hazardLabel, type HazardCategory, type HazardType } from '../lib/types';
import { awarenessLines, channelLabel, openingMilestone, REPORTER_LABELS } from '../lib/channel-labels';

type Kind = 'routine' | 'milestone' | 'deadline' | 'breached';

interface EventCopy {
  tenant: string;
  staff: string;
  kind: Kind;
  milestone?: string;
}

export const EVENT_COPY: Record<string, EventCopy> = {
  draft_saved: { tenant: 'You saved a draft', staff: 'Draft saved', kind: 'routine' },
  submitted: { tenant: 'Your report was received', staff: 'Report received from the tenant', kind: 'milestone', milestone: 'Time limits start' },
  // HL-002: the milestone text depends on the channel (letter of claim = Day Zero); see copyFor().
  case_opened: { tenant: 'Your landlord recorded your report', staff: 'Report recorded by staff', kind: 'milestone', milestone: 'Time limits start' },
  invite_created: { tenant: 'An invite to follow this case was created', staff: 'Tenant invite created for this case', kind: 'routine' },
  tenant_linked: { tenant: 'You joined this case', staff: 'Tenant linked to this case', kind: 'routine' },
  classified: { tenant: 'Your landlord decided how serious it is', staff: 'Decided how serious it is', kind: 'milestone', milestone: 'Seriousness decided' },
  // HL-007: a missed-deadline owner change is shown as `breached` (see the Timeline component).
  case_owner_assigned: { tenant: 'A member of staff took charge of your case', staff: 'Person in charge set', kind: 'routine' },
  reclassified: { tenant: 'Your landlord changed how serious they think it is', staff: 'Seriousness changed', kind: 'milestone', milestone: 'Seriousness corrected' },
  investigation_logged: {
    tenant: 'Your landlord checked the problem',
    staff: 'Problem checked',
    kind: 'milestone',
    milestone: 'Check done',
  },
  summary_sent: {
    tenant: 'Your landlord sent you a letter about what they found',
    staff: 'Letter sent to the tenant',
    kind: 'milestone',
    milestone: 'Letter sent',
  },
  works_completed_notice: {
    tenant: 'Your landlord told you all the work is done',
    staff: 'Tenant told all the work is done (no letter needed)',
    kind: 'milestone',
    milestone: 'Work done, no letter needed',
  },
  made_safe: { tenant: 'Your home was made safe', staff: 'Home made safe', kind: 'milestone', milestone: 'Made safe' },
  alt_accommodation_offered: {
    tenant: 'You were offered somewhere else to stay',
    staff: 'Somewhere else to stay offered',
    kind: 'milestone',
    milestone: 'Made safe',
  },
  further_works_done: { tenant: 'Repair work was finished', staff: 'Remaining repairs finished', kind: 'milestone' },
  spw_begun: {
    tenant: 'Your landlord started work to stop the problem coming back',
    staff: 'Work to stop it coming back started',
    kind: 'milestone',
    milestone: 'Longer-term work started',
  },
  spw_steps_taken: {
    tenant: 'Your landlord took the first steps towards the longer-term work',
    staff: 'First steps taken towards work to stop it coming back',
    kind: 'milestone',
    milestone: 'Longer-term work: first steps',
  },
  spw_completed: { tenant: 'Repair work was finished', staff: 'Work to stop it coming back finished', kind: 'milestone' },
  tenant_confirmed: { tenant: 'You confirmed it is fixed', staff: 'Tenant confirmed it is fixed', kind: 'routine' },
  tenant_disputed: { tenant: 'You said it is not fixed', staff: 'Tenant says it is not fixed', kind: 'routine' },
  staff_responded: { tenant: 'Your landlord replied to you', staff: 'Replied to the tenant', kind: 'routine' },
  auto_closed: { tenant: 'The case was closed', staff: 'Closed automatically (tenant did not reply)', kind: 'routine' },
  comment_added: { tenant: 'A comment was added', staff: 'Comment', kind: 'routine' },
  attachment_added: { tenant: 'A photo was added', staff: 'Attachment added', kind: 'routine' },
  ai_photo_check_completed: { tenant: 'Your photo was checked', staff: 'AI photo check completed', kind: 'routine' },
  ai_skipped: { tenant: 'An automatic check was skipped', staff: 'AI check skipped', kind: 'routine' },
  ai_report_summary_completed: { tenant: 'Your report was summarised for staff', staff: 'AI report summary created', kind: 'routine' },
  ai_summary_drafted: { tenant: 'Your landlord drafted a letter', staff: 'AI draft of the letter created', kind: 'routine' },
  deadline_warning_sent: { tenant: 'A time limit is coming up', staff: 'Reminder: a time limit is coming up', kind: 'deadline' },
  deadline_breached: { tenant: 'Your landlord ran out of time on a step', staff: 'Time limit passed', kind: 'breached' },
  email_delivered: { tenant: 'An email was sent', staff: 'Email sent', kind: 'routine' },
  email_failed: { tenant: 'An email could not be sent', staff: 'Email not sent', kind: 'routine' },
  escalation_pack_generated: { tenant: 'You made a pack to send to the Ombudsman', staff: 'Complaint pack made by the tenant', kind: 'routine' },
  evidence_pack_exported: { tenant: 'The case history was downloaded', staff: 'Case history downloaded', kind: 'routine' },
  complaint_linked: { tenant: 'A complaint was linked to this report', staff: 'Complaint linked', kind: 'milestone', milestone: 'Complaint: check the case again' },
  invite_revoked: { tenant: 'An invite to follow this case was cancelled', staff: 'Tenant invite cancelled', kind: 'routine' },
  invite_redeemed: { tenant: 'An invite to follow this case was used', staff: 'Tenant invite used', kind: 'routine' },
  organisation_created: { tenant: 'Your landlord was set up on HousingLedger', staff: 'Organisation set up', kind: 'routine' },
  property_added: { tenant: 'A property was added', staff: 'Property added', kind: 'routine' },
  staff_invited: { tenant: 'A member of staff was invited', staff: 'Staff member invited', kind: 'routine' },
};

/** Plain wording for any event type we have no copy for yet (never show the raw code). */
const FALLBACK_COPY: EventCopy = { tenant: 'The case was updated', staff: 'Case updated', kind: 'routine' };

const CLASSIFICATION_TEXT: Record<string, string> = {
  emergency: 'Treated as an emergency: the home must be made safe within 24 hours.',
  significant: 'Treated as serious: a risk to health or safety.',
  not_significant: 'Not serious. It will be handled as a normal repair.',
};

const CLASSIFICATION_NAME: Record<string, string> = {
  emergency: 'emergency',
  significant: 'serious',
  not_significant: 'normal repair',
};

const COMPLAINT_STAGE_TEXT: Record<string, string> = {
  '1': 'stage 1',
  '2': 'stage 2',
  ombudsman: 'Ombudsman',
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
    const label = hazardLabel({
      hazardType: typeof p['hazard_type'] === 'string' ? (p['hazard_type'] as HazardType) : undefined,
      hazardCategory: typeof p['hazard_category'] === 'string' ? (p['hazard_category'] as HazardCategory) : undefined,
    });
    if (label !== 'Hazard') parts.push(label);
    if (typeof p['room'] === 'string' && p['room']) parts.push(`in the ${String(p['room']).toLowerCase()}`);
    const lead = parts.join(' ');
    const desc = typeof p['description'] === 'string' && p['description'] ? ` “${p['description']}”` : '';
    return lead ? `${lead}.${desc}` : desc || undefined;
  }
  if (event.eventType === 'case_opened') {
    const label = hazardLabel({ hazardCategory: typeof p['hazard_category'] === 'string' ? (p['hazard_category'] as HazardCategory) : undefined });
    const who = REPORTER_LABELS[String((p['reportedBy'] as { role?: unknown } | undefined)?.role ?? '')];
    const parts = [
      `${label !== 'Hazard' ? `${label}. ` : ''}Reported by ${channelLabel(String(p['channel'] ?? 'other')).toLowerCase()}${who && audience === 'staff' ? ` (${who.toLowerCase()})` : ''}.`,
      ...awarenessLines(p).map((l) => `${l}.`),
    ];
    if (audience === 'staff' && typeof p['awarenessReason'] === 'string') parts.push(`Why logged late: “${p['awarenessReason']}”`);
    if (audience === 'staff' && typeof p['description'] === 'string' && p['description']) parts.push(`“${p['description']}”`);
    return parts.join(' ');
  }
  if (event.eventType === 'investigation_logged' && typeof p['findings'] === 'string') return audience === 'staff' ? p['findings'] : undefined;
  if (event.eventType === 'summary_sent' || event.eventType === 'works_completed_notice') {
    // HL-005: the letter itself is shown in full below the timeline; here, when and how it was given.
    const given = typeof p['givenAt'] === 'string' ? p['givenAt'] : undefined;
    const how = GIVEN_METHOD_TEXT[String(p['method'] ?? '')];
    if (!given) return typeof p['summary'] === 'string' ? p['summary'] : undefined; // pre-HL-005 summaries
    const parts = [`Given ${TIME_FMT.format(new Date(given))}${how ? ` ${how}` : ''}.`];
    if (audience === 'staff' && given !== event.at) parts.push(`Recorded ${TIME_FMT.format(new Date(event.at))}.`);
    if (audience === 'staff' && typeof p['givenAtReason'] === 'string') parts.push(`Why recorded later: “${p['givenAtReason']}”`);
    if (event.eventType === 'works_completed_notice' && typeof p['summary'] === 'string') parts.push(`“${p['summary']}”`);
    return parts.join(' ');
  }
  if (event.eventType === 'classified' && typeof p['classification'] === 'string') {
    return CLASSIFICATION_TEXT[p['classification']];
  }
  if (event.eventType === 'reclassified') {
    const name = (c: unknown) => CLASSIFICATION_NAME[String(c)] ?? String(c);
    const parts = [`Changed from ${name(p['from'])} to ${name(p['to'])}.`];
    if (typeof p['reason'] === 'string' && p['reason']) parts.push(`Reason: “${p['reason']}”`);
    const overdue = Array.isArray(p['overdue_duties']) ? p['overdue_duties'].length : 0;
    if (overdue > 0) {
      parts.push(
        audience === 'staff'
          ? `Time limits still count from the first report, so ${overdue} ${overdue === 1 ? 'was' : 'were'} already late.`
          : 'Time limits still count from when you first reported it.',
      );
    }
    return parts.join(' ');
  }
  if (event.eventType === 'case_owner_assigned') {
    if (audience !== 'staff') return undefined;
    const parts = [p['previous_assignee_user_id'] ? 'A different person is now in charge.' : 'Someone is now in charge of this case.'];
    const missed = Array.isArray(p['missed_duties']) ? p['missed_duties'].length : 0;
    if (p['after_missed_deadline'] === true) {
      parts.push(`This was after ${missed} time limit${missed === 1 ? ' had' : 's had'} already passed.`);
    }
    return parts.join(' ');
  }
  if (event.eventType === 'complaint_linked') {
    const stageName = COMPLAINT_STAGE_TEXT[String(p['stage'])] ?? String(p['stage']);
    const reference = typeof p['reference'] === 'string' ? p['reference'] : '';
    if (audience !== 'staff') return `A ${stageName} complaint (reference ${reference}) was linked to this report.`;
    return `${stageName.charAt(0).toUpperCase()}${stageName.slice(1)} complaint, reference ${reference}, received ${TIME_FMT.format(new Date(String(p['receivedAt'])))}. Check whether this changes how serious the problem is, and add a note.`;
  }
  if (event.eventType === 'email_delivered' || event.eventType === 'email_failed') {
    const sent = event.eventType === 'email_delivered';
    return emailBody(String(p['kind'] ?? ''), String(p['recipient'] ?? ''), sent, audience, p);
  }
  if (event.eventType === 'deadline_breached' && typeof p['description'] === 'string') {
    return `Not done in time: ${plainStep(String(p['ruleId'] ?? ''), p['description']).staff.toLowerCase()}.`;
  }
  return undefined;
}

const GIVEN_METHOD_TEXT: Record<string, string> = {
  email: 'by email',
  post: 'by post',
  in_person: 'in person',
  text: 'by text message',
  left_at_home: 'left at the home',
};

const EMAIL_KIND_TEXT: Record<string, string> = {
  new_report: 'New-report alert',
  report_receipt: 'Report receipt',
  deadline_warning: 'Time limit reminder',
  deadline_breached: 'Time limit passed alert',
};
const EMAIL_RECIPIENT_TEXT: Record<string, { tenant: string; staff: string }> = {
  repairs_inbox: { tenant: "your landlord's repairs inbox", staff: 'the repairs inbox' },
  tenant: { tenant: 'you', staff: 'the tenant' },
  staff: { tenant: 'your landlord', staff: 'staff' },
};

/** HL-016: "Report receipt sent to you." Staff also see the error name when it failed. */
function emailBody(
  kind: string,
  recipient: string,
  sent: boolean,
  audience: 'tenant' | 'staff',
  p: Record<string, unknown>,
): string {
  const what = EMAIL_KIND_TEXT[kind] ?? 'Email';
  const who = EMAIL_RECIPIENT_TEXT[recipient]?.[audience] ?? 'the recipient';
  const line = sent ? `${what} sent to ${who}.` : `${what} to ${who} could not be sent. The report itself is safe.`;
  if (audience !== 'staff') return line;
  const detail = sent ? undefined : p['error'];
  return typeof detail === 'string' && detail ? `${line} (Reason: ${detail})` : line;
}

function actorFor(event: CaseEventView, viewerId: string | undefined, audience: 'tenant' | 'staff'): string {
  if (event.actorRole === 'system') return 'Automatic';
  if (viewerId && event.actorId === viewerId) return 'By you';
  if (event.actorRole === 'tenant') return audience === 'tenant' ? 'By you' : 'By tenant';
  if (audience === 'tenant') return 'By your landlord';
  return event.actorRole === 'landlord_admin' ? 'By admin' : event.actorRole === 'landlord_viewer' ? 'By viewer' : 'By staff';
}

function isStaffSideEmail(event: CaseEventView): boolean {
  return (event.eventType === 'email_delivered' || event.eventType === 'email_failed') && event.payload['recipient'] !== 'tenant';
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
  // Tenants only see emails sent to them; alerts to the landlord's inbox or staff are staff-side detail.
  const visible = audience === 'tenant' ? events.filter((e) => !isStaffSideEmail(e)) : events;
  const ordered = audience === 'tenant' ? [...visible].sort((a, b) => b.seq - a.seq) : [...visible].sort((a, b) => a.seq - b.seq);
  return (
    <ol className="timeline">
      {ordered.map((event) => {
        const base = EVENT_COPY[event.eventType];
        const ownerAfterMiss = event.eventType === 'case_owner_assigned' && event.payload['after_missed_deadline'] === true && audience === 'staff';
        const copy = ownerAfterMiss && base
          ? { ...base, staff: 'Case owner changed after a missed deadline', kind: 'breached' as Kind }
          : base && event.eventType === 'case_opened' ? { ...base, milestone: openingMilestone(String(event.payload['channel'] ?? '')) } : base ?? FALLBACK_COPY;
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
              </footer>
            </article>
          </li>
        );
      })}
    </ol>
  );
}
