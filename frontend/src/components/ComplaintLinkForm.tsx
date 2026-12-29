/**
 * HL-011: "Link a complaint" on the staff case page. Recording a complaint
 * reference (stage 1, stage 2 or the Housing Ombudsman) is informational —
 * it never changes the case state and starts no clock of its own (roadmap
 * "not in scope": no complaints module, no complaint timescale clocks).
 *
 * After it is linked, this shows the Awaab's Law reassessment prompt the
 * roadmap asks for. Per DECISIONS.md D19, the reassessment reuses what the
 * app already has rather than a new structured form: either the existing
 * "Change classification" control (shown elsewhere on the page once the
 * case is in a state that allows it) or a short free-text note, logged the
 * same way as any other case note (`comment_added`), tagged so it reads as
 * a reassessment in the chronology.
 */
import { useState } from 'react';
import type { ComplaintStage } from '../lib/types';
import { Field } from './Field';

const STAGE_OPTIONS: Array<{ value: ComplaintStage; label: string }> = [
  { value: 1, label: 'Stage 1' },
  { value: 2, label: 'Stage 2' },
  { value: 'ombudsman', label: 'Housing Ombudsman' },
];

const REFERENCE_MAX = 100;

/** "YYYY-MM-DDTHH:mm" in the browser's local time, for <input type="datetime-local">. */
function localNow(): string {
  const d = new Date();
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ComplaintLinkForm({
  canReclassify,
  linkBusy,
  noteBusy,
  onLink,
  onReassessNote,
}: {
  /** Whether "Change classification" is available right now (case in `triaged` or `normal_repair`). */
  canReclassify: boolean;
  linkBusy: boolean;
  noteBusy: boolean;
  onLink: (stage: ComplaintStage, reference: string, receivedAt: string) => Promise<boolean>;
  onReassessNote: (note: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<ComplaintStage>(1);
  const [reference, setReference] = useState('');
  const [receivedAt, setReceivedAt] = useState(localNow);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Set once a complaint is linked, so the reassessment prompt stays up for
  // the rest of this visit even if the form above collapses.
  const [linked, setLinked] = useState<{ stage: ComplaintStage; reference: string } | undefined>();
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteSaved, setNoteSaved] = useState(false);

  if (!open && !linked) {
    return (
      <button type="button" className="btn btn--link" onClick={() => setOpen(true)}>
        Link a complaint
      </button>
    );
  }

  async function submitLink(): Promise<void> {
    const next: Record<string, string> = {};
    const ref = reference.trim();
    if (!ref) next['reference'] = 'Enter the complaint reference';
    else if (ref.length > REFERENCE_MAX) next['reference'] = `At most ${REFERENCE_MAX} characters`;
    if (!receivedAt) next['receivedAt'] = 'Enter when the complaint was received';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    if (await onLink(stage, ref, new Date(receivedAt).toISOString())) {
      setLinked({ stage, reference: ref });
      setOpen(false);
      setReference('');
      setReceivedAt(localNow());
    }
  }

  async function submitNote(): Promise<void> {
    if (!note.trim()) return;
    const prefixed = `Reassessment following ${linked ? STAGE_LABEL[String(linked.stage)] : 'the'} complaint${linked ? ` ${linked.reference}` : ''}: ${note.trim()}`;
    if (await onReassessNote(prefixed)) {
      setNote('');
      setNoteOpen(false);
      setNoteSaved(true);
    }
  }

  return (
    <div className="stack-3">
      {open && (
        <div className="stack-3" role="group" aria-labelledby="complaint-link-title">
          <h3 className="panel-title" id="complaint-link-title">
            Link a complaint
          </h3>
          <p className="s-meta">
            This is for the record only: it does not start a clock or open a complaints case. The Housing Ombudsman expects landlords to
            use a complaint as a prompt to reassess whether Awaab's Law applies.
          </p>
          <Field label="Complaint stage">
            {({ id, describedBy }) => (
              <div className="select-wrap">
                <select
                  id={id}
                  className="select"
                  value={String(stage)}
                  onChange={(e) => setStage(e.target.value === 'ombudsman' ? 'ombudsman' : (Number(e.target.value) as 1 | 2))}
                  aria-describedby={describedBy}
                >
                  {STAGE_OPTIONS.map((o) => (
                    <option key={String(o.value)} value={String(o.value)}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </Field>
          <Field label="Complaint reference" hint="The complaint system's own reference number, nothing else." error={errors['reference']}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="text"
                className="input"
                maxLength={REFERENCE_MAX}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                aria-describedby={describedBy}
                aria-invalid={invalid}
              />
            )}
          </Field>
          <Field label="When was the complaint received?" error={errors['receivedAt']}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="datetime-local"
                className="input"
                max={localNow()}
                value={receivedAt}
                onChange={(e) => setReceivedAt(e.target.value)}
                aria-describedby={describedBy}
                aria-invalid={invalid}
              />
            )}
          </Field>
          <div className="btn-row">
            <button type="button" className="btn btn--primary" aria-busy={linkBusy} disabled={linkBusy} onClick={() => void submitLink()}>
              {linkBusy ? 'Saving…' : 'Link complaint'}
            </button>
            <button type="button" className="btn btn--secondary" disabled={linkBusy} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {linked && (
        <div className="callout stack-3" role="status" aria-labelledby="reassess-title">
          <h3 className="panel-title" id="reassess-title">
            Reassess this case
          </h3>
          <p className="s-meta">
            A {STAGE_LABEL[String(linked.stage)]} complaint ({linked.reference}) is now linked. Takeaway from the Ombudsman's reports:
            use a complaint to check whether the Awaab's Law assessment still holds.
          </p>
          {canReclassify ? (
            <p className="s-meta">Use "Change classification" below if the complaint changes your assessment.</p>
          ) : (
            <p className="s-meta">
              The classification can no longer be changed here (investigation already logged). Record what you reassessed as a note
              instead.
            </p>
          )}
          {noteSaved && !noteOpen && <p className="s-meta">Reassessment note recorded.</p>}
          {noteOpen ? (
            <div className="stack-2">
              <Field label="What did you reassess, and what did you decide?" hint="Logged on the case record, visible to the tenant.">
                {({ id, describedBy }) => (
                  <textarea id={id} className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby={describedBy} />
                )}
              </Field>
              <div className="btn-row">
                <button type="button" className="btn btn--secondary" aria-busy={noteBusy} disabled={noteBusy || !note.trim()} onClick={() => void submitNote()}>
                  {noteBusy ? 'Saving…' : 'Save reassessment note'}
                </button>
                <button type="button" className="btn btn--secondary" disabled={noteBusy} onClick={() => setNoteOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn btn--secondary" onClick={() => setNoteOpen(true)}>
              {noteSaved ? 'Add another reassessment note' : 'Log a reassessment note instead'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const STAGE_LABEL: Record<string, string> = {
  '1': 'stage 1',
  '2': 'stage 2',
  ombudsman: 'Housing Ombudsman',
};
