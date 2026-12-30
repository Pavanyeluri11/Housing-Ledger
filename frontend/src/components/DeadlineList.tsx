/**
 * HL-001: every deadline on a case, each with its kind (legal deadline or
 * product target), a "Phase 2 rules" label and a link to its source.
 * Labels come from lib/deadline-labels.ts, which is unit tested so a product
 * target can never be shown as a "legal deadline".
 */
import type { DeadlineView } from '../lib/types';
import { deadlineKindLabel, ruleSetLabel } from '../lib/deadline-labels';
import { DeadlineCountdown } from './DeadlineCountdown';
import { plainStep } from '../../../backend/src/domain/plain-steps';

const STATUS_TEXT: Record<DeadlineView['status'], string> = {
  open: '',
  met: 'Done in time',
  breached: 'Not done in time',
  // HL-005: all works completed within 3 working days; the tenant was told.
  not_required: 'Not needed (all the work was done)',
};

export function DeadlineList({ deadlines, ruleSetVersion }: { deadlines: readonly DeadlineView[]; ruleSetVersion?: string }) {
  return (
    <div className="stack-3">
      <p className="s-meta">
        Time limits{ruleSetLabel(ruleSetVersion) ? ` · ${ruleSetLabel(ruleSetVersion)}` : ''}
      </p>
      <ul className="stack-3" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {deadlines.map((d) => {
          const phase = ruleSetLabel(d.ruleSetVersion ?? ruleSetVersion);
          return (
            <li key={d.ruleId} className="stack-1">
              <p className="s-body" style={{ margin: 0 }}>{plainStep(d.ruleId, d.description).staff}</p>
              <p className="s-meta" style={{ margin: 0 }}>
                {plainStep(d.ruleId, d.description).timeAllowed}
                {plainStep(d.ruleId, d.description).timeAllowed ? ' · ' : ''}
                {deadlineKindLabel(d)}
                {phase ? ` · ${phase}` : ''}
                {d.sourceUrl && (
                  <>
                    {' · '}
                    <a href={d.sourceUrl} target="_blank" rel="noreferrer">
                      Government guidance
                    </a>
                  </>
                )}
              </p>
              {d.status === 'open' ? <DeadlineCountdown dueAt={d.dueAt} /> : <span className="s-meta">{STATUS_TEXT[d.status]}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
