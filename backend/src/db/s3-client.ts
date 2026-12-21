import { S3Client } from '@aws-sdk/client-s3';

// forcePathStyle is needed only for S3-compatible local servers (MinIO,
// localstack) that don't support virtual-hosted-style bucket addressing.
// AWS_S3_FORCE_PATH_STYLE is not an AWS SDK-standard env var — it is a
// deliberate, narrow escape hatch for local/run.sh only; unset in every
// real deployment, so this has zero effect in production.
export const s3Client = new S3Client({
  forcePathStyle: process.env['AWS_S3_FORCE_PATH_STYLE'] === 'true',
});
export const UPLOAD_BUCKET = process.env['UPLOAD_BUCKET'] ?? '';
if (!UPLOAD_BUCKET) {
  throw new Error('UPLOAD_BUCKET environment variable is not set');
}
