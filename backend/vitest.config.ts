import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    env: {
      // Fixed dummy resource names for unit tests that import db/client.ts
      // or db/s3-client.ts (which fail fast if these are unset in real use).
      TABLE_NAME: 'test-table',
      UPLOAD_BUCKET: 'test-bucket',
      ANCHOR_BUCKET: 'test-anchor-bucket',
      // Dummy static credentials + region: aws-sdk-client-mock intercepts
      // calls below the credential-resolution layer, so without these the
      // SDK still attempts its real default credential provider chain
      // (environment -> SSO -> IMDS) before ever reaching the mock,
      // adding multi-second IMDS-timeout delays to every mocked test.
      AWS_ACCESS_KEY_ID: 'test',
      AWS_SECRET_ACCESS_KEY: 'test',
      AWS_REGION: 'eu-west-2',
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      thresholds: {
        // PRD section 12: "Unit tests for clock, ledger and the state machine,
        // with at least 95% branch coverage." Enforced globally here; the
        // clock/ledger/state-machine modules are the ones this actually gates.
        branches: 95,
      },
    },
  },
});
