/**
 * HL-005: the exact written-summary text the tenant was given, as a
 * printable letter. The text is shown verbatim from the ledger event, so it
 * is the same string whose SHA-256 (`contentHash`) /verify checks.
 */
import type { CaseEventView } from '../lib/types';

const METHOD_TEXT: Record<string, string> = {
  email: 'by email',
  post: 'by post',
  in_person: 'in person',
  text: 'by text message',
  left_at_home: 'left at the home',
};

const FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });

export function LetterView({ event, audience }: { event: CaseEventView; audience: 'tenant' | 'staff' }) {
  const p = event.payload;
  const text = String(p['summary'] ?? '');
  const givenAt = typeof p['givenAt'] === 'string' ? p['givenAt'] : event.at;
  const method = METHOD_TEXT[String(p['method'] ?? '')];
  const id = `letter-${event.seq}`;
  return (
    <article className="card stack-3 letter" aria-labelledby={id}>
      <header className="stack-1">
        <h3 className="t-h3" id={id}>
          {typeof p['subject'] === 'string' ? p['subject'] : 'Written summary'}
        </h3>
        <p className="s-meta">
          Given {FMT.format(new Date(givenAt))}
          {method ? ` ${method}` : ''}
          {audience === 'staff' && givenAt !== event.at ? ` · recorded ${FMT.format(new Date(event.at))}` : ''}
        </p>
      </header>
      <pre className="letter__text">{text}</pre>
      {audience === 'staff' && typeof p['contentHash'] === 'string' && (
        <p className="s-meta mono">
          SHA-256 {String(p['contentHash']).slice(0, 16)}… · template {String(p['templateVersion'] ?? '')}
        </p>
      )}
      <div className="btn-row no-print">
        <button type="button" className="btn btn--secondary" onClick={() => printLetter(text)}>
          Print letter
        </button>
      </div>
    </article>
  );
}

/** Prints just this letter: a minimal page with a print stylesheet, so the rest of the app never prints. */
function printLetter(text: string): void {
  const w = window.open('', '_blank', 'noopener=no,width=800,height=900');
  if (!w) return;
  const doc = w.document;
  doc.title = 'Written summary';
  const style = doc.createElement('style');
  style.textContent =
    'body{font:12pt/1.5 Georgia,serif;margin:2.5cm;color:#000}pre{white-space:pre-wrap;font:inherit;margin:0}' +
    '@page{size:A4;margin:2cm}@media print{body{margin:0}}';
  doc.head.appendChild(style);
  const pre = doc.createElement('pre');
  pre.textContent = text; // textContent: the letter is never parsed as HTML
  doc.body.appendChild(pre);
  w.focus();
  w.print();
}
