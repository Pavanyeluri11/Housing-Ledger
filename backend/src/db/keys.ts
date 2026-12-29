/**
 * DynamoDB single-table key design.
 *
 * PRD section 8 lists entities and "Required access patterns"; this module
 * is the concrete key schema satisfying them, and the ONLY place that knows
 * how PK/SK/GSI keys are built — every other module calls these functions
 * rather than constructing a key string by hand, so the schema can change
 * in one place.
 *
 * Table: single table, on-demand billing (DECISIONS.md D5).
 * Primary key: PK (partition), SK (sort).
 * GSI1: GSI1PK / GSI1SK — "entity listing" patterns (open cases by org
 *        sorted by due date; cases for a tenant; properties for an org).
 * GSI2: GSI2PK / GSI2SK — invite lookup by code hash; also the "every org"
 *        list (GSI2PK = ORGLIST) the daily sweeps read.
 *
 * Every item also carries `org_id` (or `owner_user_id` for unlinked tenant
 * cases, per PRD section 8's note) so a Lambda's query can be double-checked
 * against the caller's JWT claims even after the key-based fetch — defence
 * in depth for AC-08's cross-org isolation requirement, on top of the
 * structural isolation the key design itself provides.
 */

export type EntityType =
  | 'ORG'
  | 'USER'
  | 'MEMBERSHIP'
  | 'PROPERTY'
  | 'INVITE'
  | 'CASE'
  | 'CASE_EVENT'
  | 'ATTACHMENT'
  | 'DEADLINE'
  | 'RULE_SET'
  | 'AI_REPORT_SUMMARY';

// --- Organisation ---------------------------------------------------------
export const orgPk = (orgId: string) => `ORG#${orgId}`;
export const orgSk = () => `ORG#META`;
// "Every org" listing for the daily sweeps: a sparse GSI2 entry on the org
// META record only. One fixed partition, `ORGLIST`, which can't collide with
// the invite lookup's `INVITEHASH#<hash>` partitions (different prefix, and
// no `#`). Fine at pilot scale; a hot partition only matters at many
// thousands of orgs.
export const ORG_LIST_GSI2_PK = 'ORGLIST';
export const orgListGsi2Sk = (orgId: string) => `ORG#${orgId}`;

// --- User (one row per Cognito sub, across whichever pool) ---------------
export const userPk = (userId: string) => `USER#${userId}`;
export const userSk = () => `USER#META`;

// --- Membership: user <-> org/property, with role ------------------------
// Stored twice (two items) for two access directions, both pointing at the
// same logical membership — this is the standard single-table "write twice,
// read once" pattern, chosen so "cases for a tenant" and "staff of an org"
// are both single-Query lookups with no GSI needed for membership itself.
export const membershipPkByUser = (userId: string) => `USER#${userId}`;
export const membershipSkByUser = (orgId: string) => `MEMBERSHIP#${orgId}`;
export const membershipPkByOrg = (orgId: string) => `ORG#${orgId}`;
export const membershipSkByOrg = (userId: string) => `MEMBERSHIP#${userId}`;

// --- Property --------------------------------------------------------------
export const propertyPk = (orgId: string) => `ORG#${orgId}`;
export const propertySk = (propertyId: string) => `PROPERTY#${propertyId}`;
// Access pattern 4 ("Properties for an organisation"): Query PK=ORG#<id>,
// SK begins_with "PROPERTY#" — no GSI needed, same partition as the org
// itself and its membership-by-org rows (differentiated by SK prefix).

// --- Invite ------------------------------------------------------------
// Access pattern 5 ("Look up an invite by its code hash") needs a lookup
// that is NOT by org_id, so it lives on GSI2 keyed purely by the hash.
export const invitePk = (orgId: string, propertyId: string) => `ORG#${orgId}#PROPERTY#${propertyId}`;
export const inviteSk = (inviteId: string) => `INVITE#${inviteId}`;
export const inviteGsi2Pk = (codeHash: string) => `INVITEHASH#${codeHash}`;
export const inviteGsi2Sk = () => `INVITE`;

// --- Case ----------------------------------------------------------------
// Primary item keyed by org (or by owner_user_id for unlinked-mode cases,
// per PRD section 8's explicit carve-out) so "cases for an org"/"cases for
// an unlinked tenant" are both direct Query operations.
export const casePkByOrg = (orgId: string) => `ORG#${orgId}`;
export const casePkByOwner = (ownerUserId: string) => `USER#${ownerUserId}`;
export const caseSk = (caseId: string) => `CASE#${caseId}`;

// Access pattern 1: "Open cases for an organisation, sorted by the nearest
// due date." GSI1PK groups by org+open-ness so a breached/closed case drops
// out of this index view entirely once closed (sparse index — closed cases
// simply don't get a GSI1 key written, keeping the index small and the sort
// correct with no filter-after-query needed).
export const caseGsi1PkOpenByOrg = (orgId: string) => `ORG#${orgId}#OPEN`;
export const caseGsi1SkByDueDate = (nearestDueAtIso: string, caseId: string) => `DUE#${nearestDueAtIso}#${caseId}`;

// Access pattern 2: "Cases for a tenant." Served by a DEDICATED pointer
// item (PK=USER#<tenantId>, SK=CASE#<caseId>#PTR) rather than by overloading
// the case's own GSI1 attributes — a single item can only carry one
// GSI1PK/GSI1SK pair, and that pair is already spoken for by access
// pattern 1 (open cases by org, sorted by due date) on linked cases. This
// pointer item is tiny (just enough to render a list row) and is written
// alongside the case's primary item, never instead of it.
export const tenantCasePointerPk = (tenantUserId: string) => `USER#${tenantUserId}`;
export const tenantCasePointerSk = (caseId: string) => `CASEPTR#${caseId}`;

// --- CaseEvent (the ledger) ------------------------------------------------
// Access pattern 3: "Ledger events for a case, in order of seq." Zero-padded
// to 12 digits so lexicographic Query ordering equals numeric seq ordering —
// `begins_with(SK, "EVENT#")` in ascending order returns the full chronology
// with no client-side sort, and the same padding is what makes the
// DynamoDB conditional-write-on-seq (PRD section 8: "no gaps or overwrites")
// collision-detectable via a simple key existence check.
export const caseEventPk = (caseId: string) => `CASE#${caseId}`;
export function caseEventSk(seq: number): string {
  if (seq < 0 || seq > 999_999_999_999) throw new Error(`seq out of range for 12-digit key: ${seq}`);
  return `EVENT#${String(seq).padStart(12, '0')}`;
}
export const CASE_EVENT_SK_PREFIX = 'EVENT#';

// --- Attachment -------------------------------------------------------
export const attachmentPk = (caseId: string) => `CASE#${caseId}`;
export const attachmentSk = (attachmentId: string) => `ATTACHMENT#${attachmentId}`;

// --- Deadline (derived, cached — PRD section 8) ----------------------
// Stored as a cache for cheap dashboard reads, but NEVER trusted as the
// source of truth; always recomputed from the event log on any state change
// (PRD section 6, Implementation) and overwritten wholesale rather than
// patched, so staleness can never silently persist.
export const deadlinePk = (caseId: string) => `CASE#${caseId}`;
export const deadlineSk = (ruleId: string) => `DEADLINE#${ruleId}`;

// --- AI report summary (PRD section 7 item 2; one per case) ------------
// Same partition as the case's ledger/attachments; the distinct SK prefix
// keeps it out of every `begins_with(SK, 'EVENT#' | 'ATTACHMENT#')` query.
export const aiReportSummaryPk = (caseId: string) => `CASE#${caseId}`;
export const aiReportSummarySk = () => `AISUMMARY#REPORT`;

// --- RuleSet (versioned, immutable once published) ----------------------
export const ruleSetPk = (version: string) => `RULESET#${version}`;
export const ruleSetSk = () => `RULESET#META`;
