/**
 * HL-002: validation for a report logged by staff from another channel
 * (phone, letter, visit, letter of claim, ...). Pure: no AWS, no clock reads
 * (`now` is passed in), so it is unit tested with fixed times.
 *
 * Personal data: the body may NOT carry `tenantContact` or a reporter's
 * `name`. Both are refused until the owner decides how (and whether) to
 * store them, because the ledger is append-only and can't be corrected or
 * erased (DECISIONS.md D12, D14).
 */
import type { HolidaySet } from '../clock/bank-holidays.js';
import { nextWorkingDayAfter } from '../clock/bank-holidays.js';
import { londonEndOfDayUtc, toLondonDate } from '../clock/london-time.js';
import {
  isHazardCategory,
  isReportChannel,
  isReporterRole,
  type HazardCategory,
  type ReportChannel,
  type ReporterRole,
} from './types.js';

/** Clock skew allowed before an awareness time counts as "in the future". */
export const FUTURE_TOLERANCE_MS = 2 * 60 * 1000;
export const AWARENESS_REASON_MIN_LENGTH = 10;
export const MAX_DESCRIPTION_CHARS = 5000;
export const MAX_REASON_CHARS = 1000;

export interface StaffReportBody {
  readonly propertyId?: unknown;
  readonly channel?: unknown;
  readonly awarenessAt?: unknown;
  readonly awarenessReason?: unknown;
  readonly reportedBy?: unknown;
  readonly hazardCategory?: unknown;
  readonly reportedAsEmergency?: unknown;
  readonly description?: unknown;
  readonly householdFlags?: unknown;
  readonly tenantContact?: unknown;
}

export interface HouseholdFlags {
  readonly gettingWorse: boolean;
  readonly higherHealthRisk: boolean;
  readonly previouslyReported: boolean;
}

export interface StaffReport {
  readonly propertyId: string;
  readonly channel: ReportChannel;
  /** Normalised ISO-8601 UTC. */
  readonly awarenessAt: string;
  readonly awarenessReason?: string;
  readonly reportedBy: { readonly role: ReporterRole };
  readonly hazardCategory: HazardCategory;
  readonly reportedAsEmergency: boolean;
  readonly description: string;
  readonly householdFlags: HouseholdFlags;
  /** True when the entry is more than 1 working day after awareness (a reason was required). */
  readonly loggedLate: boolean;
}

export type StaffReportCheck = { readonly ok: true; readonly report: StaffReport } | { readonly ok: false; readonly message: string };

/**
 * True if `now` is later than the end (23:59:59 Europe/London) of the first
 * working day after the awareness date, i.e. the report is being logged more
 * than 1 working day after the landlord became aware. Same counting as the
 * statutory clocks (DECISIONS.md D9).
 */
export function isLoggedLate(awarenessAt: Date, now: Date, holidays: HolidaySet): boolean {
  const graceEnds = londonEndOfDayUtc(nextWorkingDayAfter(toLondonDate(awarenessAt), holidays));
  return now.getTime() > graceEnds.getTime();
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export function checkStaffReport(
  body: StaffReportBody,
  ctx: { readonly now: Date; readonly holidays: HolidaySet; readonly propertyAddedAt?: string },
): StaffReportCheck {
  const fail = (message: string): StaffReportCheck => ({ ok: false, message });

  if (body.tenantContact !== undefined) {
    return fail('tenantContact is not accepted yet: tenant contact details are personal data and the owner has not decided how to store them');
  }
  if (typeof body.propertyId !== 'string' || !body.propertyId.trim()) return fail('propertyId is required');
  if (!isReportChannel(body.channel)) return fail('channel must be one of the recognised channels');

  if (typeof body.awarenessAt !== 'string' || !ISO_INSTANT.test(body.awarenessAt) || Number.isNaN(Date.parse(body.awarenessAt))) {
    return fail('awarenessAt is required, as an ISO date-time with a time zone (for example 2026-12-24T10:00:00Z)');
  }
  const awareness = new Date(body.awarenessAt);
  if (awareness.getTime() > ctx.now.getTime() + FUTURE_TOLERANCE_MS) return fail('awarenessAt cannot be in the future');

  let awarenessReason: string | undefined;
  if (body.awarenessReason !== undefined && body.awarenessReason !== null && body.awarenessReason !== '') {
    if (typeof body.awarenessReason !== 'string') return fail('awarenessReason must be text');
    awarenessReason = body.awarenessReason.trim().slice(0, MAX_REASON_CHARS);
    if (awarenessReason.length < AWARENESS_REASON_MIN_LENGTH) {
      return fail(`awarenessReason must be at least ${AWARENESS_REASON_MIN_LENGTH} characters`);
    }
  }
  const loggedLate = isLoggedLate(awareness, ctx.now, ctx.holidays);
  if (loggedLate && !awarenessReason) {
    return fail('awarenessReason is required when the landlord became aware more than 1 working day ago');
  }
  if (ctx.propertyAddedAt && awareness.getTime() < Date.parse(ctx.propertyAddedAt) && !awarenessReason) {
    return fail('awarenessAt is before the property was added; give an awarenessReason');
  }

  const reportedBy = body.reportedBy as Record<string, unknown> | undefined;
  if (typeof reportedBy !== 'object' || reportedBy === null || !isReporterRole(reportedBy['role'])) {
    return fail('reportedBy.role must be one of the recognised roles');
  }
  if (reportedBy['name'] !== undefined) {
    return fail('reportedBy.name is not accepted yet: names are personal data and the owner has not decided how to store them');
  }

  if (!isHazardCategory(body.hazardCategory)) return fail('hazardCategory must be one of the recognised hazard categories');
  if (body.reportedAsEmergency !== undefined && typeof body.reportedAsEmergency !== 'boolean') {
    return fail('reportedAsEmergency must be true or false');
  }
  if (body.description !== undefined && typeof body.description !== 'string') return fail('description must be text');
  const description = (body.description ?? '').trim();
  if (description.length > MAX_DESCRIPTION_CHARS) return fail(`description must be at most ${MAX_DESCRIPTION_CHARS} characters`);

  const flags = (body.householdFlags ?? {}) as Record<string, unknown>;
  if (typeof flags !== 'object' || flags === null) return fail('householdFlags must be an object');
  for (const key of ['gettingWorse', 'higherHealthRisk', 'previouslyReported']) {
    if (flags[key] !== undefined && typeof flags[key] !== 'boolean') return fail(`householdFlags.${key} must be true or false`);
  }

  return {
    ok: true,
    report: {
      propertyId: body.propertyId.trim(),
      channel: body.channel,
      awarenessAt: awareness.toISOString(),
      ...(awarenessReason ? { awarenessReason } : {}),
      reportedBy: { role: reportedBy['role'] },
      hazardCategory: body.hazardCategory,
      // other_hhsrs is emergency-only, as in the tenant wizard.
      reportedAsEmergency: body.reportedAsEmergency ?? body.hazardCategory === 'other_hhsrs',
      description,
      householdFlags: {
        gettingWorse: flags['gettingWorse'] === true,
        higherHealthRisk: flags['higherHealthRisk'] === true,
        previouslyReported: flags['previouslyReported'] === true,
      },
      loggedLate,
    },
  };
}
