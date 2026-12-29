import { describe, expect, it } from 'vitest';
import { EVENT_COPY } from '../../frontend/src/components/Timeline';

// Every event type the backend can write must have plain wording, so a raw code
// such as "ai_report_summary_completed" is never shown to a user.
const EVENT_TYPES = [
  'draft_saved', 'submitted', 'case_opened', 'classified', 'reclassified', 'investigation_logged', 'summary_sent',
  'works_completed_notice', 'made_safe', 'alt_accommodation_offered', 'further_works_done', 'spw_begun', 'spw_steps_taken',
  'spw_completed', 'tenant_confirmed', 'tenant_disputed', 'staff_responded', 'auto_closed', 'comment_added', 'attachment_added',
  'ai_photo_check_completed', 'ai_skipped', 'ai_report_summary_completed', 'ai_summary_drafted', 'deadline_breached',
  'deadline_warning_sent', 'email_delivered', 'email_failed', 'escalation_pack_generated', 'evidence_pack_exported',
  'invite_created', 'invite_revoked', 'invite_redeemed', 'tenant_linked', 'organisation_created', 'property_added',
  'staff_invited', 'case_owner_assigned', 'complaint_linked',
];

describe('timeline wording', () => {
  it('has plain wording for every event type', () => {
    for (const t of EVENT_TYPES) {
      const copy = EVENT_COPY[t];
      expect(copy, t).toBeDefined();
      expect(copy!.tenant).not.toMatch(/_/);
      expect(copy!.staff).not.toMatch(/_/);
    }
  });
});
