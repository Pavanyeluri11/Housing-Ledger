/**
 * Scheduled Lambda (daily, via EventBridge, same pattern as
 * `auto-close-sweep.ts`): HL-009 "Daily hash anchoring outside the main
 * data store".
 *
 * For every org (`orgIdsForSweep`: all orgs on the GSI2 `ORGLIST` index,
 * plus any `orgIds` still passed in the EventBridge input; DECISIONS.md D20),
 * reads every case's current chain-tail hash (read-only — never writes a
 * ledger event; `appendCaseEvent()` remains the only ledger writer),
 * builds one Merkle root over them (`anchoring/merkle.ts`), and writes one
 * `AnchorDocument` (`anchoring/anchor.ts`) to the separate anchor bucket
 * (`infra/lib/data-construct.ts`'s `anchorBucket`, Object Lock). See
 * `anchoring/anchor.ts`'s top comment for the anchor's exact shape and how
 * HL-008's offline verifier is meant to check a case against it.
 */
import { PutObjectCommand } from '@aws-sdk/client-s3';
// s3-base-client, not s3-client: this Lambda has no UPLOAD_BUCKET, and
// s3-client.ts throws at load time without it.
import { s3Client } from '../db/s3-base-client.js';
import { listCaseIdsForOrg, loadCaseChainTailHash } from '../db/case-store.js';
import { orgIdsForSweep } from '../db/org-store.js';
import { buildAnchorDocument, anchorObjectKey, type AnchorCaseEntry } from '../anchoring/anchor.js';
import { toLondonDate, dateToIsoDate } from '../clock/london-time.js';

const ANCHOR_BUCKET = process.env['ANCHOR_BUCKET'] ?? '';
if (!ANCHOR_BUCKET) {
  throw new Error('ANCHOR_BUCKET environment variable is not set');
}

export interface DailyAnchorSweepInput {
  /** Optional extra org ids from the schedule's input; merged with every listed org. */
  readonly orgIds?: readonly string[];
}

export interface DailyAnchorSweepResult {
  readonly anchored: readonly { readonly orgId: string; readonly leafCount: number; readonly merkleRoot: string }[];
}

export async function handler(input: DailyAnchorSweepInput): Promise<DailyAnchorSweepResult> {
  const now = new Date();
  const generatedAt = now.toISOString();
  const anchorDate = dateToIsoDate(toLondonDate(now));
  const anchored: { orgId: string; leafCount: number; merkleRoot: string }[] = [];

  const orgIds = await orgIdsForSweep('daily-anchor-sweep', input?.orgIds);
  console.log(JSON.stringify({ msg: 'daily anchor sweep', orgCount: orgIds.length }));

  for (const orgId of orgIds) {
    const caseIds = await listCaseIdsForOrg(orgId);

    const entries: AnchorCaseEntry[] = [];
    for (const caseId of caseIds) {
      const tail = await loadCaseChainTailHash(caseId);
      // A case with no ledger events yet (e.g. a draft that was never
      // submitted) has nothing to anchor — skip it rather than invent a
      // placeholder hash.
      if (tail) entries.push({ caseId, tailSeq: tail.tailSeq, tailHash: tail.tailHash });
    }

    const doc = buildAnchorDocument({ orgId, anchorDate, generatedAt, cases: entries });

    await s3Client.send(
      new PutObjectCommand({
        Bucket: ANCHOR_BUCKET,
        Key: anchorObjectKey(orgId, anchorDate),
        Body: JSON.stringify(doc, null, 2),
        ContentType: 'application/json',
      }),
    );

    anchored.push({ orgId, leafCount: doc.leafCount, merkleRoot: doc.merkleRoot });
  }

  return { anchored };
}
