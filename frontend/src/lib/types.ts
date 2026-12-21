/**
 * Shared frontend types, mirroring backend/src/domain/types.ts's shape
 * (kept as a parallel definition rather than a cross-package import, since
 * the frontend only ever sees the JSON the API actually returns — API
 * response shapes are a deliberately separate contract from internal
 * domain types, which may diverge over time).
 */

export type HazardType =
  | 'damp_mould'
  | 'gas_smell'
  | 'electrical_danger'
  | 'no_heating_hot_water'
  | 'water_leak'
  | 'structural_danger'
  | 'other_emergency';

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

export type CaseState =
  | 'draft' | 'reported' | 'triaged' | 'normal_repair' | 'investigated'
  | 'summary_sent' | 'made_safe' | 'resolved' | 'closed' | 'disputed';

export type CaseClassification = 'emergency' | 'significant' | 'not_significant';

export interface CaseSummary {
  readonly caseId: string;
  readonly hazardType: HazardType;
  readonly state: CaseState;
  readonly classification?: CaseClassification;
  readonly propertyId?: string;
  readonly nearestDueAt?: string;
  readonly createdAt: string;
}

export interface CaseDetail extends CaseSummary {
  readonly orgId?: string;
  readonly mode: 'linked' | 'unlinked';
  readonly awarenessAt: string;
  readonly ruleSetVersion: string;
  readonly updatedAt: string;
}

export interface CaseEventView {
  readonly seq: number;
  readonly eventType: string;
  readonly actorId: string;
  readonly actorRole: 'tenant' | 'landlord_admin' | 'landlord_staff' | 'system';
  readonly at: string;
  readonly payload: Record<string, unknown>;
  readonly hash: string;
  readonly prevHash: string;
}

export interface VerifyResult {
  readonly caseId: string;
  readonly chain: { valid: true } | { valid: false; firstBrokenSeq: number; reason: string };
  readonly attachments: Array<{ attachmentId: string; valid: boolean }>;
  readonly overallValid: boolean;
}
