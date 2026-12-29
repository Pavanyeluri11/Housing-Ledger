/**
 * Shared frontend types, mirroring backend/src/domain/types.ts's shape
 * (kept as a parallel definition rather than a cross-package import, since
 * the frontend only ever sees the JSON the API actually returns — API
 * response shapes are a deliberately separate contract from internal
 * domain types, which may diverge over time).
 */

/** Legacy (pre-HL-001) hazard values. Old cases still carry one. */
export type HazardType =
  | 'damp_mould'
  | 'gas_smell'
  | 'electrical_danger'
  | 'no_heating_hot_water'
  | 'water_leak'
  | 'structural_danger'
  | 'other_emergency';

/** Original wording for old cases' legacy values. */
export const HAZARD_LABELS: Record<HazardType, string> = {
  damp_mould: 'Damp and mould',
  gas_smell: 'Gas smell',
  electrical_danger: 'Electrical danger',
  no_heating_hot_water: 'No heating or hot water',
  water_leak: 'Water leak',
  structural_danger: 'Structural danger',
  other_emergency: 'Other emergency',
};

export const EMERGENCY_HAZARDS: ReadonlySet<HazardType> = new Set([
  'gas_smell',
  'electrical_danger',
  'no_heating_hot_water',
  'water_leak',
  'structural_danger',
  'other_emergency',
]);

/** HL-001: what the hazard is (Awaab's Law Phase 2 list). Mirrors backend/src/domain/types.ts. */
export type HazardCategory =
  | 'damp_mould'
  | 'excess_cold'
  | 'excess_heat'
  | 'falls'
  | 'structural_collapse'
  | 'fire_explosion'
  | 'electrical'
  | 'domestic_hygiene'
  | 'other_hhsrs';

export const HAZARD_CATEGORY_LABELS: Record<HazardCategory, string> = {
  damp_mould: 'Damp and mould',
  excess_cold: 'Too cold',
  excess_heat: 'Too hot',
  falls: 'Risk of a fall',
  structural_collapse: 'Something could collapse',
  fire_explosion: 'Fire, gas or explosion risk',
  electrical: 'Electrical danger',
  domestic_hygiene: 'Pests, rubbish or drains',
  other_hhsrs: 'Something else dangerous',
};

/** Emergency badge: the tenant's flag on new cases, the Phase 1 meaning on old ones. */
export function isEmergencyCase(c: { hazardType?: HazardType | undefined; reportedAsEmergency?: boolean | undefined; classification?: string | undefined }): boolean {
  if (c.classification) return c.classification === 'emergency';
  if (c.reportedAsEmergency !== undefined) return c.reportedAsEmergency;
  return c.hazardType ? EMERGENCY_HAZARDS.has(c.hazardType) : false;
}

/** Label for a case: old cases keep their original wording. */
export function hazardLabel(c: { hazardType?: HazardType | undefined; hazardCategory?: HazardCategory | undefined }): string {
  if (c.hazardType && c.hazardType in HAZARD_LABELS) return HAZARD_LABELS[c.hazardType];
  if (c.hazardCategory && c.hazardCategory in HAZARD_CATEGORY_LABELS) return HAZARD_CATEGORY_LABELS[c.hazardCategory];
  return 'Hazard';
}

export type CaseState =
  | 'draft' | 'reported' | 'triaged' | 'normal_repair' | 'investigated'
  | 'summary_sent' | 'made_safe' | 'resolved' | 'closed' | 'disputed';

export type CaseClassification = 'emergency' | 'significant' | 'not_significant';

/** HL-011: `{ stage: 1 | 2 | 'ombudsman', reference, receivedAt }`, never a complainant's name or email (D12). */
export type ComplaintStage = 1 | 2 | 'ombudsman';

export interface CaseSummary {
  readonly caseId: string;
  /** Present on pre-HL-001 cases only. */
  readonly hazardType?: HazardType;
  /** HL-001: always present (the API maps old values). */
  readonly hazardCategory?: HazardCategory;
  /** The tenant's "I think this is an emergency" answer. */
  readonly reportedAsEmergency?: boolean;
  readonly state: CaseState;
  readonly classification?: CaseClassification;
  readonly propertyId?: string;
  /** HL-002: how the report reached the landlord. Absent = the tenant app. */
  readonly channel?: string;
  readonly mode?: 'linked' | 'unlinked' | 'staff_logged';
  /** When the landlord became aware (staff-logged cases: may be before createdAt). */
  readonly awarenessAt?: string;
  readonly nearestDueAt?: string;
  readonly createdAt: string;
  /** HL-007 (landlord views only): the staff member who owns the case. */
  readonly assigneeUserId?: string;
  readonly assignedAt?: string;
  /** HL-007: open, unassigned and older than 1 working day. */
  readonly unassignedOverdue?: boolean;
}

export interface CaseDetail extends CaseSummary {
  readonly orgId?: string;
  readonly mode: 'linked' | 'unlinked' | 'staff_logged';
  readonly awarenessAt: string;
  readonly ruleSetVersion: string;
  readonly updatedAt: string;
  /** HL-001: every current deadline, nearest first. */
  readonly deadlines?: readonly DeadlineView[];
  /** HL-007: the caller's landlord role on this case's org (absent for tenants). */
  readonly viewerRole?: 'admin' | 'staff' | 'viewer';
}

export interface DeadlineView {
  readonly ruleId: string;
  readonly description: string;
  readonly dueAt: string;
  /** `not_required` (HL-005): e.g. no written summary needed, all works completed within 3 working days. */
  readonly status: 'open' | 'met' | 'breached' | 'not_required';
  readonly isProductTarget: boolean;
  readonly ruleSetVersion?: string;
  readonly sourceUrl?: string;
  readonly sourceSection?: string;
  readonly needsLegalConfirmation?: boolean;
}

export interface CaseEventView {
  readonly seq: number;
  readonly eventType: string;
  readonly actorId: string;
  readonly actorRole: 'tenant' | 'landlord_admin' | 'landlord_staff' | 'landlord_viewer' | 'system';
  readonly at: string;
  readonly payload: Record<string, unknown>;
  readonly hash: string;
  readonly prevHash: string;
}

export interface VerifyResult {
  readonly caseId: string;
  readonly chain: { valid: true } | { valid: false; firstBrokenSeq: number; reason: string };
  readonly attachments: Array<{ attachmentId: string; valid: boolean }>;
  /** HL-005: each written summary's text re-hashed against its recorded contentHash. */
  readonly summaries?: Array<{ seq: number; valid: boolean }>;
  readonly overallValid: boolean;
}
