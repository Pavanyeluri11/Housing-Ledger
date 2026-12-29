/**
 * DynamoDB record shapes — the on-the-wire representation of each entity in
 * the single table, including the generic PK/SK/GSI attributes. Pure types
 * only; the actual client calls live in db/*.ts repository modules.
 */

import type {
  CaseClassification,
  CaseEventType,
  CaseState,
  DeadlineStatus,
  HazardCategory,
  HazardType,
  ActorRole,
  ReportChannel,
} from '../domain/types.js';

interface BaseRecord {
  readonly PK: string;
  readonly SK: string;
  readonly entity_type: string;
}

export interface OrgRecord extends BaseRecord {
  readonly entity_type: 'ORG';
  readonly org_id: string;
  readonly name: string;
  readonly repairs_email: string;
  readonly emergency_phone: string;
  readonly rsh_reg_no?: string;
  readonly created_at: string;
  /** Sparse "every org" index entry (db/keys.ts ORG_LIST_GSI2_PK). Orgs created before it was added get it from scripts/backfill-org-index.ts. */
  readonly GSI2PK?: string;
  readonly GSI2SK?: string;
}

/**
 * HL-007: `viewer` is read-only landlord access (auditors, board members):
 * cases and evidence packs only. Role checks live in auth/roles.ts.
 */
export type MembershipRole = 'admin' | 'staff' | 'viewer' | 'tenant';
export type MembershipStatus = 'active' | 'revoked';

export interface MembershipRecord extends BaseRecord {
  readonly entity_type: 'MEMBERSHIP';
  readonly user_id: string;
  readonly org_id: string;
  readonly role: MembershipRole;
  readonly property_id?: string; // tenants only
  readonly status: MembershipStatus;
  readonly created_at: string;
  /** HL-007: the admin who invited this member (user id only, never an email). */
  readonly invited_by?: string;
  readonly updated_at?: string;
}

export interface PropertyRecord extends BaseRecord {
  readonly entity_type: 'PROPERTY';
  readonly property_id: string;
  readonly org_id: string;
  readonly address_lines: readonly string[];
  readonly postcode: string;
  readonly unit_ref?: string;
  readonly created_at: string;
}

export interface InviteRecord extends BaseRecord {
  readonly entity_type: 'INVITE';
  readonly GSI2PK: string;
  readonly GSI2SK: string;
  readonly invite_id: string;
  readonly code_hash: string;
  readonly org_id: string;
  readonly property_id: string;
  readonly max_uses: number;
  readonly uses: number;
  readonly expires_at: string;
  readonly revoked: boolean;
  /** HL-002 "Link a tenant": the staff-logged case the redeeming tenant should see. */
  readonly case_id?: string;
  readonly created_at: string;
}

/** `staff_logged` (HL-002): opened by staff from another channel; may have no tenant account. */
export type CaseMode = 'linked' | 'unlinked' | 'staff_logged';

export interface CaseRecord extends BaseRecord {
  readonly entity_type: 'CASE';
  readonly GSI1PK?: string; // present only while open (sparse index)
  readonly GSI1SK?: string;
  readonly case_id: string;
  readonly org_id?: string; // linked mode
  readonly owner_user_id?: string; // unlinked mode
  readonly property_id?: string;
  readonly mode: CaseMode;
  /** Legacy value; present on pre-HL-001 cases only. */
  readonly hazard_type?: HazardType;
  /** HL-001: what the hazard is. Absent on old cases (derive with hazardCategoryOf). */
  readonly hazard_category?: HazardCategory;
  /** HL-001: the tenant's "I think this is an emergency" flag (not a classification). */
  readonly reported_as_emergency?: boolean;
  readonly state: CaseState;
  readonly classification?: CaseClassification;
  readonly awareness_at: string;
  readonly rule_set_version: string;
  readonly reported_by_user_id: string;
  readonly nearest_due_at?: string; // cache, for GSI1SK; recomputed, never trusted
  readonly unlinked_repairs_email?: string;
  /** HL-002: how the landlord became aware. Absent = the tenant app. */
  readonly channel?: ReportChannel;
  /**
   * HL-007: the staff member who owns the case (a landlord user id). Cached
   * from the latest `case_owner_assigned` event. Not to be confused with
   * `owner_user_id`, the tenant who owns an unlinked case.
   */
  readonly assignee_user_id?: string;
  readonly assigned_at?: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CaseEventRecord extends BaseRecord {
  readonly entity_type: 'CASE_EVENT';
  readonly case_id: string;
  readonly seq: number;
  readonly event_type: CaseEventType;
  readonly actor_id: string;
  readonly actor_role: ActorRole;
  readonly at: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly prev_hash: string;
  readonly hash: string;
}

export interface AttachmentRecord extends BaseRecord {
  readonly entity_type: 'ATTACHMENT';
  readonly attachment_id: string;
  readonly case_id: string;
  readonly s3_key: string;
  readonly sha256: string;
  readonly mime: string;
  readonly size: number;
  readonly uploaded_by: string;
  readonly ai_check?: Readonly<Record<string, unknown>>;
  readonly created_at: string;
}

export interface DeadlineRecord extends BaseRecord {
  readonly entity_type: 'DEADLINE';
  readonly case_id: string;
  readonly rule_id: string;
  readonly description: string;
  readonly due_at: string;
  /** 'superseded' = the rule no longer applies to this case; kept because the app may not delete rows. */
  readonly status: DeadlineStatus | 'superseded';
  readonly is_product_target: boolean;
  readonly started_by_seq: number;
  readonly rule_set_version?: string; // HL-001; absent on pre-HL-001 rows (= Phase 1)
  readonly source_url?: string;
  readonly source_section?: string;
  readonly needs_legal_confirmation?: boolean;
  readonly updated_at: string;
}

export interface RuleSetRecord extends BaseRecord {
  readonly entity_type: 'RULE_SET';
  readonly version: string;
  readonly effective_from: string;
  readonly rules: unknown; // serialised Rule[]
}
