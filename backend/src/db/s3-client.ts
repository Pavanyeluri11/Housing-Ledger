// Same client instance as s3-base-client.ts, plus the upload-bucket check.
export { s3Client } from './s3-base-client.js';
export const UPLOAD_BUCKET = process.env['UPLOAD_BUCKET'] ?? '';
if (!UPLOAD_BUCKET) {
  throw new Error('UPLOAD_BUCKET environment variable is not set');
}
