/**
 * HL-007: who owns this case, and (for admin/staff) the control to change
 * it. "Assign to me" is one tap; admins and staff can also pick any admin
 * or staff member of the org. Viewers see the owner only.
 */
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { canWrite, memberName, ROLE_LABELS, type StaffList } from '../lib/staff';

export function OwnerPanel({
  caseId,
  assigneeUserId,
  unassignedOverdue,
  isOpen,
  staffList,
  onChanged,
}: {
  caseId: string;
  assigneeUserId?: string;
  unassignedOverdue?: boolean;
  isOpen: boolean;
  staffList?: StaffList;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [choice, setChoice] = useState('');
  const myRole = staffList?.you.role;
  const owners = (staffList?.staff ?? []).filter((s) => s.status === 'active' && (s.role === 'admin' || s.role === 'staff'));

  async function assign(userId: string): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      await api.post(`/cases/${caseId}/owner`, { assigneeUserId: userId });
      setChoice('');
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? String(err.message) : 'Could not change the owner');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card stack-3">
      <h2 className="panel-title">Case owner</h2>
      <p style={{ fontWeight: 600 }}>{memberName(staffList, assigneeUserId)}</p>
      {!assigneeUserId && unassignedOverdue && (
        <p className="error-message" role="status">
          No one has been in charge of this case for over a working day.
        </p>
      )}
      {error && <p className="error-message">{error}</p>}
      {isOpen && canWrite(myRole) && staffList && (
        <div className="stack-3">
          {assigneeUserId !== staffList.you.userId && (
            <button type="button" className="btn btn--primary btn--block" aria-busy={busy} disabled={busy} onClick={() => void assign(staffList.you.userId)}>
              Assign to me
            </button>
          )}
          <div className="field">
            <label className="field__label" htmlFor="owner-choice">
              Or choose an owner
            </label>
            <div className="field__control select-wrap" style={{ marginTop: 6 }}>
              <select id="owner-choice" className="select" value={choice} onChange={(e) => setChoice(e.target.value)}>
                <option value="">Choose someone…</option>
                {owners
                  .filter((s) => s.userId !== assigneeUserId)
                  .map((s) => (
                    <option key={s.userId} value={s.userId}>
                      {memberName(staffList, s.userId)} ({ROLE_LABELS[s.role]})
                    </option>
                  ))}
              </select>
            </div>
          </div>
          <button type="button" className="btn btn--secondary btn--block" disabled={busy || !choice} onClick={() => void assign(choice)}>
            Make owner
          </button>
        </div>
      )}
    </div>
  );
}
