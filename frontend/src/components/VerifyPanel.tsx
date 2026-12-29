/**
 * Record check panel. Plain wording only: when all is well it says the record
 * can't be edited; when the check fails it says so plainly. Entry numbers and
 * reasons appear only for staff, inside a collapsed "Technical details".
 * Four states: unchecked, checking, intact, broken. The result is wrapped in
 * role="status" so the outcome is announced once.
 */
import type { ReactNode } from 'react';
import type { VerifyResult } from '../lib/types';
import { IconShield } from './Icons';

export type VerifyState = 'unchecked' | 'checking' | 'done';

const TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
});

export function VerifyPanel({
  state,
  result,
  checkedAt,
  onCheck,
  evidencePack,
  audience,
}: {
  state: VerifyState;
  result: VerifyResult | undefined;
  checkedAt: Date | undefined;
  onCheck: () => void;
  /** HL-008: the evidence-pack download button (it needs the sign-in token, so it isn't a plain link). */
  evidencePack: ReactNode;
  audience: 'tenant' | 'staff';
}) {
  if (state === 'checking') {
    return (
      <div className="verify" aria-busy="true">
        <span className="verify__spinner" aria-hidden="true" />
        <div className="verify__body">
          <p className="verify__title">Checking the record…</p>
          <p className="verify__text" style={{ color: 'var(--ink-2)' }}>
            This usually takes a few seconds.
          </p>
        </div>
      </div>
    );
  }

  if (state === 'done' && result) {
    if (result.overallValid) {
      return (
        <div className="verify verify--intact" role="status">
          <span className="verify__seal" aria-hidden="true" />
          <div className="verify__body">
            <p className="verify__title">This record can't be edited</p>
            <p className="verify__text">Nothing has been changed since it was recorded.</p>
            {checkedAt && <p className="verify__meta">Checked {TIME_FMT.format(checkedAt)}</p>}
            <div className="verify__actions">
              <button type="button" className="btn btn--secondary" onClick={onCheck}>
                Check again
              </button>
            </div>
          </div>
        </div>
      );
    }
    const brokenAt = !result.chain.valid ? result.chain.firstBrokenSeq + 1 : undefined;
    const reason = !result.chain.valid ? result.chain.reason : '';
    const badFiles = result.attachments.filter((a) => !a.valid).length;
    return (
      <div className="verify verify--broken" role="status">
        <span className="verify__seal" aria-hidden="true">
          !
        </span>
        <div className="verify__body">
          <p className="verify__title">This record needs checking</p>
          <p className="verify__text">
            Something in this record doesn't match what was originally saved. Download the evidence pack and contact HousingLedger support.
          </p>
          {audience === 'staff' && (
            <details className="verify__meta">
              <summary>Technical details</summary>
              <p>
                {brokenAt !== undefined
                  ? `Entry ${brokenAt} does not match. ${reason}`
                  : `${badFiles} file${badFiles === 1 ? '' : 's'} no longer match${badFiles === 1 ? 'es' : ''} what was uploaded. The written record is intact.`}
              </p>
            </details>
          )}
          {checkedAt && <p className="verify__meta">Checked {TIME_FMT.format(checkedAt)}</p>}
          <div className="verify__actions">
            {evidencePack}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="verify verify--unchecked">
      <span className="verify__icon-idle" aria-hidden="true">
        <IconShield />
      </span>
      <div className="verify__body">
        <p className="verify__title">Check this record hasn't been changed</p>
        <p className="verify__text">Every step is kept exactly as it was recorded. You can check this at any time.</p>
        <div className="verify__actions">
          <button type="button" className="btn btn--secondary" onClick={onCheck}>
            Check record
          </button>
        </div>
      </div>
    </div>
  );
}

export function VerifyChip({ state, result, onClick }: { state: VerifyState; result: VerifyResult | undefined; onClick: () => void }) {
  if (state === 'done' && result) {
    if (result.overallValid) {
      return (
        <button type="button" className="chip chip--intact" onClick={onClick}>
          Not changed
        </button>
      );
    }
    return (
      <button type="button" className="chip chip--broken" onClick={onClick}>
        ! Needs checking
      </button>
    );
  }
  return (
    <button type="button" className="chip chip--idle" onClick={onClick} disabled={state === 'checking'}>
      {state === 'checking' ? 'Checking…' : 'Not checked yet'}
    </button>
  );
}
