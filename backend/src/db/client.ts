/**
 * Shared DynamoDB Document Client. One client per Lambda cold start.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

const base = new DynamoDBClient({});
export const ddb = DynamoDBDocumentClient.from(base, {
  marshallOptions: { removeUndefinedValues: true },
});

export const TABLE_NAME = process.env['TABLE_NAME'] ?? '';
if (!TABLE_NAME) {
  // Fails fast at cold start rather than producing confusing
  // ResourceNotFoundException errors deep inside a handler.
  throw new Error('TABLE_NAME environment variable is not set');
}
