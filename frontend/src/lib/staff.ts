/**
 * HL-007: staff roles and the org's staff list, shared by the queue, the
 * case page and the staff screen. The server enforces every role check;
 * this only hides controls a viewer can't use.
 */
import { useEffect, useState } from 'react';
import { api } from './api';

export type StaffRole = 'admin' | 'staff' | 'viewer';

export const ROLE_LABELS: Readonly<Record<StaffRole, string>> = {
  admin: 'Admin',
  staff: 'Staff',
  viewer: 'Viewer (read-only)',
};

export const ROLE_HINTS: Readonly<Record<StaffRole, string>> = {
  admin: 'Everything staff can do, plus inviting people and setting roles.',
  staff: 'Works on cases: decides how serious they are, records checks and repairs, sends letters, logs reports.',
  viewer: 'Read-only: cases and evidence packs. For auditors and board members.',
};

export interface StaffMember {
  readonly userId: string;
  readonly role: StaffRole;
  readonly status: string;
  readonly createdAt: string;
  readonly email?: string;
}

export interface StaffList {
  readonly staff: readonly StaffMember[];
  readonly you: { readonly userId: string; readonly role: StaffRole };
}

export const canWrite = (role: StaffRole | undefined) => role === 'admin' || role === 'staff';

/** A display name for a member: their email if known, else a short id. "You" for the caller. */
export function memberName(list: StaffList | undefined, userId: string | undefined): string {
  if (!userId) return 'Unassigned';
  if (list?.you.userId === userId) return 'You';
  const m = list?.staff.find((s) => s.userId === userId);
  return m?.email ?? `Staff ${userId.slice(0, 8)}`;
}

/** Loads GET /orgs/{orgId}/staff. Undefined while loading or on error (the page still works without names). */
export function useStaffList(orgId: string | undefined): { list?: StaffList; reload: () => void } {
  const [list, setList] = useState<StaffList | undefined>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    api
      .get<StaffList>(`/orgs/${orgId}/staff`)
      .then((r) => !cancelled && setList(r))
      .catch(() => !cancelled && setList(undefined));
    return () => {
      cancelled = true;
    };
  }, [orgId, tick]);
  return { list, reload: () => setTick((t) => t + 1) };
}
