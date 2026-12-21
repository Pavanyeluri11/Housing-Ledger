/**
 * Global test setup, loaded automatically for every test file (see
 * vitest.config.ts's `setupFiles`).
 *
 * Stubs the global `fetch` AND mocks the shared SSM client so
 * clock/holiday-source.ts's live gov.uk lookup and its SSM Parameter
 * Store cache fallback never make a real network call during the test
 * suite. Without this, any test whose call path reaches
 * `loadHolidaySet()` becomes slow (hundreds of ms to seconds, waiting on
 * real HTTP/AWS round trips against fake credentials) and dependent on
 * external network reachability — exactly the kind of flaky,
 * environment-coupled behaviour the pure clock modules were deliberately
 * designed to avoid. The live-fetch, SSM-cache, and fallback-to-checked-in
 * -data code paths are already covered directly and deliberately in
 * test/bank-holidays.test.ts and test/holiday-source.test.ts; this setup
 * only prevents OTHER tests from incidentally depending on either network.
 */
import { vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { ssmClient } from '../src/clock/holiday-source.js';

vi.stubGlobal(
  'fetch',
  vi.fn().mockRejectedValue(new Error('network access is disabled in the test environment (test/setup.ts)')),
);

// GetParameterCommand rejecting (rather than resolving with nothing) makes
// loadHolidaySet() fall all the way through to the checked-in fallback
// dataset, which is the correct, deterministic behaviour for a hermetic
// test run — never silently "succeeding" with stale/empty cached data.
mockClient(ssmClient).rejects(new Error('SSM access is disabled in the test environment (test/setup.ts)'));
