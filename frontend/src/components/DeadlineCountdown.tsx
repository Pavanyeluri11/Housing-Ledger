/**
 * Deadline countdown — visual system section 07. Thresholds stay as FR-09:
 * on track below 50% elapsed, due soon from 50%, urgent from 80%, overdue
 * past 100%. Colour, marker shape and a word label escalate together, so
 * urgency never relies on colour alone.
 *
 * When only the due date is known (list views), elapsed % cannot be
 * computed exactly, so the urgency level falls back to time-remaining
 * thresholds. Pass `startedAt` wherever the clock's start is known and the
 * real FR-09 percentage is used instead.
 */
import { useEffect, useState } from 'react';

type Level = 'calm' | 'warn' | 'urgent' | 'over';

const WORD: Record<Level, string> = { calm: 'On track', warn: 'Due soon', urgent: 'Urgent', over: 'Late' };
const MARKER: Record<Level, string> = { calm: 'ring', warn: 'triangle', urgent: 'square', over: 'diamond' };

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000); // re-render every 60s per spec
    return () => clearInterval(t);
  }, []);
  return now;
}

export function formatLeft(ms: number): string {
  const abs = Math.abs(ms);
  const mins = Math.floor(abs / 60_000);
  const hours = Math.floor(mins / 60);
  let s: string;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (hours >= 48) s = plural(Math.floor(hours / 24), 'day');
  else if (hours >= 1) s = plural(hours, 'hour');
  else s = plural(Math.max(mins, 1), 'minute');
  return ms < 0 ? `${s} late` : `${s} left`;
}

function levelFor(now: number, dueAt: number, startedAt?: number): { level: Level; pct: number } {
  if (startedAt !== undefined && dueAt > startedAt) {
    const pct = ((now - startedAt) / (dueAt - startedAt)) * 100;
    const level: Level = pct > 100 ? 'over' : pct >= 80 ? 'urgent' : pct >= 50 ? 'warn' : 'calm';
    return { level, pct };
  }
  const left = dueAt - now;
  const level: Level = left <= 0 ? 'over' : left < 48 * 3_600_000 ? 'urgent' : left < 5 * 24 * 3_600_000 ? 'warn' : 'calm';
  return { level, pct: level === 'over' ? 100 : level === 'urgent' ? 85 : level === 'warn' ? 60 : 25 };
}

const DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Europe/London',
});
const SHORT_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });

/** Compact pill (+ optional 4px bar) for staff queue cells and list rows. */
export function DeadlineCountdown({
  dueAt,
  startedAt,
  showBar,
}: {
  dueAt: string;
  startedAt?: string;
  showBar?: boolean;
}) {
  const now = useNow();
  const due = new Date(dueAt).getTime();
  const { level, pct } = levelFor(now, due, startedAt ? new Date(startedAt).getTime() : undefined);
  const text = formatLeft(due - now);
  const label = `Due ${SHORT_FMT.format(due)}, ${text}, ${WORD[level].toLowerCase()}`;
  return (
    <span className={`time-cell countdown--${level}`} style={{ display: showBar ? 'flex' : 'inline-flex' }}>
      <span className={`countdown countdown--${level}`} aria-label={label}>
        <span className={`badge__marker marker--${MARKER[level]}`} aria-hidden="true" />
        {text}
      </span>
      {showBar && (
        <span className="bar" aria-hidden="true">
          <span className="bar__fill" style={{ width: `${Math.min(pct, 100)}%` }} />
        </span>
      )}
    </span>
  );
}

/** Comfortable card for the tenant case page. Leads with the date, not the countdown. */
export function DeadlineCard({
  heading,
  dueAt,
  startedAt,
  onEscalate,
}: {
  heading: string;
  dueAt: string;
  startedAt?: string;
  onEscalate?: () => void;
}) {
  const now = useNow();
  const due = new Date(dueAt).getTime();
  const { level, pct } = levelFor(now, due, startedAt ? new Date(startedAt).getTime() : undefined);
  const left = due - now;
  const status =
    level === 'over'
      ? `Your landlord is ${formatLeft(left)} past their time limit`
      : level === 'urgent'
        ? `Due in ${formatLeft(left).replace(' left', '')}`
        : `On track · ${formatLeft(left)}`;
  return (
    <div className={`deadline-card countdown--${level}${level === 'over' ? ' deadline-card--over' : ''}`}>
      <p className="t-meta">{heading}</p>
      <p className="deadline-card__date">{DATE_FMT.format(due)}</p>
      <div className="bar bar--lg" aria-hidden="true">
        <span className="bar__fill" style={{ width: `${Math.min(pct, 100)}%` }} />
      </div>
      <p className="deadline-card__status">{status}</p>
      {level === 'over' && onEscalate && (
        <p style={{ marginTop: 'var(--space-2)' }}>
          You can escalate this case.{' '}
          <button type="button" className="btn--link" style={{ minHeight: 0 }} onClick={onEscalate}>
            See your options
          </button>
        </p>
      )}
    </div>
  );
}
