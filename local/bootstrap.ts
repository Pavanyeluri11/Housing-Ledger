#!/usr/bin/env node
/**
 * Creates the DynamoDB table (exact schema from infra/lib/data-construct.ts)
 * against DynamoDB Local, and the S3 bucket against MinIO. Run once after
 * `docker compose up -d`, before starting local/server.ts.
 */
import { DynamoDBClient, CreateTableCommand, ResourceInUseException } from '@aws-sdk/client-dynamodb';
import { S3Client, CreateBucketCommand, PutBucketCorsCommand, BucketAlreadyOwnedByYou } from '@aws-sdk/client-s3';

const ddb = new DynamoDBClient({
  endpoint: process.env['AWS_ENDPOINT_URL_DYNAMODB'] ?? 'http://localhost:8000',
  region: 'local',
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
});

const s3 = new S3Client({
  endpoint: process.env['AWS_ENDPOINT_URL_S3'] ?? 'http://localhost:9000',
  region: 'local',
  credentials: { accessKeyId: 'localdev', secretAccessKey: 'localdev123' },
  forcePathStyle: true,
});

const TABLE_NAME = process.env['TABLE_NAME'] ?? 'housingledger';
const BUCKET_NAME = process.env['UPLOAD_BUCKET'] ?? 'housingledger-uploads-local';

async function createTable(): Promise<void> {
  try {
    await ddb.send(
      new CreateTableCommand({
        TableName: TABLE_NAME,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'PK', AttributeType: 'S' },
          { AttributeName: 'SK', AttributeType: 'S' },
          { AttributeName: 'GSI1PK', AttributeType: 'S' },
          { AttributeName: 'GSI1SK', AttributeType: 'S' },
          { AttributeName: 'GSI2PK', AttributeType: 'S' },
          { AttributeName: 'GSI2SK', AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: 'PK', KeyType: 'HASH' },
          { AttributeName: 'SK', KeyType: 'RANGE' },
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: 'GSI1',
            KeySchema: [
              { AttributeName: 'GSI1PK', KeyType: 'HASH' },
              { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
            ],
            Projection: { ProjectionType: 'ALL' },
          },
          {
            IndexName: 'GSI2',
            KeySchema: [
              { AttributeName: 'GSI2PK', KeyType: 'HASH' },
              { AttributeName: 'GSI2SK', KeyType: 'RANGE' },
            ],
            Projection: { ProjectionType: 'ALL' },
          },
        ],
      }),
    );
    console.log(`[bootstrap] created table "${TABLE_NAME}"`);
  } catch (err) {
    if (err instanceof ResourceInUseException) {
      console.log(`[bootstrap] table "${TABLE_NAME}" already exists`);
    } else {
      throw err;
    }
  }
}

async function createBucket(): Promise<void> {
  try {
    await s3.send(new CreateBucketCommand({ Bucket: BUCKET_NAME }));
    console.log(`[bootstrap] created bucket "${BUCKET_NAME}"`);
  } catch (err) {
    if (err instanceof BucketAlreadyOwnedByYou) {
      console.log(`[bootstrap] bucket "${BUCKET_NAME}" already exists`);
    } else {
      throw err;
    }
  }
  // Matches infra/lib/data-construct.ts's bucket CORS: the frontend PUTs
  // directly to S3/MinIO using the presigned URL from presign-attachment.ts.
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: BUCKET_NAME,
      CORSConfiguration: {
        CORSRules: [{ AllowedMethods: ['PUT', 'GET'], AllowedOrigins: ['*'], AllowedHeaders: ['*'], MaxAgeSeconds: 3000 }],
      },
    }),
  );
}

await createTable();
await createBucket();
console.log('[bootstrap] done');
