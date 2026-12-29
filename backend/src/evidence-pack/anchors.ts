/**
 * HL-008: which daily anchors (HL-009) go into a case's evidence pack. Pure.
 *
 * Anchors are one per org per UK day (`anchors/<orgId>/<YYYY-MM-DD>.json`).
 * A pack includes the anchors dated on or after the day the case opened
 * (earlier ones can't contain it). An open case can collect hundreds, so
 * the pack takes a bounded subset (DECISIONS.md D18):
 *   - for each ledger event, the first anchor dated on or after the event's
 *     UK date, and the one after it (the sweep runs at 07:00 UTC, so an
 *     event logged later that day is first anchored the next day). This
 *     gives every event an outside record from soon after it was written;
 *   - the latest `LATEST_ANCHORS` anchors, which cover the most recent state;
 *   - at most `MAX_ANCHORS` in all, keeping the latest when trimming.
 */
import { toLondonDate, dateToIsoDate } from '../clock/london-time.js';

export const LATEST_ANCHORS = 3;
export const MAX_ANCHORS = 40;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function londonDateOf(iso: string): string {
  return dateToIsoDate(toLondonDate(new Date(iso)));
}

/** Anchor dates from S3 keys under `anchors/<orgId>/`, sorted ascending. Ignores anything not shaped `<date>.json`. */
export function anchorDatesFromKeys(orgId: string, keys: readonly string[]): string[] {
  const prefix = `anchors/${orgId}/`;
  return keys
    .filter((k) => k.startsWith(prefix) && k.endsWith('.json'))
    .map((k) => k.slice(prefix.length, -'.json'.length))
    .filter((d) => DATE_RE.test(d))
    .sort();
}

export function selectAnchorDates(available: readonly string[], openedOn: string, eventDates: readonly string[]): string[] {
  const candidates = [...new Set(available)].filter((d) => d >= openedOn).sort();
  if (candidates.length === 0) return [];
  const chosen = new Set<string>(candidates.slice(-LATEST_ANCHORS));
  for (const eventDate of new Set(eventDates)) {
    const i = candidates.findIndex((d) => d >= eventDate);
    if (i < 0) continue;
    chosen.add(candidates[i]!);
    if (i + 1 < candidates.length) chosen.add(candidates[i + 1]!);
  }
  return [...chosen].sort().slice(-MAX_ANCHORS);
}
