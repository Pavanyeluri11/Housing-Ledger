/**
 * HL-007: staff roles, in one place.
 *
 *   admin  - everything, including inviting staff and setting their role.
 *   staff  - works cases (classify, investigate, attach, log reports...).
 *   viewer - read-only: cases and evidence packs (auditors, board members).
 *   tenant - the tenant persona (a different Cognito pool).
 *
 * Every handler checks roles through this module or through
 * `requireMembership` (auth/context.ts), which throws ReadOnlyRoleError for a
 * viewer on a route that does not list `viewer`. Handlers map that error to
 * `readOnly()` (403). Later features (e.g. HL-010) should reuse
 * READ_ROLES / WRITE_ROLES / requireCaseWrite rather than listing roles again.
 *
 * Migration (DECISIONS.md D16): memberships written before HL-007 carry
 * `admin` (the org creator) or no recognised landlord role. A missing or
 * unknown role is read as `staff`, so existing users keep working; no data
 * migration is run.
 */
import type { MembershipRole } from '../db/records.js';
import type { ActorRole } from '../domain/types.js';
import { ReadOnlyRoleError } from './context.js';

/** The roles an admin can give when inviting staff (never `tenant`). */
export const STAFF_ROLES = ['admin', 'staff', 'viewer'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Landlord roles that may read an org's cases and evidence packs. */
export const READ_ROLES: readonly MembershipRole[] = ['admin', 'staff', 'viewer'];
/** Landlord roles that may change anything. */
export const WRITE_ROLES: readonly MembershipRole[] = ['admin', 'staff'];
/** Admin-only actions (staff invites, role changes, adding properties). */
export const ADMIN_ROLES: readonly MembershipRole[] = ['admin'];

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === 'string' && (STAFF_ROLES as readonly string[]).includes(value);
}

/** The role a stored membership grants. Pre-HL-007 rows with no recognised role read as `staff` (D16). */
export function normaliseRole(raw: unknown): MembershipRole {
  if (raw === 'admin' || raw === 'staff' || raw === 'viewer' || raw === 'tenant') return raw;
  return 'staff';
}

export function canWrite(role: MembershipRole): boolean {
  return role !== 'viewer';
}

/** The landlord roles that can be made a case owner (never a viewer). */
export function canOwnCases(role: MembershipRole): boolean {
  return role === 'admin' || role === 'staff';
}

/** The `actor_role` recorded on ledger events. */
export function actorRoleFor(role: MembershipRole): ActorRole {
  switch (role) {
    case 'admin':
      return 'landlord_admin';
    case 'staff':
      return 'landlord_staff';
    case 'viewer':
      return 'landlord_viewer';
    case 'tenant':
      return 'tenant';
  }
}

/**
 * For case routes that do not call requireMembership themselves (uploads, AI
 * checks): throws ReadOnlyRoleError when the caller is a viewer of the
 * case's org. Returns the caller's org role, or undefined when they have
 * none (a tenant on an unlinked case, already authorised by findCaseForCaller).
 */
export async function requireCaseWrite(
  getMembership: (userId: string, orgId: string) => Promise<{ role: MembershipRole; status: string } | undefined>,
  userId: string,
  caseOrgId: string | undefined,
): Promise<MembershipRole | undefined> {
  if (!caseOrgId) return undefined;
  const membership = await getMembership(userId, caseOrgId);
  if (!membership || membership.status !== 'active') return undefined;
  if (!canWrite(membership.role)) throw new ReadOnlyRoleError('role viewer is read-only');
  return membership.role;
}
