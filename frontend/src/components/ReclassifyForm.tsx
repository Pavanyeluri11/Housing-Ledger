/**
 * HL-015: "Change how serious it is" on the staff case page. Opens a small form
 * with the new classification and a required reason (at least 10
 * characters). The original classification stays in the record; this adds
 * a correction to it.
 */
import { useState } from 'react';
import type { CaseClassification } from '../lib/types';
import { Field } from './Field';

const MIN_REASON = 10;

const OPTIONS: Array<{ value: CaseClassification; label: string }> = [
  { value: 'emergency', label: 'Emergency (make safe within 24 hours)' },
  { value: 'significant', label: 'Serious (a risk to health or safety)' },
  { value: 'not_significant', label: 'Not serious (a normal repair)' },
];

export function ReclassifyForm({
  current,
  busy,
  onSubmit,
}: {
  current: CaseClassification | undefined;
  busy: boolean;
  onSubmit: (to: CaseClassification, reason: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const choices = OPTIONS.filter((o) => o.value !== current);
  const [to, setTo] = useState<CaseClassification | ''>('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (!open) {
    return (
      <button type="button" className="btn btn--link" onClick={() => setOpen(true)}>
        Change how serious it is
      </button>
    );
  }

  async function submit() {
    const next: Record<string, string> = {};
    if (!to) next['to'] = 'Choose how serious it is now';
    if (reason.trim().length < MIN_REASON) next['reason'] = `Explain why, in at least ${MIN_REASON} characters`;
    setErrors(next);
    if (Object.keys(next).length > 0 || !to) return;
    if (await onSubmit(to, reason.trim())) {
      setOpen(false);
      setTo('');
      setReason('');
    }
  }

  return (
    <div className="stack-3" role="group" aria-labelledby="reclassify-title">
      <h3 className="panel-title" id="reclassify-title">
        Change how serious it is
      </h3>
      <p className="s-meta">
        Your first choice stays on the record. The tenant sees this change and your reason. Time limits still count from the
        first report, not from now.
      </p>
      <Field label="How serious is it now?" error={errors['to']}>
        {({ id, describedBy, invalid }) => (
          <div className="field__control select-wrap">
            <select
              id={id}
              className="select"
              value={to}
              onChange={(e) => setTo(e.target.value as CaseClassification | '')}
              aria-describedby={describedBy}
              aria-invalid={invalid}
            >
              <option value="">Choose…</option>
              {choices.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </Field>
      <Field label="Reason" hint="What was wrong, or what new information you have. The tenant can read this." error={errors['reason']}>
        {({ id, describedBy, invalid }) => (
          <textarea
            id={id}
            className="textarea"
            rows={4}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-describedby={describedBy}
            aria-invalid={invalid}
          />
        )}
      </Field>
      <div className="btn-row">
        <button type="button" className="btn btn--primary" aria-busy={busy} disabled={busy} onClick={() => void submit()}>
          {busy ? 'Saving…' : 'Save correction'}
        </button>
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
