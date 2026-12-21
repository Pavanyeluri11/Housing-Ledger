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
  HazardType,
  ActorRole,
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
}

export type MembershipRole = 'admin' | 'staff' | 'tenant';
export type MembershipStatus = 'active' | 'revoked';

export interface MembershipRecord extends BaseRecord {
  readonly entity_type: 'MEMBERSHIP';
  readonly user_id: string;
  readonly org_id: string;
  readonly role: MembershipRole;
  readonly property_id?: string; // tenants only
  readonly status: MembershipStatus;
  readonly created_at: string;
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
  readonly created_at: string;
}

export type CaseMode = 'linked' | 'unlinked';

export interface CaseRecord extends BaseRecord {
  readonly entity_type: 'CASE';
  readonly GSI1PK?: string; // present only while open (sparse index)
  readonly GSI1SK?: string;
  readonly case_id: string;
  readonly org_id?: string; // linked mode
  readonly owner_user_id?: string; // unlinked mode
  readonly property_id?: string;
  readonly mode: CaseMode;
  readonly hazard_type: HazardType;
  readonly state: CaseState;
  readonly classification?: CaseClassification;
  readonly awareness_at: string;
  readonly rule_set_version: string;
  readonly reported_by_user_id: string;
  readonly nearest_due_at?: string; // cache, for GSI1SK; recomputed, never trusted
  readonly unlinked_repairs_email?: string;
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
  readonly status: DeadlineStatus;
  readonly is_product_target: boolean;
  readonly started_by_seq: number;
  readonly updated_at: string;
}

export interface RuleSetRecord extends BaseRecord {
  readonly entity_type: 'RULE_SET';
  readonly version: string;
  readonly effective_from: string;
  readonly rules: unknown; // serialised Rule[]
}
