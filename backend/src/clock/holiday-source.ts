/**
 * Loads a HolidaySet preferring: live gov.uk fetch -> SSM Parameter Store
 * cache -> checked-in fallback. This is the ONLY impure module in clock/ —
 * everything it produces is handed to the pure functions in
 * bank-holidays.ts and rule-engine.ts. Kept separate so those pure modules
 * need no network/AWS SDK mocking in their unit tests.
 */

import { SSMClient, GetParameterCommand, PutParameterCommand } from '@aws-sdk/client-ssm';
import { holidaySetFromGovUkJson, loadFallbackHolidaySet, type HolidaySet } from './bank-holidays.js';

// Module-level singleton, mirroring db/client.ts's pattern — this is what
// lets test code mock ONE shared client instance (via aws-sdk-client-mock)
// rather than every call site constructing (and every test having to know
// to inject) its own separate SSMClient.
export const ssmClient = new SSMClient({});

const GOV_UK_BANK_HOLIDAYS_URL = 'https://www.gov.uk/bank-holidays.json';
const SSM_PARAMETER_NAME = '/housingledger/bank-holidays/england-and-wales';
const FETCH_TIMEOUT_MS = 5_000;

interface GovUkBankHolidaysResponse {
  [division: string]: {
    division: string;
    events: ReadonlyArray<{ title: string; date: string; notes: string; bunting: boolean }>;
  };
}

async function fetchLive(): Promise<HolidaySet | undefined> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(GOV_UK_BANK_HOLIDAYS_URL, { signal: controller.signal });
      if (!response.ok) return undefined;
      const body = (await response.json()) as GovUkBankHolidaysResponse;
      const division = body['england-and-wales'];
      if (!division) return undefined;
      return holidaySetFromGovUkJson(division, 'live');
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    return undefined;
  }
}

async function readCache(ssm: SSMClient): Promise<HolidaySet | undefined> {
  try {
    const result = await ssm.send(new GetParameterCommand({ Name: SSM_PARAMETER_NAME }));
    const value = result.Parameter?.Value;
    if (!value) return undefined;
    const division = JSON.parse(value) as { division: string; events: ReadonlyArray<{ date: string }> };
    return holidaySetFromGovUkJson(division, 'cached');
  } catch {
    return undefined;
  }
}

async function writeCache(ssm: SSMClient, division: GovUkBankHolidaysResponse['england-and-wales']): Promise<void> {
  try {
    await ssm.send(
      new PutParameterCommand({
        Name: SSM_PARAMETER_NAME,
        Value: JSON.stringify(division),
        Type: 'String',
        Overwrite: true,
      }),
    );
  } catch {
    // Best-effort cache refresh; a write failure must never break the read path.
  }
}

/**
 * Loads the current HolidaySet, in preference order: live fetch (and if that
 * succeeds, refresh the SSM cache for next time) -> SSM cache -> checked-in
 * fallback. Never throws; always resolves to a usable HolidaySet.
 */
export async function loadHolidaySet(ssm: SSMClient = ssmClient): Promise<HolidaySet> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let liveDivision: GovUkBankHolidaysResponse['england-and-wales'] | undefined;
    try {
      const response = await fetch(GOV_UK_BANK_HOLIDAYS_URL, { signal: controller.signal });
      if (response.ok) {
        const body = (await response.json()) as GovUkBankHolidaysResponse;
        liveDivision = body['england-and-wales'];
      }
    } finally {
      clearTimeout(timeout);
    }
    if (liveDivision) {
      await writeCache(ssm, liveDivision);
      return holidaySetFromGovUkJson(liveDivision, 'live');
    }
  } catch {
    // fall through to cache/fallback
  }

  const cached = await readCache(ssm);
  if (cached) return cached;

  return loadFallbackHolidaySet();
}

/** Exported for the scheduled refresh Lambda (handlers/refresh-bank-holidays.ts). */
export { fetchLive };
