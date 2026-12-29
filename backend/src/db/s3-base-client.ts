import { S3Client } from '@aws-sdk/client-s3';

// The shared S3 client, with no bucket checks. Lambdas that never touch the
// upload bucket (e.g. the daily anchor sweep, HL-009) import this module
// directly: s3-client.ts throws at load time when UPLOAD_BUCKET is unset,
// which would crash them on cold start.
//
// forcePathStyle is needed only for S3-compatible local servers (MinIO,
// localstack) that don't support virtual-hosted-style bucket addressing.
// AWS_S3_FORCE_PATH_STYLE is not an AWS SDK-standard env var — it is a
// deliberate, narrow escape hatch for local/run.sh only; unset in every
// real deployment, so this has zero effect in production.
export const s3Client = new S3Client({
  forcePathStyle: process.env['AWS_S3_FORCE_PATH_STYLE'] === 'true',
});
