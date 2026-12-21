/**
 * Property repository — Flow A step 2 (single or CSV add), FR-03.
 */
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { randomUUID } from 'node:crypto';
import { ddb, TABLE_NAME } from './client.js';
import { propertyPk, propertySk } from './keys.js';
import type { PropertyRecord } from './records.js';

export interface AddPropertyInput {
  readonly orgId: string;
  readonly addressLines: readonly string[];
  readonly postcode: string;
  readonly unitRef?: string;
}

export class PropertyValidationError extends Error {
  constructor(public readonly rowErrors: readonly { row: number; message: string }[]) {
    super(`${rowErrors.length} row(s) failed validation`);
  }
}

function validateOne(input: AddPropertyInput): string | undefined {
  if (input.addressLines.length === 0 || input.addressLines.every((l) => !l.trim())) {
    return 'address_lines must contain at least one non-blank line';
  }
  // A real UK postcode format check; loose enough to accept valid formats,
  // strict enough to catch empty/garbage CSV cells (FR-03's row-level errors).
  if (!/^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i.test(input.postcode.trim())) {
    return `postcode "${input.postcode}" is not a valid UK postcode format`;
  }
  return undefined;
}

export async function addProperty(input: AddPropertyInput): Promise<PropertyRecord> {
  const error = validateOne(input);
  if (error) throw new PropertyValidationError([{ row: 0, message: error }]);

  const propertyId = randomUUID();
  const record: PropertyRecord = {
    PK: propertyPk(input.orgId),
    SK: propertySk(propertyId),
    entity_type: 'PROPERTY',
    property_id: propertyId,
    org_id: input.orgId,
    address_lines: input.addressLines,
    postcode: input.postcode.trim().toUpperCase(),
    ...(input.unitRef ? { unit_ref: input.unitRef } : {}),
    created_at: new Date().toISOString(),
  };
  await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: record, ConditionExpression: 'attribute_not_exists(SK)' }));
  return record;
}

/**
 * Bulk CSV import (FR-03): validates every row before writing any of them,
 * and reports every failing row at once rather than stopping at the first —
 * "row-level validation errors" implies the caller sees the whole picture
 * in one response, not one error per re-upload attempt.
 */
export async function addPropertiesBulk(
  orgId: string,
  rows: readonly { addressLines: readonly string[]; postcode: string; unitRef?: string }[],
): Promise<{ added: PropertyRecord[]; errors: readonly { row: number; message: string }[] }> {
  const errors: { row: number; message: string }[] = [];
  const valid: AddPropertyInput[] = [];
  rows.forEach((row, index) => {
    const input: AddPropertyInput = { orgId, ...row };
    const error = validateOne(input);
    if (error) errors.push({ row: index, message: error });
    else valid.push(input);
  });
  const added = errors.length > 0 ? [] : await Promise.all(valid.map((input) => addProperty(input)));
  return { added, errors };
}

export async function listPropertiesForOrg(orgId: string): Promise<PropertyRecord[]> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': propertyPk(orgId), ':prefix': 'PROPERTY#' },
    }),
  );
  return (result.Items as PropertyRecord[] | undefined) ?? [];
}

export { ConditionalCheckFailedException };
