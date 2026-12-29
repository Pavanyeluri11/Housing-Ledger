import { describe, it, expect } from 'vitest';
import { applyEvent, isOpenState, TRANSITION_EVENT_TYPES } from '../src/state-machine/case-state-machine.js';
import type { CaseState } from '../src/domain/types.js';

describe('case state machine', () => {
  it('draft -> submitted -> reported', () => {
    const result = applyEvent('draft', 'submitted', {});
    expect(result).toEqual({ ok: true, nextState: 'reported', isTransition: true });
  });

  it('reported -> classified(emergency) -> triaged', () => {
    const result = applyEvent('reported', 'classified', { classification: 'emergency' });
    expect(result).toEqual({ ok: true, nextState: 'triaged', isTransition: true });
  });

  it('reported -> classified(significant) -> triaged', () => {
    const result = applyEvent('reported', 'classified', { classification: 'significant' });
    expect(result).toEqual({ ok: true, nextState: 'triaged', isTransition: true });
  });

  it('reported -> classified(not_significant) -> normal_repair', () => {
    const result = applyEvent('reported', 'classified', { classification: 'not_significant' });
    expect(result).toEqual({ ok: true, nextState: 'normal_repair', isTransition: true });
  });

  it('rejects classified with a missing/invalid classification value', () => {
    const result = applyEvent('reported', 'classified', {});
    expect(result.ok).toBe(false);
    const bad = applyEvent('reported', 'classified', { classification: 'made_up_value' });
    expect(bad.ok).toBe(false);
  });

  it('triaged -> investigation_logged -> investigated', () => {
    expect(applyEvent('triaged', 'investigation_logged', {})).toEqual({
      ok: true,
      nextState: 'investigated',
      isTransition: true,
    });
  });

  it('investigated -> summary_sent -> summary_sent', () => {
    expect(applyEvent('investigated', 'summary_sent', {})).toEqual({
      ok: true,
      nextState: 'summary_sent',
      isTransition: true,
    });
  });

  it('summary_sent -> made_safe -> made_safe', () => {
    expect(applyEvent('summary_sent', 'made_safe', {})).toEqual({
      ok: true,
      nextState: 'made_safe',
      isTransition: true,
    });
  });

  it('summary_sent -> alt_accommodation_offered -> made_safe', () => {
    expect(applyEvent('summary_sent', 'alt_accommodation_offered', {})).toEqual({
      ok: true,
      nextState: 'made_safe',
      isTransition: true,
    });
  });

  it('made_safe -> further_works_done -> resolved', () => {
    expect(applyEvent('made_safe', 'further_works_done', {})).toEqual({
      ok: true,
      nextState: 'resolved',
      isTransition: true,
    });
  });

  it('resolved -> tenant_confirmed -> closed', () => {
    expect(applyEvent('resolved', 'tenant_confirmed', {})).toEqual({
      ok: true,
      nextState: 'closed',
      isTransition: true,
    });
  });

  it('resolved -> auto_closed -> closed (scheduler-fired "no response for 10 working days")', () => {
    expect(applyEvent('resolved', 'auto_closed', {})).toEqual({
      ok: true,
      nextState: 'closed',
      isTransition: true,
    });
  });

  it('resolved -> tenant_disputed -> disputed', () => {
    expect(applyEvent('resolved', 'tenant_disputed', {})).toEqual({
      ok: true,
      nextState: 'disputed',
      isTransition: true,
    });
  });

  it('closed -> tenant_disputed -> disputed (PRD table: "resolved or closed")', () => {
    expect(applyEvent('closed', 'tenant_disputed', {})).toEqual({
      ok: true,
      nextState: 'disputed',
      isTransition: true,
    });
  });

  it('disputed -> staff_responded -> resolved', () => {
    expect(applyEvent('disputed', 'staff_responded', {})).toEqual({
      ok: true,
      nextState: 'resolved',
      isTransition: true,
    });
  });

  // --- AC-15: "Illegal transition (for example, reported straight to
  // closed) -> API rejects it; no ledger event is written." ---
  it('AC-15: rejects "reported" straight to "closed" (no such transition exists)', () => {
    const result = applyEvent('reported', 'tenant_confirmed', {});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('not a legal transition');
  });

  it('rejects submitted from any state other than draft', () => {
    const states: CaseState[] = ['reported', 'triaged', 'investigated', 'resolved', 'closed'];
    for (const state of states) {
      expect(applyEvent(state, 'submitted', {}).ok).toBe(false);
    }
  });

  it('rejects skipping investigation_logged (triaged straight to summary_sent)', () => {
    expect(applyEvent('triaged', 'summary_sent', {}).ok).toBe(false);
  });

  it('rejects made_safe directly from "triaged" (must go through investigated and summary_sent first)', () => {
    expect(applyEvent('triaged', 'made_safe', {}).ok).toBe(false);
  });

  it('rejects further_works_done from "resolved" (further_works_done only valid from made_safe)', () => {
    expect(applyEvent('resolved', 'further_works_done', {}).ok).toBe(false);
  });

  it('rejects staff_responded from any state other than disputed', () => {
    expect(applyEvent('resolved', 'staff_responded', {}).ok).toBe(false);
    expect(applyEvent('closed', 'staff_responded', {}).ok).toBe(false);
  });

  // --- informational events: always legal, never change state ---
  it('comment_added is legal from every state and never changes it', () => {
    const states: CaseState[] = [
      'draft', 'reported', 'triaged', 'normal_repair', 'investigated',
      'summary_sent', 'made_safe', 'resolved', 'closed', 'disputed',
    ];
    for (const state of states) {
      const result = applyEvent(state, 'comment_added', {});
      expect(result).toEqual({ ok: true, nextState: state, isTransition: false });
    }
  });

  it('attachment_added, ai_photo_check_completed, deadline_breached etc. are all informational', () => {
    const informational = [
      'attachment_added', 'ai_photo_check_completed', 'ai_skipped', 'ai_summary_drafted',
      'deadline_breached', 'deadline_warning_sent', 'email_delivered',
      'escalation_pack_generated', 'evidence_pack_exported', 'invite_created',
      'invite_revoked', 'invite_redeemed', 'organisation_created', 'property_added',
      'staff_invited', 'draft_saved', 'complaint_linked',
    ] as const;
    for (const eventType of informational) {
      expect(TRANSITION_EVENT_TYPES.has(eventType)).toBe(false);
      const result = applyEvent('reported', eventType, {});
      expect(result).toEqual({ ok: true, nextState: 'reported', isTransition: false });
    }
  });

  it('isOpenState: closed is the only non-open state', () => {
    expect(isOpenState('closed')).toBe(false);
    const openStates: CaseState[] = [
      'draft', 'reported', 'triaged', 'normal_repair', 'investigated',
      'summary_sent', 'made_safe', 'resolved', 'disputed',
    ];
    for (const state of openStates) {
      expect(isOpenState(state)).toBe(true);
    }
  });

  describe('HL-001 Phase 2 events', () => {
    it('investigated -> made_safe directly when the summary is exempt (HL-005 minimum)', () => {
      expect(applyEvent('investigated', 'made_safe', { summary_exempt: true })).toEqual({ ok: true, nextState: 'made_safe', isTransition: true });
    });
    it('rejects investigated -> made_safe without the exemption flag', () => {
      expect(applyEvent('investigated', 'made_safe', {}).ok).toBe(false);
    });
    it('made_safe -> spw_completed -> resolved; further_works_done still works as its alias', () => {
      expect(applyEvent('made_safe', 'spw_completed', {})).toEqual({ ok: true, nextState: 'resolved', isTransition: true });
      expect(applyEvent('made_safe', 'further_works_done', {})).toEqual({ ok: true, nextState: 'resolved', isTransition: true });
    });
    it('rejects spw_completed before made_safe', () => {
      expect(applyEvent('investigated', 'spw_completed', {}).ok).toBe(false);
    });
    it('spw_begun and spw_steps_taken are informational and never change state', () => {
      for (const type of ['spw_begun', 'spw_steps_taken'] as const) {
        expect(applyEvent('investigated', type, {})).toEqual({ ok: true, nextState: 'investigated', isTransition: false });
      }
    });
  });
});
