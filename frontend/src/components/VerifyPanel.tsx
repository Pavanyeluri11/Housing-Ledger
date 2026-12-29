/**
 * Record verified indicator — visual system section 09. A seal-style
 * panel stating what was checked, how many entries, and when. Failure is
 * precise about where the chain breaks and what still holds. Four states:
 * unchecked, checking, intact, broken. The result is wrapped in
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

function groupHash(hash: string): string {
  if (hash.length < 16) return hash;
  const g = (s: string) => s.match(/.{1,4}/g)?.join(' ') ?? s;
  return `${g(hash.slice(0, 8))} … ${g(hash.slice(-8))}`;
}

export function VerifyPanel({
  state,
  result,
  checkedAt,
  entryCount,
  chainHead,
  onCheck,
  evidencePack,
  audience,
}: {
  state: VerifyState;
  result: VerifyResult | undefined;
  checkedAt: Date | undefined;
  entryCount: number;
  chainHead: string | undefined;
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
          <p className="verify__title">Checking {entryCount} entries…</p>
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
            <p className="verify__title">Record verified intact</p>
            <p className="verify__text">
              All {entryCount} entries match their seals. Nothing has been changed or removed since it was recorded.
            </p>
            {checkedAt && <p className="verify__meta">Checked {TIME_FMT.format(checkedAt)}</p>}
            {chainHead && <p className="verify__meta mono">Chain head {groupHash(chainHead)}</p>}
          </div>
        </div>
      );
    }
    const brokenAt = !result.chain.valid ? result.chain.firstBrokenSeq + 1 : undefined;
    const badFiles = result.attachments.filter((a) => !a.valid).length;
    return (
      <div className="verify verify--broken" role="status">
        <span className="verify__seal" aria-hidden="true">
          !
        </span>
        <div className="verify__body">
          <p className="verify__title">Record could not be verified</p>
          <p className="verify__text">
            {brokenAt !== undefined
              ? `Entry ${brokenAt} does not match its seal.${brokenAt > 1 ? ` Entries 1 to ${brokenAt - 1} are intact.` : ''}`
              : `${badFiles} photo${badFiles === 1 ? '' : 's'} no longer match${badFiles === 1 ? 'es' : ''} what was uploaded. The written record is intact.`}{' '}
            Download the evidence pack now and contact HousingLedger support.
          </p>
          {audience === 'staff' && !result.chain.valid && <p className="verify__meta">{result.chain.reason}</p>}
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
        <p className="verify__text">
          Every entry is sealed when it's added. Checking compares all {entryCount} entries against their seals.
        </p>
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
          Verified intact
        </button>
      );
    }
    return (
      <button type="button" className="chip chip--broken" onClick={onClick}>
        ! {result.chain.valid ? 'Photo mismatch' : `Broken at entry ${result.chain.firstBrokenSeq + 1}`}
      </button>
    );
  }
  return (
    <button type="button" className="chip chip--idle" onClick={onClick} disabled={state === 'checking'}>
      {state === 'checking' ? 'Checking…' : 'Not yet verified'}
    </button>
  );
}
