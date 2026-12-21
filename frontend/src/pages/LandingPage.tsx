/**
 * Landing screen — PRD section 2: "At sign-up the user chooses a persona:
 * I'm a tenant or I'm a landlord / housing provider."
 *
 * Layout and copy follow HousingLedger Home.dc.html / HANDOFF.md. The case
 * sheet on the right is an illustration with made-up data: its countdown
 * is live (relative to now, so it never goes stale) and "Check record"
 * walks through the same three states as the real VerifyPanel, but no
 * request is made — there is no real case behind it.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

const DAY = 86_400_000;
// Illustration clock: reported 4 days ago, due 7 days from now, so the bar
// always shows a case that is on track and the countdown always ticks.
const START_OFFSET = -4 * DAY;
const DUE_OFFSET = 7 * DAY;

const DUE_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const WHEN_FMT = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric' });

function when(t: number, now: number, time: string): string {
  return `${Math.abs(now - t) < DAY / 2 ? 'Today' : WHEN_FMT.format(t)} · ${time}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

type VerifyState = 'done' | 'checking';

function CaseSheet() {
  const [anchor] = useState(() => {
    const now = Date.now();
    // Illustration only: due at 10:00 in the viewer's own time zone.
    const due = new Date(now + DUE_OFFSET);
    due.setHours(10, 0, 0, 0);
    return { start: now + START_OFFSET, due: due.getTime(), made: now };
  });
  const [now, setNow] = useState(Date.now);
  const [verify, setVerify] = useState<VerifyState>('done');
  const timer = useRef<number | undefined>();

  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const id = window.setInterval(() => setNow(Date.now()), reduce ? 60_000 : 1000);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(timer.current);
    };
  }, []);

  const left = Math.max(0, anchor.due - now);
  const fraction = Math.min(1, Math.max(0, (now - anchor.start) / (anchor.due - anchor.start)));
  const segs = [0, 1, 2, 3].map((i) => Math.round(Math.min(1, Math.max(0, fraction * 4 - i)) * 100));
  const d = Math.floor(left / DAY);
  const h = Math.floor(left / 3_600_000) % 24;
  const m = Math.floor(left / 60_000) % 60;
  const s = Math.floor(left / 1000) % 60;
  const daysLeft = Math.ceil(left / DAY);

  function runVerify(): void {
    if (verify === 'checking') return;
    setVerify('checking');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setVerify('done'), 1400);
  }

  return (
    <div className="case-sheet">
      <div className="stamp" aria-hidden="true">
        Legal
        <br />
        deadline
        <br />
        tracked
      </div>
      <figure className="case-sheet__paper" aria-label="Example case record, with made-up details">
        <div className="case-sheet__head">
          <span>Case HL-20418</span>
          <span className="status-pill">Investigating</span>
        </div>

        <div className="case-sheet__title">
          <div className="case-sheet__hazard">Damp and mould</div>
          <div className="case-sheet__where">Bedroom 2 · Flat 4, Elm Court</div>
        </div>

        <div className="case-sheet__deadline">
          <span className="t-meta" style={{ fontSize: 14, lineHeight: '20px' }}>
            Your landlord must act by
          </span>
          <span className="case-sheet__due">{DUE_FMT.format(anchor.due)}</span>
          <span className="ledger-bar" aria-hidden="true">
            {segs.map((w, i) => (
              <span key={i} className="ledger-bar__seg">
                <span className="ledger-bar__fill" style={{ width: `${w}%` }} />
              </span>
            ))}
          </span>
          <span className="case-sheet__status">
            <strong>{left ? `On track · ${daysLeft} day${daysLeft === 1 ? '' : 's'} left` : 'Deadline passed'}</strong>
            <span className="case-sheet__clock" aria-hidden="true">
              {pad(d)}d {pad(h)}h {pad(m)}m {pad(s)}s
            </span>
          </span>
        </div>

        <ol className="case-sheet__entries">
          <li className="entry">
            <span className="entry__when">{when(anchor.made, anchor.made, '09:14')}</span>
            <span className="entry__dot entry__dot--done" aria-hidden="true" />
            <span>
              <span className="entry__text">
                <strong>Surveyor visited</strong> and logged findings
              </span>
              <span className="entry__seal">seal c91e·04b7</span>
            </span>
          </li>
          <li className="entry">
            <span className="entry__when">{when(anchor.made - 2 * DAY, anchor.made, '11:30')}</span>
            <span className="entry__dot entry__dot--done" aria-hidden="true" />
            <span>
              <span className="entry__text">
                <strong>Assessed</strong> as a significant hazard
              </span>
              <span className="entry__seal">seal 3d20·a7f1</span>
            </span>
          </li>
          <li className="entry">
            <span className="entry__when">{when(anchor.start, anchor.made, '19:42')}</span>
            <span className="entry__dot" aria-hidden="true" />
            <span>
              <span className="entry__text">
                <strong>You reported it</strong> with 3 photos
              </span>
              <span className="entry__seal">seal 7f3a·e512</span>
            </span>
          </li>
        </ol>

        <div className="seal-strip">
          <span aria-live="polite">
            <span className="seal-strip__title">
              {verify === 'checking' ? 'Checking every seal…' : 'Record checked: nothing has been changed'}
            </span>
            <span className="seal-strip__sub">
              {verify === 'checking' ? 'recomputing 3 of 3 entries' : 'verified just now · 3 entries intact'}
            </span>
          </span>
          <button type="button" className="seal-strip__btn" onClick={runVerify} aria-busy={verify === 'checking'}>
            {verify === 'checking' ? 'Checking' : 'Check again'}
          </button>
        </div>
      </figure>
    </div>
  );
}

export function LandingPage() {
  return (
    <>
      <main className="landing-page">
        <section className="wrap lp-hero" aria-labelledby="hero-heading">
          <div className="lp-hero__copy">
            <p className="eyebrow">For social housing in England · Awaab's Law ready</p>
            <h1 className="lp-hero__title" id="hero-heading">
              Report a housing problem. Keep a record nobody can <em>quietly change.</em>
            </h1>
            <p className="lp-hero__lead">
              Tell your landlord about damp, mould or another hazard. Every step is dated, sealed and kept, so you always know what
              was promised and when.
            </p>
            <div className="lp-ctas">
              <Link to="/tenant/start" className="btn btn--primary">
                Report a problem <span aria-hidden="true">→</span>
              </Link>
              <Link to="/landlord/start" className="btn btn--secondary">
                I'm a landlord
              </Link>
            </div>
            <div className="trust-row">
              <span className="trust-row__item">Free for tenants</span>
              <span className="trust-row__item">About five minutes</span>
              <span className="trust-row__item">Works on any phone</span>
            </div>
          </div>
          <CaseSheet />
        </section>

        <section className="lp-personas" id="landlords" aria-label="Choose how you'll use HousingLedger">
          <div className="lp-personas__grid" style={{ maxWidth: 1240, margin: '0 auto' }}>
            <div className="lp-persona">
              <span className="mono-label">Tenants</span>
              <h2>I'm a tenant</h2>
              <p>Report a problem in your home, add photos, and follow what your landlord does about it.</p>
              <Link to="/tenant/start" className="lp-persona__link">
                Start a report →
              </Link>
            </div>
            <div className="lp-persona">
              <span className="mono-label">Landlords</span>
              <h2>I'm a landlord or housing provider</h2>
              <p>See every open case with its legal deadline, record what you've done, and export evidence.</p>
              <Link to="/landlord/start" className="lp-persona__link">
                Set up your organisation →
              </Link>
            </div>
          </div>
        </section>

        <section className="wrap lp-how" id="how" aria-labelledby="how-heading">
          <div className="lp-how__head">
            <h2 id="how-heading">How it works</h2>
            <p>One shared record, from the first report to the last repair.</p>
          </div>
          <ol className="lp-steps">
            <li className="lp-step">
              <span className="lp-step__n" aria-hidden="true">
                01
              </span>
              <h3>Report it</h3>
              <p>Answer a few questions and add photos. It takes about five minutes.</p>
            </li>
            <li className="lp-step">
              <span className="lp-step__n" aria-hidden="true">
                02
              </span>
              <h3>The clock starts</h3>
              <p>Your landlord has fixed legal deadlines under Awaab's Law. You can see each one, and how long is left.</p>
            </li>
            <li className="lp-step">
              <span className="lp-step__n" aria-hidden="true">
                03
              </span>
              <h3>Everything is kept</h3>
              <p>Each update is sealed. Check the record is unchanged at any time, and download it as evidence.</p>
            </li>
          </ol>
        </section>

        <div className="wrap lp-band-wrap">
          <section className="lp-band" aria-labelledby="cta-heading">
            <div className="lp-band__copy">
              <h2 id="cta-heading">
                Got damp, mould or a repair that's been <em>ignored?</em>
              </h2>
              <p>Start a report now. Your landlord's legal deadlines begin the moment they receive it.</p>
            </div>
            <Link to="/tenant/start" className="btn">
              Report a problem <span aria-hidden="true">→</span>
            </Link>
          </section>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer__inner">
        <span>HousingLedger · Test environment with made-up data only</span>
        <span>Factual information, not legal advice</span>
      </div>
    </footer>
  );
}
